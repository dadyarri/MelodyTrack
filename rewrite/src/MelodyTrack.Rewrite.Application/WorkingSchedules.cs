using System.Security.Cryptography;
using System.Text.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;

namespace MelodyTrack.Rewrite.Application;

public enum WorkingScheduleRequestState { Pending, Approved, Rejected, Withdrawn }
public sealed record WorkingScheduleEmployee(StaffId StaffId, string Name, long Revision,
    WorkingScheduleDefinition? Schedule, bool NeedsInitialSetup)
{
    public override string ToString() => nameof(WorkingScheduleEmployee);
}
public sealed record WorkingScheduleRequestEntry(Guid Id, StaffId AuthorId, string AuthorName,
    WorkingScheduleRequestState State, string Comment, string? DecisionComment, long Revision,
    WorkingScheduleDefinition Schedule)
{
    public override string ToString() => nameof(WorkingScheduleRequestEntry);
}
public sealed record WorkingScheduleOverview(StaffId OwnStaffId, bool CanPrepare, bool CanManage,
    bool AvailabilityCheckAvailable, bool OwnNeedsInitialSetup,
    IReadOnlyList<WorkingScheduleEmployee> Employees, IReadOnlyList<WorkingScheduleRequestEntry> Requests)
{
    public override string ToString() => nameof(WorkingScheduleOverview);
}

public enum WorkingScheduleCommandKind { CreateRequest, EditRequest, WithdrawRequest, RejectRequest, ApproveRequest, ApplyDirect }
public sealed record WorkingScheduleCommand(Guid CommandId, StaffId AuthorId, WorkingScheduleCommandKind Kind,
    Guid TargetId, long ExpectedRevision, WorkingScheduleDefinition? Schedule = null,
    string? Comment = null, string? DecisionComment = null)
{
    public byte[] Fingerprint() => SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(this));
    public override string ToString() => nameof(WorkingScheduleCommand);
}

public interface IWorkingSchedulesStore
{
    Task<Result<WorkingScheduleOverview, ErrorList>> ReadOverviewAsync(StaffId actorId, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> ExecuteAsync(WorkingScheduleCommand command, CancellationToken cancellationToken);
}

public sealed class WorkingSchedulesService(IWorkingSchedulesStore store, ICurrentStaffAccess currentStaffAccess)
{
    public async Task<Result<WorkingScheduleOverview, OperationError>> ReadOverviewAsync(Actor actor,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff) return new OperationError.Forbidden();
        var current = await currentStaffAccess.ResolveAsync(staff.Id, cancellationToken);
        if (current.IsFailure) return Map<WorkingScheduleOverview>(current.Error);
        var result = await store.ReadOverviewAsync(staff.Id, cancellationToken);
        if (result.IsFailure) return Map<WorkingScheduleOverview>(result.Error);
        var liveActor = current.Value;
        var canPrepare = liveActor.HasPermission(StaffPermission.WorkingSchedulePrepare, subjectOwner: liveActor.Id);
        var canManage = liveActor.Role == StaffRole.Superuser && liveActor.HasPermission(StaffPermission.WorkingScheduleApproval);
        var employees = canManage ? result.Value.Employees : result.Value.Employees.Where(item => item.StaffId == staff.Id).ToArray();
        var requests = canManage ? result.Value.Requests : result.Value.Requests.Where(item => item.AuthorId == staff.Id).ToArray();
        var own = employees.FirstOrDefault(item => item.StaffId == staff.Id);
        employees = employees.Select(item => item with { NeedsInitialSetup = item.Schedule is null
            && !result.Value.Requests.Any(request => request.AuthorId == item.StaffId && request.State == WorkingScheduleRequestState.Pending) }).ToArray();
        own = employees.FirstOrDefault(item => item.StaffId == staff.Id);
        return result.Value with { CanPrepare = canPrepare, CanManage = canManage,
            AvailabilityCheckAvailable = false, OwnNeedsInitialSetup = own?.NeedsInitialSetup ?? false,
            Employees = employees.ToArray(), Requests = requests.ToArray() };
    }

    public async Task<UnitResult<OperationError>> ExecuteAsync(WorkingScheduleCommand command, Actor actor,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff || staff.Id != command.AuthorId)
            return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (command.CommandId == Guid.Empty || command.TargetId == Guid.Empty || command.ExpectedRevision < 0)
            return UnitResult.Failure<OperationError>(new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "command")));
        if (command.Kind == WorkingScheduleCommandKind.CreateRequest && staff.Role == StaffRole.Superuser)
            return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        var validation = command.Kind switch
        {
            WorkingScheduleCommandKind.CreateRequest or WorkingScheduleCommandKind.EditRequest or WorkingScheduleCommandKind.ApplyDirect
            => MelodyTrack.Rewrite.Domain.Rules.WorkingScheduleRules.ValidateDefinition(command.Schedule),
            _ => UnitResult.Success<ErrorList>()
        };
        if (validation.IsFailure) return UnitResult.Failure<OperationError>(new OperationError.Validation(validation.Error));
        if ((command.Kind is WorkingScheduleCommandKind.CreateRequest or WorkingScheduleCommandKind.EditRequest)
            && string.IsNullOrWhiteSpace(command.Comment))
            return UnitResult.Failure<OperationError>(new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "comment")));
        if ((command.Kind is WorkingScheduleCommandKind.CreateRequest or WorkingScheduleCommandKind.EditRequest or WorkingScheduleCommandKind.WithdrawRequest)
            && !staff.HasPermission(StaffPermission.WorkingSchedulePrepare, subjectOwner: staff.Id))
            return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if ((command.Kind is WorkingScheduleCommandKind.ApproveRequest or WorkingScheduleCommandKind.RejectRequest or WorkingScheduleCommandKind.ApplyDirect)
            && (staff.Role != StaffRole.Superuser || !staff.HasPermission(StaffPermission.WorkingScheduleApproval)))
            return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        var result = await store.ExecuteAsync(command, cancellationToken);
        if (result.IsSuccess) return UnitResult.Success<OperationError>();
        return MapUnit(result.Error);
    }

    private static Result<T, OperationError> Map<T>(ErrorList errors) => errors.Issues.Any(issue => issue.Error is ModelError.Forbidden)
        ? new OperationError.Forbidden() : errors.Issues.Any(issue => issue.Error is ModelError.NotFound)
            ? new OperationError.NotFound() : errors.Issues.Any(issue => issue.Error is ModelError.InvalidValue)
                ? new OperationError.Validation(errors) : new OperationError.Conflict(errors);

    private static UnitResult<OperationError> MapUnit(ErrorList errors) => errors.Issues.Any(issue => issue.Error is ModelError.Forbidden)
        ? UnitResult.Failure<OperationError>(new OperationError.Forbidden())
        : errors.Issues.Any(issue => issue.Error is ModelError.NotFound)
            ? UnitResult.Failure<OperationError>(new OperationError.NotFound())
            : errors.Issues.Any(issue => issue.Error is ModelError.InvalidValue)
                ? UnitResult.Failure<OperationError>(new OperationError.Validation(errors))
                : UnitResult.Failure<OperationError>(new OperationError.Conflict(errors));
}
