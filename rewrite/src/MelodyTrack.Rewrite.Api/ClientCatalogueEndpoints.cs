using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;

namespace MelodyTrack.Rewrite.Api;

/// <summary>Request payload for creating a client source.</summary>
/// <param name="CommandId">The idempotency key for this operation.</param>
/// <param name="Id">The new source identifier.</param>
/// <param name="Name">The source name.</param>
public sealed record CreateClientSourceRequest(Guid CommandId, Guid Id, string? Name);
/// <summary>Request payload for renaming a client source.</summary>
/// <param name="CommandId">The idempotency key for this operation.</param>
/// <param name="ExpectedName">The source name observed before editing.</param>
/// <param name="Name">The requested replacement name.</param>
public sealed record UpdateClientSourceRequest(Guid CommandId, string? ExpectedName, string? Name);
/// <summary>Request payload for deleting a client source.</summary>
/// <param name="CommandId">The idempotency key for this operation.</param>
/// <param name="ExpectedName">The source name observed before deletion.</param>
public sealed record DeleteClientSourceRequest(Guid CommandId, string? ExpectedName);
/// <summary>Request payload for archiving or restoring a client source.</summary>
/// <param name="CommandId">The idempotency key for this operation.</param>
/// <param name="ExpectedName">The source name observed before the request.</param>
/// <param name="ExpectedIsArchived">The archive state observed before the request.</param>
public sealed record ClientSourceStateRequest(Guid CommandId, string? ExpectedName, bool ExpectedIsArchived);
/// <summary>Request payload for creating a contact kind.</summary>
/// <param name="CommandId">The idempotency key for this operation.</param>
/// <param name="Id">The new contact kind identifier.</param>
/// <param name="Name">The contact kind name.</param>
/// <param name="Format">The contact format.</param>
public sealed record CreateContactKindRequest(Guid CommandId, Guid Id, string? Name, string? Format, string? Icon = null)
{
    public string? Conversion { get; init; }
}
/// <summary>Request payload for updating a contact kind.</summary>
/// <param name="CommandId">The idempotency key for this operation.</param>
/// <param name="ExpectedState">The kind state observed before editing.</param>
/// <param name="Name">The requested replacement name.</param>
/// <param name="Format">The requested contact format.</param>
public sealed record UpdateContactKindRequest(Guid CommandId, ContactKindExpectedState? ExpectedState, string? Name, string? Format,
    string? Icon = null)
{
    public string? Conversion { get; init; }
}
/// <summary>Request payload for archiving or restoring a contact kind.</summary>
/// <param name="CommandId">The idempotency key for this operation.</param>
/// <param name="ExpectedIsArchived">The archive state observed before the request.</param>
public sealed record ContactKindStateRequest(Guid CommandId, bool ExpectedIsArchived);
/// <summary>Request payload for deleting a contact kind.</summary>
/// <param name="CommandId">The idempotency key for this operation.</param>
/// <param name="ExpectedState">The kind state observed before deletion.</param>
public sealed record DeleteContactKindRequest(Guid CommandId, ContactKindExpectedState? ExpectedState);

/// <summary>Maps authenticated HTTP operations for client sources and contact kinds.</summary>
public static class ClientCatalogueEndpoints
{
    /// <summary>Registers client catalogue endpoints.</summary>
    /// <param name="endpoints">The endpoint route builder.</param>
    /// <returns>The supplied route builder for fluent registration.</returns>
    public static IEndpointRouteBuilder MapClientCatalogueEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var group = endpoints.MapGroup("/api/catalogues")
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.CataloguesManage));

        Describe(group.MapGet("/client-sources", ReadSourcesAsync).WithName("GetClientSources"));
        Describe(group.MapPost("/client-sources", CreateSourceAsync).WithName("CreateClientSource"));
        Describe(group.MapPut("/client-sources/{id:guid}", UpdateSourceAsync).WithName("UpdateClientSource"));
        Describe(group.MapDelete("/client-sources/{id:guid}", DeleteSourceAsync).WithName("DeleteClientSource"));
        Describe(group.MapPost("/client-sources/{id:guid}/archive", ArchiveSourceAsync).WithName("ArchiveClientSource"));
        Describe(group.MapPost("/client-sources/{id:guid}/restore", RestoreSourceAsync).WithName("RestoreClientSource"));

        Describe(group.MapGet("/contact-kinds", ReadContactKindsAsync).WithName("GetContactKinds"));
        Describe(group.MapPost("/contact-kinds", CreateContactKindAsync).WithName("CreateContactKind"));
        Describe(group.MapPut("/contact-kinds/{id:guid}", UpdateContactKindAsync).WithName("UpdateContactKind"));
        Describe(group.MapPost("/contact-kinds/{id:guid}/archive", ArchiveContactKindAsync).WithName("ArchiveContactKind"));
        Describe(group.MapPost("/contact-kinds/{id:guid}/restore", RestoreContactKindAsync).WithName("RestoreContactKind"));
        Describe(group.MapDelete("/contact-kinds/{id:guid}", DeleteContactKindAsync).WithName("DeleteContactKind"));
        return endpoints;
    }

    private static void Describe(RouteHandlerBuilder endpoint) => endpoint
        .ProducesProblem(StatusCodes.Status400BadRequest)
        .ProducesProblem(StatusCodes.Status401Unauthorized)
        .ProducesProblem(StatusCodes.Status403Forbidden)
        .ProducesProblem(StatusCodes.Status404NotFound)
        .ProducesProblem(StatusCodes.Status409Conflict);

    private static async Task<Results<Ok<IReadOnlyList<ClientSourceEntry>>, ProblemHttpResult>> ReadSourcesAsync(
        HttpContext context, CurrentStaff current, ClientCataloguesService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadSourcesAsync(current.Actor, cancellationToken))
            .ToHttpResult(TypedResults.Ok, MapIssue);
    }

    private static async Task<Results<Ok<IReadOnlyList<ContactKindEntry>>, ProblemHttpResult>> ReadContactKindsAsync(
        HttpContext context, CurrentStaff current, ClientCataloguesService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadContactKindsAsync(current.Actor, cancellationToken))
            .ToHttpResult(TypedResults.Ok, MapIssue);
    }

    private static async Task<Results<NoContent, ProblemHttpResult>> CreateSourceAsync(
        [FromBody] CreateClientSourceRequest request, CurrentStaff current, ClientCataloguesService service,
        CancellationToken cancellationToken) =>
        (await service.CreateSourceAsync(request.CommandId, request.Id, request.Name, current.Actor, cancellationToken))
        .ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> UpdateSourceAsync(
        Guid id, [FromBody] UpdateClientSourceRequest request, CurrentStaff current, ClientCataloguesService service,
        CancellationToken cancellationToken) =>
        (await service.RenameSourceAsync(request.CommandId, id, request.ExpectedName, request.Name, current.Actor, cancellationToken))
        .ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> DeleteSourceAsync(
        Guid id, [FromBody] DeleteClientSourceRequest request, CurrentStaff current, ClientCataloguesService service,
        CancellationToken cancellationToken) =>
        (await service.DeleteSourceAsync(request.CommandId, id, request.ExpectedName, current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> ArchiveSourceAsync(
        Guid id, [FromBody] ClientSourceStateRequest request, CurrentStaff current, ClientCataloguesService service,
        CancellationToken cancellationToken) =>
        (await service.SetClientSourceArchivedAsync(request.CommandId, id, request.ExpectedName,
            request.ExpectedIsArchived, true, current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> RestoreSourceAsync(
        Guid id, [FromBody] ClientSourceStateRequest request, CurrentStaff current, ClientCataloguesService service,
        CancellationToken cancellationToken) =>
        (await service.SetClientSourceArchivedAsync(request.CommandId, id, request.ExpectedName,
            request.ExpectedIsArchived, false, current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> CreateContactKindAsync(
        [FromBody] CreateContactKindRequest request, CurrentStaff current, ClientCataloguesService service,
        CancellationToken cancellationToken) =>
        (await service.CreateContactKindAsync(request.CommandId, request.Id, request.Name, request.Format, current.Actor, cancellationToken, request.Icon, request.Conversion))
        .ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> UpdateContactKindAsync(
        Guid id, [FromBody] UpdateContactKindRequest request, CurrentStaff current, ClientCataloguesService service,
        CancellationToken cancellationToken) =>
        (await service.UpdateContactKindAsync(request.CommandId, id, request.ExpectedState, request.Name, request.Format, current.Actor, cancellationToken, request.Icon, request.Conversion))
        .ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> ArchiveContactKindAsync(
        Guid id, [FromBody] ContactKindStateRequest request, CurrentStaff current, ClientCataloguesService service,
        CancellationToken cancellationToken) =>
        (await service.SetContactKindArchivedAsync(request.CommandId, id, request.ExpectedIsArchived, true, current.Actor, cancellationToken))
        .ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> RestoreContactKindAsync(
        Guid id, [FromBody] ContactKindStateRequest request, CurrentStaff current, ClientCataloguesService service,
        CancellationToken cancellationToken) =>
        (await service.SetContactKindArchivedAsync(request.CommandId, id, request.ExpectedIsArchived, false, current.Actor, cancellationToken))
        .ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> DeleteContactKindAsync(
        Guid id, [FromBody] DeleteContactKindRequest request, CurrentStaff current, ClientCataloguesService service,
        CancellationToken cancellationToken) =>
        (await service.DeleteContactKindAsync(request.CommandId, id, request.ExpectedState, current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static ApiIssue MapIssue(DomainIssue issue) => new(issue.Error.Code, "Проверьте данные справочника.", issue.Field);
}
