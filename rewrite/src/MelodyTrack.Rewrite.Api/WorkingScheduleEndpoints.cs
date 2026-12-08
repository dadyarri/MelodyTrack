using System.Text.Json.Serialization;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;

namespace MelodyTrack.Rewrite.Api;

public sealed record WorkingScheduleEmployeeResponse(Guid StaffId, string Name, long Revision,
    WorkingScheduleDefinition? Schedule, bool NeedsInitialSetup)
{
    public override string ToString() => nameof(WorkingScheduleEmployeeResponse);
}
public sealed record WorkingScheduleRequestResponse(Guid Id, Guid AuthorId, string AuthorName, string State,
    string Comment, string? DecisionComment, long Revision, WorkingScheduleDefinition Schedule)
{
    public override string ToString() => nameof(WorkingScheduleRequestResponse);
}
public sealed record WorkingScheduleOverviewResponse(Guid OwnStaffId, bool CanPrepare, bool CanManage,
    bool AvailabilityCheckAvailable, bool OwnNeedsInitialSetup,
    IReadOnlyList<WorkingScheduleEmployeeResponse> Employees, IReadOnlyList<WorkingScheduleRequestResponse> Requests)
{
    public override string ToString() => nameof(WorkingScheduleOverviewResponse);
}
public sealed record CreateWorkingScheduleRequest(Guid CommandId, Guid Id, string Comment,
    [property: JsonRequired] WorkingScheduleDefinition Schedule)
{
    public override string ToString() => nameof(CreateWorkingScheduleRequest);
}
public sealed record EditWorkingScheduleRequest(Guid CommandId, [property: JsonRequired] long ExpectedRevision,
    string Comment, [property: JsonRequired] WorkingScheduleDefinition Schedule)
{
    public override string ToString() => nameof(EditWorkingScheduleRequest);
}
public sealed record WorkingScheduleRevisionRequest(Guid CommandId, [property: JsonRequired] long ExpectedRevision)
{
    public override string ToString() => nameof(WorkingScheduleRevisionRequest);
}
public sealed record RejectWorkingScheduleRequest(Guid CommandId, [property: JsonRequired] long ExpectedRevision,
    string DecisionComment)
{
    public override string ToString() => nameof(RejectWorkingScheduleRequest);
}
public sealed record ApplyWorkingScheduleRequest(Guid CommandId, [property: JsonRequired] long ExpectedRevision,
    [property: JsonRequired] WorkingScheduleDefinition Schedule)
{
    public override string ToString() => nameof(ApplyWorkingScheduleRequest);
}

public static class WorkingScheduleEndpoints
{
    public static IEndpointRouteBuilder MapWorkingScheduleEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var schedules = endpoints.MapGroup("/api/working-schedules").RequireAuthorization();
        Describe(schedules.MapGet("", ReadOverviewAsync).WithName("GetWorkingScheduleOverview"));
        Describe(schedules.MapPut("/{staffId:guid}", ApplyDirectAsync).WithName("ApplyWorkingScheduleDirect"));

        var requests = endpoints.MapGroup("/api/working-schedule-requests").RequireAuthorization();
        Describe(requests.MapPost("", CreateAsync).WithName("CreateWorkingScheduleRequest"));
        Describe(requests.MapPut("/{id:guid}", EditAsync).WithName("EditWorkingScheduleRequest"));
        Describe(requests.MapPost("/{id:guid}/withdraw", WithdrawAsync).WithName("WithdrawWorkingScheduleRequest"));
        Describe(requests.MapPost("/{id:guid}/reject", RejectAsync).WithName("RejectWorkingScheduleRequest"));
        Describe(requests.MapPost("/{id:guid}/approve", ApproveAsync).WithName("ApproveWorkingScheduleRequest"));
        return endpoints;
    }

    private static RouteHandlerBuilder Describe(RouteHandlerBuilder endpoint) => endpoint
        .ProducesProblem(StatusCodes.Status400BadRequest).ProducesProblem(StatusCodes.Status401Unauthorized)
        .ProducesProblem(StatusCodes.Status403Forbidden).ProducesProblem(StatusCodes.Status404NotFound)
        .ProducesProblem(StatusCodes.Status409Conflict);

    private static async Task<Results<Ok<WorkingScheduleOverviewResponse>, ProblemHttpResult>> ReadOverviewAsync(
        HttpContext context, CurrentStaff current, WorkingSchedulesService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadOverviewAsync(current.Actor, cancellationToken)).ToHttpResult(overview => TypedResults.Ok(
            new WorkingScheduleOverviewResponse(overview.OwnStaffId.Value, overview.CanPrepare, overview.CanManage,
                overview.AvailabilityCheckAvailable, overview.OwnNeedsInitialSetup,
                overview.Employees.Select(item => new WorkingScheduleEmployeeResponse(item.StaffId.Value, item.Name,
                    item.Revision, item.Schedule, item.NeedsInitialSetup)).ToArray(),
                overview.Requests.Select(item => new WorkingScheduleRequestResponse(item.Id, item.AuthorId.Value,
                    item.AuthorName, item.State.ToString().ToLowerInvariant(), item.Comment, item.DecisionComment,
                    item.Revision, item.Schedule)).ToArray())), MapIssue);
    }

    private static Task<Results<NoContent, ProblemHttpResult>> CreateAsync([FromBody] CreateWorkingScheduleRequest request,
        CurrentStaff current, WorkingSchedulesService service, CancellationToken token) => ExecuteAsync(
        new(request.CommandId, current.Actor.Id, WorkingScheduleCommandKind.CreateRequest, request.Id, 0,
            request.Schedule, request.Comment), current, service, token);

    private static Task<Results<NoContent, ProblemHttpResult>> EditAsync(Guid id, [FromBody] EditWorkingScheduleRequest request,
        CurrentStaff current, WorkingSchedulesService service, CancellationToken token) => ExecuteAsync(
        new(request.CommandId, current.Actor.Id, WorkingScheduleCommandKind.EditRequest, id, request.ExpectedRevision,
            request.Schedule, request.Comment), current, service, token);

    private static Task<Results<NoContent, ProblemHttpResult>> WithdrawAsync(Guid id,
        [FromBody] WorkingScheduleRevisionRequest request, CurrentStaff current, WorkingSchedulesService service,
        CancellationToken token) => ExecuteAsync(new(request.CommandId, current.Actor.Id,
            WorkingScheduleCommandKind.WithdrawRequest, id, request.ExpectedRevision), current, service, token);

    private static Task<Results<NoContent, ProblemHttpResult>> RejectAsync(Guid id,
        [FromBody] RejectWorkingScheduleRequest request, CurrentStaff current, WorkingSchedulesService service,
        CancellationToken token) => ExecuteAsync(new(request.CommandId, current.Actor.Id,
            WorkingScheduleCommandKind.RejectRequest, id, request.ExpectedRevision,
            DecisionComment: request.DecisionComment), current, service, token);

    private static Task<Results<NoContent, ProblemHttpResult>> ApproveAsync(Guid id,
        [FromBody] WorkingScheduleRevisionRequest request, CurrentStaff current, WorkingSchedulesService service,
        CancellationToken token) => ExecuteAsync(new(request.CommandId, current.Actor.Id,
            WorkingScheduleCommandKind.ApproveRequest, id, request.ExpectedRevision), current, service, token);

    private static Task<Results<NoContent, ProblemHttpResult>> ApplyDirectAsync(Guid staffId,
        [FromBody] ApplyWorkingScheduleRequest request, CurrentStaff current, WorkingSchedulesService service,
        CancellationToken token) => ExecuteAsync(new(request.CommandId, current.Actor.Id,
            WorkingScheduleCommandKind.ApplyDirect, staffId, request.ExpectedRevision, request.Schedule), current, service, token);

    private static async Task<Results<NoContent, ProblemHttpResult>> ExecuteAsync(WorkingScheduleCommand command,
        CurrentStaff current, WorkingSchedulesService service, CancellationToken cancellationToken) =>
        (await service.ExecuteAsync(command, current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static ApiIssue MapIssue(DomainIssue issue) => new(issue.Error.Code,
        "Проверьте интервалы рабочего графика и текущее состояние заявки.", issue.Field);
}
