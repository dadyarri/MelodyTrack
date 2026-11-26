using System.Text.Json.Serialization;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;

namespace MelodyTrack.Rewrite.Api;

/// <summary>Request body for creating a service and its initial price.</summary>
public sealed record CreateServiceRequest(
    [property: JsonRequired] Guid CommandId,
    [property: JsonRequired] Guid Id,
    [property: JsonRequired] string? Name,
    string? PublicName,
    [property: JsonRequired] int DurationMinutes,
    [property: JsonRequired] bool IsConsultation,
    [property: JsonRequired] decimal InitialPrice);

/// <summary>Request body for changing service metadata.</summary>
public sealed record UpdateServiceRequest(
    [property: JsonRequired] Guid CommandId,
    [property: JsonRequired] long ExpectedRevision,
    [property: JsonRequired] string? Name,
    string? PublicName,
    [property: JsonRequired] int DurationMinutes)
{
    public bool? IsConsultation { get; init; }
}

/// <summary>Request body for scheduling a service price.</summary>
public sealed record ScheduleServicePriceRequest(
    [property: JsonRequired] Guid CommandId,
    [property: JsonRequired] long ExpectedRevision,
    [property: JsonRequired] decimal Amount,
    DateTimeOffset? EffectiveFrom);

/// <summary>Request body for changing the service archive state.</summary>
public sealed record ServiceArchiveRequest(
    [property: JsonRequired] Guid CommandId,
    [property: JsonRequired] long ExpectedRevision);

/// <summary>HTTP endpoints for service catalogue management.</summary>
public static class ServiceCatalogueEndpoints
{
    public static IEndpointRouteBuilder MapServiceCatalogueEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var group = endpoints.MapGroup("/api/catalogues/services")
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.CataloguesManage));
        Describe(group.MapGet("", ReadAsync).WithName("GetServices"));
        Describe(group.MapPost("", CreateAsync).WithName("CreateService"));
        Describe(group.MapPut("/{id:guid}", UpdateAsync).WithName("UpdateService"));
        Describe(group.MapPost("/{id:guid}/prices", SchedulePriceAsync).WithName("ScheduleServicePrice"));
        Describe(group.MapPost("/{id:guid}/archive", ArchiveAsync).WithName("ArchiveService"));
        Describe(group.MapPost("/{id:guid}/restore", RestoreAsync).WithName("RestoreService"));
        return endpoints;
    }

    private static void Describe(RouteHandlerBuilder endpoint) => endpoint
        .ProducesProblem(StatusCodes.Status400BadRequest)
        .ProducesProblem(StatusCodes.Status401Unauthorized)
        .ProducesProblem(StatusCodes.Status403Forbidden)
        .ProducesProblem(StatusCodes.Status404NotFound)
        .ProducesProblem(StatusCodes.Status409Conflict);

    private static async Task<Results<Ok<IReadOnlyList<ServiceCatalogueEntry>>, ProblemHttpResult>> ReadAsync(
        HttpContext context, CurrentStaff current, ServicesCatalogueService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadAsync(current.Actor, cancellationToken))
            .ToHttpResult(TypedResults.Ok, MapIssue);
    }

    private static async Task<Results<NoContent, ProblemHttpResult>> CreateAsync(
        [FromBody] CreateServiceRequest request, CurrentStaff current,
        ServicesCatalogueService service, CancellationToken cancellationToken) =>
        (await service.CreateAsync(request.CommandId, request.Id, request.Name, request.PublicName,
            request.DurationMinutes, request.IsConsultation, request.InitialPrice, current.Actor, cancellationToken))
        .ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> UpdateAsync(Guid id,
        [FromBody] UpdateServiceRequest request, CurrentStaff current,
        ServicesCatalogueService service, CancellationToken cancellationToken) =>
        (await service.UpdateMetadataAsync(request.CommandId, id, request.ExpectedRevision, request.Name,
            request.PublicName, request.DurationMinutes, request.IsConsultation, current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> SchedulePriceAsync(Guid id,
        [FromBody] ScheduleServicePriceRequest request, CurrentStaff current,
        ServicesCatalogueService service, CancellationToken cancellationToken) =>
        (await service.SchedulePriceAsync(request.CommandId, id, request.ExpectedRevision, request.Amount,
            request.EffectiveFrom, current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> ArchiveAsync(Guid id,
        [FromBody] ServiceArchiveRequest request, CurrentStaff current,
        ServicesCatalogueService service, CancellationToken cancellationToken) =>
        (await service.ArchiveAsync(request.CommandId, id, request.ExpectedRevision,
            current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> RestoreAsync(Guid id,
        [FromBody] ServiceArchiveRequest request, CurrentStaff current,
        ServicesCatalogueService service, CancellationToken cancellationToken) =>
        (await service.RestoreAsync(request.CommandId, id, request.ExpectedRevision,
            current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static ApiIssue MapIssue(DomainIssue issue) => new(issue.Error.Code,
        issue.Error is CatalogueError.ArchiveDependenciesNotMigrated
            ? ServicesCatalogueService.ArchiveBlockedReason : "Не удалось сохранить услугу.", issue.Field);
}
