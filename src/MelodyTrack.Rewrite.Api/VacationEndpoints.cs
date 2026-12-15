using System.Text.Json.Serialization;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;

namespace MelodyTrack.Rewrite.Api;

public sealed record VacationResponse(Guid Id, string SubjectType, Guid SubjectId,
    DateTimeOffset StartsAt, DateTimeOffset EndsAt, string? Comment, long Revision, bool IsDeleted)
{
    public string? Name { get; init; }
    public override string ToString() => nameof(VacationResponse);
}

public sealed record VacationSubjectOptionResponse(Guid Id, string Name);
public sealed record VacationSubjectPageResponse(IReadOnlyList<VacationSubjectOptionResponse> Items, bool HasMore);

public sealed record VacationRequestResponse(Guid Id, Guid AuthorId, string State,
    DateTimeOffset StartsAt, DateTimeOffset EndsAt, Guid? TargetVacationId, bool IsDeletion,
    string Comment, string? DecisionComment, Guid? ResultVacationId, long Revision)
{
    public string? Name { get; init; }
    public override string ToString() => nameof(VacationRequestResponse);
}

public sealed record CreateVacationRequest(Guid CommandId, Guid Id, Guid? ClientId, Guid? StaffId,
    DateTimeOffset StartsAt, DateTimeOffset EndsAt, string? Comment)
{
    public override string ToString() => nameof(CreateVacationRequest);
}

public sealed record ChangeVacationRequest(Guid CommandId, [property: JsonRequired] long ExpectedRevision,
    DateTimeOffset StartsAt, DateTimeOffset EndsAt)
{
    public override string ToString() => nameof(ChangeVacationRequest);
}

public sealed record VacationRevisionRequest(Guid CommandId, [property: JsonRequired] long ExpectedRevision)
{
    public override string ToString() => nameof(VacationRevisionRequest);
}

public sealed record SubmitVacationRequest(Guid CommandId, Guid Id, Guid? TargetVacationId,
    bool IsDeletion, DateTimeOffset? StartsAt, DateTimeOffset? EndsAt, string? Comment)
{
    public override string ToString() => nameof(SubmitVacationRequest);
}

public sealed record EditVacationRequest(Guid CommandId, [property: JsonRequired] long ExpectedRevision,
    DateTimeOffset? StartsAt, DateTimeOffset? EndsAt, string? Comment)
{
    public override string ToString() => nameof(EditVacationRequest);
}

public sealed record DecideVacationRequest(Guid CommandId, [property: JsonRequired] long ExpectedRevision,
    Guid? VacationId, DateTimeOffset? StartsAt, DateTimeOffset? EndsAt, string? Comment)
{
    public override string ToString() => nameof(DecideVacationRequest);
}

public sealed record VacationDirectoryRequest
{
    [FromQuery(Name = "q")] public string? Q { get; init; }
    [FromQuery(Name = "sort")] public string? Sort { get; init; }
    [FromQuery(Name = "page")] public int? Page { get; init; }
    [FromQuery(Name = "pageSize")] public int? PageSize { get; init; }
    [FromQuery(Name = "clientId")] public Guid? ClientId { get; init; }
    [FromQuery(Name = "state")] public string? State { get; init; }
    [FromQuery(Name = "subjectType")] public string? SubjectType { get; init; }
    public VacationDirectoryQuery ToQuery(bool requests) => new(Q, Sort ?? "startsAt:desc", Page ?? 1,
        PageSize ?? 20, State ?? (requests ? "pending" : "all"), ClientId,
        requests ? "staff" : SubjectType ?? (ClientId is null ? "staff" : "client"));
    public override string ToString() => nameof(VacationDirectoryRequest);
}

public static class VacationEndpoints
{
    public static IEndpointRouteBuilder MapVacationEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var vacations = endpoints.MapGroup("/api/vacations").RequireAuthorization();
        Describe(vacations.MapGet("", ReadVacationsAsync).WithName("GetVacations"));
        Describe(vacations.MapGet("/page", ReadVacationPageAsync).WithName("GetVacationPage"));
        Describe(vacations.MapGet("/subjects", ReadSubjectsAsync).WithName("GetVacationSubjects"));
        Describe(vacations.MapGet("/{id:guid}/history", ReadVacationHistoryAsync).WithName("GetVacationHistory"));
        Describe(vacations.MapPost("", CreateAsync).WithName("CreateVacation"));
        Describe(vacations.MapPut("/{id:guid}", ChangeAsync).WithName("ChangeVacation"));
        Describe(vacations.MapDelete("/{id:guid}", DeleteAsync).WithName("DeleteVacation"));

        var requests = endpoints.MapGroup("/api/vacation-requests").RequireAuthorization();
        Describe(requests.MapGet("", ReadRequestsAsync).WithName("GetVacationRequests"));
        Describe(requests.MapGet("/page", ReadRequestPageAsync).WithName("GetVacationRequestPage"));
        Describe(requests.MapGet("/{id:guid}/history", ReadRequestHistoryAsync).WithName("GetVacationRequestHistory"));
        Describe(requests.MapPost("", SubmitAsync).WithName("SubmitVacationRequest"));
        Describe(requests.MapPut("/{id:guid}", EditAsync).WithName("EditVacationRequest"));
        Describe(requests.MapPost("/{id:guid}/withdraw", WithdrawAsync).WithName("WithdrawVacationRequest"));
        Describe(requests.MapPost("/{id:guid}/reject", RejectAsync).WithName("RejectVacationRequest"));
        Describe(requests.MapPost("/{id:guid}/approve", ApproveAsync).WithName("ApproveVacationRequest"));
        Describe(requests.MapPost("/{id:guid}/approve-change", ApproveChangeAsync).WithName("ApproveVacationChange"));
        Describe(requests.MapPost("/{id:guid}/approve-deletion", ApproveDeletionAsync).WithName("ApproveVacationDeletion"));
        return endpoints;
    }

    private static RouteHandlerBuilder Describe(RouteHandlerBuilder endpoint) => endpoint
        .ProducesProblem(StatusCodes.Status400BadRequest).ProducesProblem(StatusCodes.Status401Unauthorized)
        .ProducesProblem(StatusCodes.Status403Forbidden).ProducesProblem(StatusCodes.Status404NotFound)
        .ProducesProblem(StatusCodes.Status409Conflict);

    private static async Task<Results<Ok<VacationDirectoryPage<VacationResponse>>, ProblemHttpResult>> ReadVacationPageAsync(
        [AsParameters] VacationDirectoryRequest request, HttpContext context, CurrentStaff current,
        VacationDirectoryService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadVacationsAsync(current.Actor, request.ToQuery(false), cancellationToken)).ToHttpResult(
            page => TypedResults.Ok(new VacationDirectoryPage<VacationResponse>(page.Items.Select(item =>
            {
                var entry = item.Vacation;
                return new VacationResponse(entry.Id.Value, entry.Subject is VacationSubject.Client ? "client" : "staff",
                    entry.Subject switch { VacationSubject.Client client => client.Id.Value, VacationSubject.Staff staff => staff.Id.Value },
                    entry.Period.StartsAt, entry.Period.EndsAt, entry.Comment, entry.Revision, entry.IsDeleted) { Name = item.Name };
            }).ToArray(), page.Page, page.PageSize, page.TotalCount, page.TotalPages)), MapIssue);
    }

    private static async Task<Results<Ok<VacationDirectoryPage<VacationRequestResponse>>, ProblemHttpResult>> ReadRequestPageAsync(
        [AsParameters] VacationDirectoryRequest request, HttpContext context, CurrentStaff current,
        VacationDirectoryService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadRequestsAsync(current.Actor, request.ToQuery(true), cancellationToken)).ToHttpResult(
            page => TypedResults.Ok(new VacationDirectoryPage<VacationRequestResponse>(page.Items.Select(item =>
            {
                var entry = item.Request;
                return new VacationRequestResponse(entry.Id.Value, entry.AuthorId.Value, entry.State.ToString().ToLowerInvariant(),
                    entry.Period.StartsAt, entry.Period.EndsAt, entry.TargetVacationId?.Value, entry.IsDeletion,
                    entry.Comment, entry.DecisionComment, entry.ResultVacationId?.Value, entry.Revision) { Name = item.Name };
            }).ToArray(), page.Page, page.PageSize, page.TotalCount, page.TotalPages)), MapIssue);
    }

    private static async Task<Results<Ok<IReadOnlyList<VacationResponse>>, ProblemHttpResult>> ReadVacationsAsync(
        Guid? clientId, HttpContext context, CurrentStaff current, VacationsService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadVacationsAsync(current.Actor, clientId, cancellationToken)).ToHttpResult(
            entries => TypedResults.Ok<IReadOnlyList<VacationResponse>>(entries.Select(entry => new VacationResponse(
                entry.Id.Value, entry.Subject is VacationSubject.Client ? "client" : "staff",
                entry.Subject switch { VacationSubject.Client client => client.Id.Value, VacationSubject.Staff staff => staff.Id.Value },
                entry.Period.StartsAt, entry.Period.EndsAt, entry.Comment, entry.Revision, entry.IsDeleted)).ToArray()), MapIssue);
    }

    private static async Task<Results<Ok<VacationSubjectPageResponse>, ProblemHttpResult>> ReadSubjectsAsync(
        string kind, string? q, Guid? id, HttpContext context, CurrentStaff current,
        VacationSubjectsService service, CancellationToken cancellationToken, int page = 1)
    {
        context.Response.Headers.CacheControl = "no-store";
        var result = await service.ReadAsync(current.Actor, new VacationSubjectQuery(kind, q, page, id), cancellationToken);
        return result.ToHttpResult(
            subjects => TypedResults.Ok(new VacationSubjectPageResponse(subjects.Items
                .Select(subject => new VacationSubjectOptionResponse(subject.Id, subject.Name)).ToArray(), subjects.HasMore)),
            MapIssue);
    }

    private static async Task<Results<Ok<IReadOnlyList<VacationRequestResponse>>, ProblemHttpResult>> ReadRequestsAsync(
        HttpContext context, CurrentStaff current, VacationsService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadRequestsAsync(current.Actor, cancellationToken)).ToHttpResult(
            entries => TypedResults.Ok<IReadOnlyList<VacationRequestResponse>>(entries.Select(entry => new VacationRequestResponse(
                entry.Id.Value, entry.AuthorId.Value, entry.State.ToString().ToLowerInvariant(),
                entry.Period.StartsAt, entry.Period.EndsAt, entry.TargetVacationId?.Value, entry.IsDeletion,
                entry.Comment, entry.DecisionComment, entry.ResultVacationId?.Value, entry.Revision) { Name = entry.Name }).ToArray()), MapIssue);
    }

    private static async Task<Results<Ok<IReadOnlyList<VacationHistoryEntry>>, ProblemHttpResult>> ReadVacationHistoryAsync(
        Guid id, HttpContext context, CurrentStaff current, VacationsService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadVacationHistoryAsync(current.Actor, new(id), cancellationToken)).ToHttpResult(TypedResults.Ok, MapIssue);
    }

    private static async Task<Results<Ok<IReadOnlyList<VacationHistoryEntry>>, ProblemHttpResult>> ReadRequestHistoryAsync(
        Guid id, HttpContext context, CurrentStaff current, VacationsService service, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        return (await service.ReadRequestHistoryAsync(current.Actor, new(id), cancellationToken)).ToHttpResult(TypedResults.Ok, MapIssue);
    }

    private static Task<Results<NoContent, ProblemHttpResult>> CreateAsync([FromBody] CreateVacationRequest request,
        CurrentStaff current, VacationsService service, CancellationToken cancellationToken) =>
        ExecuteAsync(new(request.CommandId, current.Actor.Id,
            request.ClientId.HasValue ? VacationCommandKinds.CreateClientVacation : VacationCommandKinds.CreateStaffVacation,
            request.Id, 0, ClientId: request.ClientId, StaffSubjectId: request.StaffId,
            StartsAt: request.StartsAt, EndsAt: request.EndsAt, Comment: request.Comment), current, service, cancellationToken);

    private static Task<Results<NoContent, ProblemHttpResult>> ChangeAsync(Guid id, [FromBody] ChangeVacationRequest request,
        CurrentStaff current, VacationsService service, CancellationToken cancellationToken) =>
        ExecuteAsync(new(request.CommandId, current.Actor.Id, VacationCommandKinds.ChangeVacation, id,
            request.ExpectedRevision, StartsAt: request.StartsAt, EndsAt: request.EndsAt), current, service, cancellationToken);

    private static Task<Results<NoContent, ProblemHttpResult>> DeleteAsync(Guid id, [FromBody] VacationRevisionRequest request,
        CurrentStaff current, VacationsService service, CancellationToken cancellationToken) =>
        ExecuteAsync(new(request.CommandId, current.Actor.Id, VacationCommandKinds.DeleteVacation, id,
            request.ExpectedRevision), current, service, cancellationToken);

    private static Task<Results<NoContent, ProblemHttpResult>> SubmitAsync([FromBody] SubmitVacationRequest request,
        CurrentStaff current, VacationsService service, CancellationToken cancellationToken) =>
        ExecuteAsync(new(request.CommandId, current.Actor.Id, VacationCommandKinds.CreateRequest, request.Id, 0,
            TargetVacationId: request.TargetVacationId, StartsAt: request.StartsAt, EndsAt: request.EndsAt,
            Comment: request.Comment, IsDeletion: request.IsDeletion), current, service, cancellationToken);

    private static Task<Results<NoContent, ProblemHttpResult>> EditAsync(Guid id, [FromBody] EditVacationRequest request,
        CurrentStaff current, VacationsService service, CancellationToken cancellationToken) =>
        ExecuteAsync(new(request.CommandId, current.Actor.Id, VacationCommandKinds.EditRequest, id, request.ExpectedRevision,
            StartsAt: request.StartsAt, EndsAt: request.EndsAt, Comment: request.Comment), current, service, cancellationToken);

    private static Task<Results<NoContent, ProblemHttpResult>> WithdrawAsync(Guid id, [FromBody] VacationRevisionRequest request,
        CurrentStaff current, VacationsService service, CancellationToken cancellationToken) =>
        ExecuteAsync(new(request.CommandId, current.Actor.Id, VacationCommandKinds.WithdrawRequest, id,
            request.ExpectedRevision), current, service, cancellationToken);

    private static Task<Results<NoContent, ProblemHttpResult>> RejectAsync(Guid id, [FromBody] DecideVacationRequest request,
        CurrentStaff current, VacationsService service, CancellationToken cancellationToken) =>
        DecideAsync(id, request, VacationCommandKinds.RejectRequest, current, service, cancellationToken);

    private static Task<Results<NoContent, ProblemHttpResult>> ApproveAsync(Guid id, [FromBody] DecideVacationRequest request,
        CurrentStaff current, VacationsService service, CancellationToken cancellationToken) =>
        DecideAsync(id, request, VacationCommandKinds.ApproveNewVacation, current, service, cancellationToken);

    private static Task<Results<NoContent, ProblemHttpResult>> ApproveChangeAsync(Guid id, [FromBody] DecideVacationRequest request,
        CurrentStaff current, VacationsService service, CancellationToken cancellationToken) =>
        DecideAsync(id, request, VacationCommandKinds.ApproveVacationChange, current, service, cancellationToken);

    private static Task<Results<NoContent, ProblemHttpResult>> ApproveDeletionAsync(Guid id, [FromBody] DecideVacationRequest request,
        CurrentStaff current, VacationsService service, CancellationToken cancellationToken) =>
        DecideAsync(id, request, VacationCommandKinds.ApproveVacationDeletion, current, service, cancellationToken);

    private static Task<Results<NoContent, ProblemHttpResult>> DecideAsync(Guid id, DecideVacationRequest request,
        string kind, CurrentStaff current, VacationsService service, CancellationToken cancellationToken) =>
        ExecuteAsync(new(request.CommandId, current.Actor.Id, kind, id, request.ExpectedRevision,
            VacationId: request.VacationId, StartsAt: request.StartsAt, EndsAt: request.EndsAt,
            DecisionComment: request.Comment), current, service, cancellationToken);

    private static async Task<Results<NoContent, ProblemHttpResult>> ExecuteAsync(VacationCommand command,
        CurrentStaff current, VacationsService service, CancellationToken cancellationToken) =>
        (await service.ExecuteAsync(command, current.Actor, cancellationToken)).ToHttpResult(MapIssue);

    private static ApiIssue MapIssue(DomainIssue issue) => new(issue.Error.Code,
        "Проверьте данные отпуска, пересечения и текущее состояние заявки.", issue.Field);
}
