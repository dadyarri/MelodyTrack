using System.Security.Cryptography;
using System.Text.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Application;

/// <summary>Stable operation names accepted by the vacation command endpoint mapping.</summary>
public static class VacationCommandKinds
{
    public const string CreateClientVacation = "vacation.create-client";
    public const string CreateStaffVacation = "vacation.create-staff";
    public const string ChangeVacation = "vacation.change";
    public const string DeleteVacation = "vacation.delete";
    public const string CreateRequest = "vacation-request.create";
    public const string EditRequest = "vacation-request.edit";
    public const string WithdrawRequest = "vacation-request.withdraw";
    public const string RejectRequest = "vacation-request.reject";
    public const string ApproveNewVacation = "vacation-request.approve-new";
    public const string ApproveVacationChange = "vacation-request.approve-change";
    public const string ApproveVacationDeletion = "vacation-request.approve-deletion";

    public static readonly IReadOnlySet<string> All = new HashSet<string>(StringComparer.Ordinal)
    {
        CreateClientVacation, CreateStaffVacation, ChangeVacation, DeleteVacation, CreateRequest,
        EditRequest, WithdrawRequest, RejectRequest, ApproveNewVacation, ApproveVacationChange,
        ApproveVacationDeletion
    };
}

/// <summary>Data for one transactionally applied vacation or request command.</summary>
public sealed record VacationCommand(Guid CommandId, StaffId AuthorId, string Kind, Guid TargetId,
    long ExpectedRevision, Guid? ClientId = null, Guid? StaffSubjectId = null, Guid? VacationId = null,
    Guid? TargetVacationId = null, bool IsDeletion = false,
    DateTimeOffset? StartsAt = null, DateTimeOffset? EndsAt = null, string? Comment = null,
    string? DecisionComment = null)
{
    public byte[] Fingerprint() => SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(this));

    public override string ToString() => nameof(VacationCommand);
}

/// <summary>Current vacation projection; the comment is returned only after read authorization.</summary>
public sealed record VacationEntry(VacationId Id, VacationSubject Subject, TimeInterval Period,
    string? Comment, long Revision, bool IsDeleted)
{
    public override string ToString() => nameof(VacationEntry);
}

public enum VacationRequestState { Pending, Approved, Rejected, Withdrawn }

/// <summary>Current request projection, including protected comments after authorization.</summary>
public sealed record VacationRequestEntry(VacationRequestId Id, StaffId AuthorId,
    VacationRequestState State, TimeInterval Period, VacationId? TargetVacationId, bool IsDeletion,
    string Comment, string? DecisionComment, VacationId? ResultVacationId, long Revision)
{
    public string? Name { get; init; }
    public override string ToString() => nameof(VacationRequestEntry);
}

/// <summary>Append-only record of a mutation and its protected comments.</summary>
public sealed record VacationHistoryEntry(long Sequence, Guid CommandId, StaffId ActorId,
    string Action, DateTimeOffset At, TimeInterval? BeforePeriod, TimeInterval? AfterPeriod,
    string? Comment, string? DecisionComment)
{
    /// <summary>Current display name of the actor, available within the authorized history.</summary>
    public string? ActorName { get; init; }

    public override string ToString() => nameof(VacationHistoryEntry);
}

/// <summary>Persistence boundary for current vacation state, history, receipts and notifications.</summary>
public interface IVacationsStore
{
    Task<Result<IReadOnlyList<VacationEntry>, ErrorList>> ReadVacationsAsync(StaffId actorId, Guid? clientId,
        CancellationToken cancellationToken);
    Task<Result<IReadOnlyList<VacationRequestEntry>, ErrorList>> ReadRequestsAsync(StaffId actorId,
        CancellationToken cancellationToken);
    Task<Result<IReadOnlyList<VacationHistoryEntry>, ErrorList>> ReadVacationHistoryAsync(StaffId actorId, VacationId vacationId,
        CancellationToken cancellationToken);
    Task<Result<IReadOnlyList<VacationHistoryEntry>, ErrorList>> ReadRequestHistoryAsync(StaffId actorId, VacationRequestId requestId,
        CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> ExecuteAsync(VacationCommand command, CancellationToken cancellationToken);
}

/// <summary>Coordinates validated vacation commands and maps domain errors to the API operation contract.</summary>
public sealed class VacationsService(IVacationsStore store)
{
    public async Task<Result<IReadOnlyList<VacationEntry>, OperationError>> ReadVacationsAsync(Actor actor,
        Guid? clientId, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff) return new OperationError.Forbidden();
        var result = await store.ReadVacationsAsync(staff.Id, clientId, cancellationToken);
        return result.IsSuccess ? Result.Success<IReadOnlyList<VacationEntry>, OperationError>(result.Value)
            : MapReadError<IReadOnlyList<VacationEntry>>(result.Error);
    }

    public async Task<Result<IReadOnlyList<VacationRequestEntry>, OperationError>> ReadRequestsAsync(Actor actor,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff) return new OperationError.Forbidden();
        var result = await store.ReadRequestsAsync(staff.Id, cancellationToken);
        return result.IsSuccess ? Result.Success<IReadOnlyList<VacationRequestEntry>, OperationError>(result.Value)
            : MapReadError<IReadOnlyList<VacationRequestEntry>>(result.Error);
    }

    public async Task<Result<IReadOnlyList<VacationHistoryEntry>, OperationError>> ReadVacationHistoryAsync(
        Actor actor, VacationId vacationId, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff) return new OperationError.Forbidden();
        var result = await store.ReadVacationHistoryAsync(staff.Id, vacationId, cancellationToken);
        return result.IsSuccess ? Result.Success<IReadOnlyList<VacationHistoryEntry>, OperationError>(result.Value)
            : MapReadError<IReadOnlyList<VacationHistoryEntry>>(result.Error);
    }

    public async Task<Result<IReadOnlyList<VacationHistoryEntry>, OperationError>> ReadRequestHistoryAsync(
        Actor actor, VacationRequestId requestId, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff) return new OperationError.Forbidden();
        var result = await store.ReadRequestHistoryAsync(staff.Id, requestId, cancellationToken);
        return result.IsSuccess ? Result.Success<IReadOnlyList<VacationHistoryEntry>, OperationError>(result.Value)
            : MapReadError<IReadOnlyList<VacationHistoryEntry>>(result.Error);
    }

    public async Task<UnitResult<OperationError>> ExecuteAsync(VacationCommand command, Actor actor,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff || staff.Id != command.AuthorId)
            return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (command.CommandId == Guid.Empty || command.TargetId == Guid.Empty || command.ExpectedRevision < 0
            || !VacationCommandKinds.All.Contains(command.Kind))
            return UnitResult.Failure<OperationError>(new OperationError.Validation(
                ErrorList.Single(new ModelError.InvalidValue(), "command")));
        var result = await store.ExecuteAsync(command, cancellationToken);
        if (result.IsSuccess) return UnitResult.Success<OperationError>();
        if (result.Error.Issues.Any(issue => issue.Error is ModelError.Forbidden))
            return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (result.Error.Issues.Any(issue => issue.Error is ModelError.NotFound))
            return UnitResult.Failure<OperationError>(new OperationError.NotFound());
        if (result.Error.Issues.Any(issue => issue.Error is ModelError.InvalidState or ModelError.Duplicate
            or ModelError.DecisionRequired
            or VacationError.RequestAlreadyDecided or VacationError.VacationDeleted
            or VacationError.WrongVacation or VacationError.CurrentVacationRequired))
            return UnitResult.Failure<OperationError>(new OperationError.Conflict(result.Error));
        return UnitResult.Failure<OperationError>(new OperationError.Validation(result.Error));
    }

    private static Result<T, OperationError> MapReadError<T>(ErrorList errors)
    {
        if (errors.Issues.Any(issue => issue.Error is ModelError.Forbidden)) return new OperationError.Forbidden();
        if (errors.Issues.Any(issue => issue.Error is ModelError.NotFound)) return new OperationError.NotFound();
        if (errors.Issues.Any(issue => issue.Error is ModelError.InvalidValue)) return new OperationError.Validation(errors);
        return new OperationError.Conflict(errors);
    }
}
