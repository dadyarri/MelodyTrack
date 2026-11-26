using System.Net;
using System.Collections.Concurrent;
using System.Data;
using System.Text;
using System.Text.Json;
using MelodyTrack.Rewrite.Api;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Xunit;

namespace MelodyTrack.Rewrite.Api.Tests;

public sealed class ApiExceptionHandlingTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Request_WrappedException_LogsCausesAndFramesWithResponseTraceIdWithoutPrivateValues()
    {
        var logs = new DiagnosticLogProvider();
        await using var app = CreateApplication("Development", logs);
        app.MapGet("/failure", (HttpContext _) =>
        {
            try { throw new InvalidCastException("synthetic-private-database-value"); }
            catch (Exception inner) { throw new DataException("synthetic-private-column-value", inner); }
        });
        await app.StartAsync(Token);
        using var client = CreateClient(app);

        using var response = await client.GetAsync("/failure", Token);
        var body = await response.Content.ReadAsStringAsync(Token);
        using var problem = JsonDocument.Parse(body);
        var traceId = problem.RootElement.GetProperty("traceId").GetString();

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        Assert.False(string.IsNullOrWhiteSpace(traceId));
        Assert.Equal(2, logs.Messages.Count);
        Assert.All(logs.Messages, message => Assert.Contains(traceId!, message));
        var diagnostics = string.Join(Environment.NewLine, logs.Messages);
        Assert.Contains(typeof(DataException).FullName!, diagnostics);
        Assert.Contains(typeof(InvalidCastException).FullName!, diagnostics);
        Assert.Contains(nameof(ApiExceptionHandlingTests), diagnostics);
        Assert.DoesNotContain("synthetic-private", diagnostics);
        Assert.DoesNotContain("synthetic-private", body);
        Assert.DoesNotContain(nameof(DataException), body);
    }

    [Theory]
    [InlineData("Development", "{\"name\":\"known\",\"synthetic-private-field\":\"synthetic-private-value\"}")]
    [InlineData("Production", "{\"name\":\"known\",\"synthetic-private-field\":\"synthetic-private-value\"}")]
    [InlineData("Development", "{\"name\":\"known\",\"child\":{\"name\":\"known\",\"synthetic-private-field\":true}}")]
    [InlineData("Production", "{\"name\":\"known\",\"child\":{\"name\":\"known\",\"synthetic-private-field\":true}}")]
    public async Task Request_UnknownJsonMember_ReturnsSafeBadRequestWithoutExecutingHandler(
        string environment, string json)
    {
        await using var app = CreateApplication(environment);
        var executed = false;
        app.MapPost("/input", (JsonInput input) => { executed = true; return Results.NoContent(); });
        await app.StartAsync(Token);
        using var client = CreateClient(app);
        using var content = new StringContent(json, Encoding.UTF8, "application/json");

        using var response = await client.PostAsync("/input", content, Token);
        var body = await response.Content.ReadAsStringAsync(Token);
        using var problem = JsonDocument.Parse(body);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        Assert.True(response.Headers.CacheControl?.NoStore);
        Assert.Equal(400, problem.RootElement.GetProperty("status").GetInt32());
        Assert.False(problem.RootElement.TryGetProperty("detail", out _));
        Assert.DoesNotContain("synthetic-private", body);
        Assert.False(executed);
    }

    [Theory]
    [InlineData("Development")]
    [InlineData("Production")]
    public async Task Request_KnownJsonMembers_ExecutesHandler(string environment)
    {
        await using var app = CreateApplication(environment);
        JsonInput? received = null;
        app.MapPost("/input", (JsonInput input) => { received = input; return Results.NoContent(); });
        await app.StartAsync(Token);
        using var client = CreateClient(app);
        using var content = new StringContent("{\"name\":\"known\",\"child\":{\"name\":\"nested\"}}",
            Encoding.UTF8, "application/json");

        using var response = await client.PostAsync("/input", content, Token);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal("known", received?.Name);
        Assert.Equal("nested", received?.Child?.Name);
    }

    private sealed record JsonInput(string Name, JsonInput? Child);

    [Theory]
    [InlineData("Development", "application/json")]
    [InlineData("Development", "text/html")]
    [InlineData("Production", "application/json")]
    [InlineData("Production", "text/html")]
    public async Task Request_UnhandledException_ReturnsSafeProblemDetails(string environment, string accept)
    {
        await using var app = CreateApplication(environment);
        app.MapGet("/failure", (HttpContext _) =>
            Task.FromException(new InvalidOperationException("synthetic-private-message")));
        await app.StartAsync(Token);
        using var client = CreateClient(app);
        client.DefaultRequestHeaders.Accept.ParseAdd(accept);

        using var response = await client.GetAsync("/failure?private=synthetic-private-query", Token);
        var body = await response.Content.ReadAsStringAsync(Token);

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        Assert.True(response.Headers.CacheControl?.NoStore);
        using var problem = JsonDocument.Parse(body);
        Assert.Equal(500, problem.RootElement.GetProperty("status").GetInt32());
        Assert.Equal("Внутренняя ошибка сервера", problem.RootElement.GetProperty("title").GetString());
        Assert.False(string.IsNullOrWhiteSpace(problem.RootElement.GetProperty("traceId").GetString()));
        Assert.False(problem.RootElement.TryGetProperty("detail", out _));
        Assert.DoesNotContain("synthetic-private", body);
        Assert.DoesNotContain(nameof(InvalidOperationException), body);
    }

    [Fact]
    public async Task Request_BadHttpRequest_PreservesHttpStatus()
    {
        await using var app = CreateApplication("Development");
        app.MapGet("/failure", (HttpContext _) =>
            Task.FromException(new BadHttpRequestException("synthetic-private-message", 413)));
        await app.StartAsync(Token);
        using var client = CreateClient(app);

        using var response = await client.GetAsync("/failure", Token);
        using var problem = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Token));

        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, response.StatusCode);
        Assert.Equal(413, problem.RootElement.GetProperty("status").GetInt32());
        Assert.False(problem.RootElement.TryGetProperty("detail", out _));
    }

    [Fact]
    public async Task Request_ExpectedProblem_PreservesApplicationResponse()
    {
        await using var app = CreateApplication("Production");
        app.MapGet("/conflict", () => Results.Problem(statusCode: 409, title: "Existing conflict",
            extensions: new Dictionary<string, object?> { ["errors"] = new[] { "existing_code" } }));
        await app.StartAsync(Token);
        using var client = CreateClient(app);

        using var response = await client.GetAsync("/conflict", Token);
        using var problem = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Token));

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("Existing conflict", problem.RootElement.GetProperty("title").GetString());
        Assert.Equal("existing_code", problem.RootElement.GetProperty("errors")[0].GetString());
    }

    private static WebApplication CreateApplication(string environment, ILoggerProvider? logs = null)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = environment });
        builder.Logging.ClearProviders();
        if (logs is not null) builder.Logging.AddProvider(logs);
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.AddRewriteExceptionHandling();
        var app = builder.Build();
        app.UseRewriteExceptionHandling();
        return app;
    }

    private static HttpClient CreateClient(WebApplication app) => new()
    {
        BaseAddress = new Uri(app.Services.GetRequiredService<IServer>()
            .Features.Get<IServerAddressesFeature>()!.Addresses.Single())
    };

    private sealed class DiagnosticLogProvider : ILoggerProvider
    {
        public ConcurrentQueue<string> Messages { get; } = new();

        public ILogger CreateLogger(string categoryName) => new DiagnosticLogger(
            categoryName == "MelodyTrack.Rewrite.Api.ApiExceptionHandler" ? Messages : null);

        public void Dispose() { }

        private sealed class DiagnosticLogger(ConcurrentQueue<string>? messages) : ILogger
        {
            public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
            public bool IsEnabled(LogLevel logLevel) => messages is not null;
            public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception,
                Func<TState, Exception?, string> formatter) => messages?.Enqueue(formatter(state, exception));
        }
    }
}
