using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Microsoft.AspNetCore.Http.HttpResults;

namespace MelodyTrack.Rewrite.Api;

/// <summary>Endpoints for the authenticated staff member's private notification inbox.</summary>
public static class NotificationEndpoints
{
    public static IEndpointRouteBuilder MapNotificationEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var group = endpoints.MapGroup("/api/notifications").RequireAuthorization();
        Describe(group.MapGet("", ReadAsync).WithName("GetNotifications"));
        Describe(group.MapPost("/{id:guid}/read", MarkReadAsync).WithName("MarkNotificationRead"));
        return endpoints;
    }

    private static RouteHandlerBuilder Describe(RouteHandlerBuilder endpoint) => endpoint
        .ProducesProblem(StatusCodes.Status400BadRequest)
        .ProducesProblem(StatusCodes.Status401Unauthorized)
        .ProducesProblem(StatusCodes.Status403Forbidden)
        .ProducesProblem(StatusCodes.Status404NotFound);

    private static async Task<Results<Ok<IReadOnlyList<StaffNotificationEntry>>, ProblemHttpResult>> ReadAsync(
        HttpContext context, CurrentStaff current, StaffNotificationsService service,
        CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadAsync(current.Actor, cancellationToken))
            .ToHttpResult(TypedResults.Ok, MapIssue);
    }

    private static async Task<Results<NoContent, ProblemHttpResult>> MarkReadAsync(Guid id,
        CurrentStaff current, StaffNotificationsService service, CancellationToken cancellationToken) =>
        (await service.MarkReadAsync(current.Actor, id, cancellationToken)).ToHttpResult(MapIssue);

    private static ApiIssue MapIssue(DomainIssue issue) => new(issue.Error.Code,
        "Не удалось выполнить действие с уведомлением.", issue.Field);
}
