using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;

namespace MelodyTrack.Rewrite.Application;

/// <summary>A private notification in the authenticated staff member's inbox.</summary>
public sealed record StaffNotificationEntry(Guid Id, string EventKind, Guid SubjectId, Guid? RelatedId,
    DateTimeOffset? PreviousStart, DateTimeOffset? CurrentStart, Guid[] TopicIds,
    DateTimeOffset CreatedAt, DateTimeOffset? ReadAt, int? MovedCount = null,
    int? TransferredCount = null, int? AssignedCount = null, int? CancelledCount = null)
{
    public override string ToString() => nameof(StaffNotificationEntry);
}

/// <summary>Persistence operations for the current staff member's notification inbox.</summary>
public interface IStaffNotificationsStore
{
    Task<IReadOnlyList<StaffNotificationEntry>> ReadAsync(StaffId staffId, CancellationToken cancellationToken);
    Task<bool> MarkReadAsync(StaffId staffId, Guid notificationId, CancellationToken cancellationToken);
}

/// <summary>Reads and updates only the authenticated staff member's notification inbox.</summary>
public sealed class StaffNotificationsService(IStaffNotificationsStore store)
{
    public async Task<Result<IReadOnlyList<StaffNotificationEntry>, OperationError>> ReadAsync(
        Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff || staff.Id.Value == Guid.Empty)
            return new OperationError.Forbidden();
        return Result.Success<IReadOnlyList<StaffNotificationEntry>, OperationError>(
            await store.ReadAsync(staff.Id, cancellationToken));
    }

    public async Task<UnitResult<OperationError>> MarkReadAsync(Actor actor, Guid notificationId,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff || staff.Id.Value == Guid.Empty)
            return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (notificationId == Guid.Empty)
            return UnitResult.Failure<OperationError>(new OperationError.Validation(
                ErrorList.Single(new IdentifierError.Empty(), "notificationId")));
        return await store.MarkReadAsync(staff.Id, notificationId, cancellationToken)
            ? UnitResult.Success<OperationError>()
            : UnitResult.Failure<OperationError>(new OperationError.NotFound());
    }
}
