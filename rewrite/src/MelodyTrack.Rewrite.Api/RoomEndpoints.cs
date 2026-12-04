using System.Text.Json.Serialization;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;

namespace MelodyTrack.Rewrite.Api;

public sealed record CreateRoomRequest(Guid CommandId, Guid Id, string? Name, string? Comment)
{
    public override string ToString() => nameof(CreateRoomRequest);
}

public sealed record UpdateRoomRequest(
    Guid CommandId,
    [property: JsonRequired] string? ExpectedName,
    [property: JsonRequired] string? ExpectedComment,
    [property: JsonRequired] bool ExpectedIsArchived,
    string? Name,
    string? Comment)
{
    public override string ToString() => nameof(UpdateRoomRequest);
}

public sealed record DeleteRoomRequest(
    Guid CommandId,
    [property: JsonRequired] string? ExpectedName,
    [property: JsonRequired] string? ExpectedComment,
    [property: JsonRequired] bool ExpectedIsArchived)
{
    public override string ToString() => nameof(DeleteRoomRequest);
}

public sealed record RoomArchiveRequest(
    Guid CommandId,
    [property: JsonRequired] string? ExpectedName,
    [property: JsonRequired] string? ExpectedComment,
    [property: JsonRequired] bool ExpectedIsArchived)
{
    public override string ToString() => nameof(RoomArchiveRequest);
}

public sealed record RestoreRoomRequest(
    Guid CommandId,
    [property: JsonRequired] string? ExpectedName,
    [property: JsonRequired] string? ExpectedComment,
    [property: JsonRequired] bool ExpectedIsArchived,
    string? Name,
    string? Comment)
{
    public override string ToString() => nameof(RestoreRoomRequest);
}

public static class RoomEndpoints
{
    public static IEndpointRouteBuilder MapRoomEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var group = endpoints.MapGroup("/api/catalogues/rooms")
            .RequireAuthorization(StaffAuthorizationExtensions.Policy(StaffPermission.CataloguesManage));
        Describe(group.MapGet("", ReadAsync).WithName("GetRooms"));
        Describe(group.MapPost("", CreateAsync).WithName("CreateRoom"));
        Describe(group.MapPut("/{id:guid}", UpdateAsync).WithName("UpdateRoom"));
        Describe(group.MapDelete("/{id:guid}", DeleteAsync).WithName("DeleteRoom"));
        Describe(group.MapPost("/{id:guid}/archive", ArchiveAsync).WithName("ArchiveRoom"));
        Describe(group.MapPost("/{id:guid}/restore", RestoreAsync).WithName("RestoreRoom"));
        return endpoints;
    }

    private static RouteHandlerBuilder Describe(RouteHandlerBuilder endpoint) => endpoint
        .ProducesProblem(StatusCodes.Status400BadRequest)
        .ProducesProblem(StatusCodes.Status401Unauthorized)
        .ProducesProblem(StatusCodes.Status403Forbidden)
        .ProducesProblem(StatusCodes.Status404NotFound)
        .ProducesProblem(StatusCodes.Status409Conflict);

    private static async Task<Results<Ok<IReadOnlyList<RoomEntry>>, ProblemHttpResult>> ReadAsync(
        HttpContext context, CurrentStaff current, RoomsService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadAsync(current.Actor, cancellationToken))
            .ToHttpResult(TypedResults.Ok, MapIssue);
    }

    private static async Task<Results<NoContent, ProblemHttpResult>> CreateAsync(
        [FromBody] CreateRoomRequest request, CurrentStaff current, RoomsService service,
        CancellationToken cancellationToken) =>
        (await service.CreateAsync(request.CommandId, request.Id, request.Name, request.Comment,
            current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> UpdateAsync(Guid id,
        [FromBody] UpdateRoomRequest request, CurrentStaff current, RoomsService service,
        CancellationToken cancellationToken) =>
        (await service.UpdateAsync(request.CommandId, id,
            new RoomExpectedState(request.ExpectedName, request.ExpectedComment, request.ExpectedIsArchived),
            request.Name, request.Comment, current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> DeleteAsync(Guid id,
        [FromBody] DeleteRoomRequest request, CurrentStaff current, RoomsService service,
        CancellationToken cancellationToken) =>
        (await service.DeleteAsync(request.CommandId, id,
            new RoomExpectedState(request.ExpectedName, request.ExpectedComment, request.ExpectedIsArchived),
            current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> ArchiveAsync(Guid id,
        [FromBody] RoomArchiveRequest request, CurrentStaff current, RoomsService service,
        CancellationToken cancellationToken) =>
        (await service.ArchiveAsync(request.CommandId, id,
            new RoomExpectedState(request.ExpectedName, request.ExpectedComment, request.ExpectedIsArchived),
            current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static async Task<Results<NoContent, ProblemHttpResult>> RestoreAsync(Guid id,
        [FromBody] RestoreRoomRequest request, CurrentStaff current, RoomsService service,
        CancellationToken cancellationToken) =>
        (await service.RestoreAsync(request.CommandId, id,
            new RoomExpectedState(request.ExpectedName, request.ExpectedComment, request.ExpectedIsArchived),
            request.Name, request.Comment, current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static ApiIssue MapIssue(DomainIssue issue) => new(issue.Error.Code,
        "Проверьте данные помещения и его текущее состояние.", issue.Field);
}
