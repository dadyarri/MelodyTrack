using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;

namespace MelodyTrack.Rewrite.Application;

public sealed record CalendarParticipantResult(Guid ClientId, string ExpectedStatus, string Status);
public sealed record SaveCalendarResults(Guid CommandId, Guid MeetingId,
    IReadOnlyList<CalendarParticipantResult> Participants, string? Comment = null);
public sealed record SavedCalendarResults(Guid Id);

public interface ICalendarResultsStore
{
    Task<Result<SavedCalendarResults, ErrorList>> SaveAsync(SaveCalendarResults command,
        StaffId authorId, CancellationToken cancellationToken);
}

/// <summary>Applies selected participant status transitions and financial effects atomically.</summary>
public sealed class CalendarResultsService(ICalendarResultsStore store, ICurrentStaffAccess access)
{
    public async Task<Result<SavedCalendarResults, OperationError>> SaveAsync(SaveCalendarResults command,
        Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff) return new OperationError.Forbidden();
        if (command.CommandId == Guid.Empty || command.MeetingId == Guid.Empty
            || command.Participants is null || command.Participants.Count is < 1 or > 2
            || command.Participants.Any(item => item is null || item.ClientId == Guid.Empty
                || !IsAllowedTransition(item.ExpectedStatus, item.Status))
            || command.Participants.Select(item => item.ClientId).Distinct().Count() != command.Participants.Count)
            return new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "participants"));
        var current = await access.ResolveAsync(staff.Id, cancellationToken);
        if (current.IsFailure || current.Value.Permissions?.For(StaffPermission.AppointmentResults).Allowed != true)
            return new OperationError.Forbidden();
        var result = await store.SaveAsync(command, staff.Id, cancellationToken);
        if (result.IsSuccess) return result.Value;
        return result.Error.Issues.Any(issue => issue.Error is ModelError.Forbidden)
            ? new OperationError.Forbidden()
            : result.Error.Issues.Any(issue => issue.Error is ModelError.NotFound)
                ? new OperationError.NotFound()
                : result.Error.Issues.Any(issue => issue.Error is ModelError.InvalidValue or CatalogueError.Required)
                    ? new OperationError.Validation(result.Error)
                    : new OperationError.Conflict(result.Error);
    }

    private static bool IsStatus(string status) => status is "scheduled" or "completed" or "burned" or "cancelled";

    private static bool IsAllowedTransition(string expected, string target) =>
        IsStatus(expected) && IsStatus(target) && expected != target;
}
