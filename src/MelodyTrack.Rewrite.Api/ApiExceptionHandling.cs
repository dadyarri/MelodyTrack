using Microsoft.AspNetCore.Diagnostics;
using System.Diagnostics;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Routing;
using Npgsql;

namespace MelodyTrack.Rewrite.Api;

public static class ApiExceptionHandling
{
    public static IServiceCollection AddRewriteExceptionHandling(this IServiceCollection services)
    {
        services.ConfigureHttpJsonOptions(options =>
            options.SerializerOptions.UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow);
        // Route binding failures must reach the safe ProblemDetails handler in every environment.
        services.Configure<RouteHandlerOptions>(options => options.ThrowOnBadRequest = true);
        return services.AddExceptionHandler<ApiExceptionHandler>().AddProblemDetails();
    }

    public static IApplicationBuilder UseRewriteExceptionHandling(this IApplicationBuilder application) =>
        application.UseExceptionHandler(new ExceptionHandlerOptions
        {
            // The handler logs safe diagnostic metadata without exception messages or request values.
            SuppressDiagnosticsCallback = _ => true
        });
}

internal sealed class ApiExceptionHandler(ILogger<ApiExceptionHandler> logger) : IExceptionHandler
{
    public async ValueTask<bool> TryHandleAsync(HttpContext context, Exception exception,
        CancellationToken cancellationToken)
    {
        var status = exception is BadHttpRequestException badRequest
            ? badRequest.StatusCode : StatusCodes.Status500InternalServerError;
        var traceId = Activity.Current?.Id ?? context.TraceIdentifier;
        if (status >= 500)
        {
            var causes = new Queue<Exception>();
            causes.Enqueue(exception);
            var index = 0;
            while (causes.TryDequeue(out var cause))
            {
                // Exception messages (notably Dapper DataException) can contain database values.
                // StackTrace prints only frames, without Message, Data or SQL parameter values.
                logger.LogError("Ошибка обработки HTTP-запроса, traceId: {TraceId}, причина {CauseIndex}: " +
                    "{ErrorType}, SQLSTATE: {SqlState}.{NewLine}{StackTrace}",
                    traceId, index++, cause.GetType().FullName,
                    cause is PostgresException postgres ? postgres.SqlState : null,
                    Environment.NewLine, new StackTrace(cause, true).ToString());
                if (cause is AggregateException aggregate)
                    foreach (var inner in aggregate.InnerExceptions) causes.Enqueue(inner);
                else if (cause.InnerException is { } inner)
                    causes.Enqueue(inner);
            }
        }

        context.Response.Headers.CacheControl = "no-store";
        await Results.Problem(statusCode: status,
            title: status >= 500 ? "Внутренняя ошибка сервера" : "Некорректный HTTP-запрос",
            extensions: new Dictionary<string, object?> { ["traceId"] = traceId })
            .ExecuteAsync(context);
        return true;
    }
}
