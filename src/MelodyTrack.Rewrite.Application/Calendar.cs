using MelodyTrack.Rewrite.Domain;
using CSharpFunctionalExtensions;

namespace MelodyTrack.Rewrite.Application;

public sealed record CalendarFilter(DateTimeOffset StartsAt, DateTimeOffset EndsAt,
    Guid? ClientId = null, Guid? StaffId = null, Guid? ServiceId = null, Guid? RoomId = null);
public sealed record CalendarParticipantEntry(Guid ClientId, string ClientName, AppointmentStatus Status);
public sealed record CalendarAppointmentEntry(Guid Id, DateTimeOffset StartsAt, DateTimeOffset EndsAt,
    Guid StaffId, string StaffName, Guid ServiceId, string ServiceName, Guid? RoomId, string? RoomName,
    IReadOnlyList<CalendarParticipantEntry> Participants)
{
    public bool IsConsultation { get; init; }
    public int[]? SeriesWeeklyHours { get; init; }
    public int[]? SeriesWeeklyStartMinutes { get; init; }
    public bool SeriesEnded { get; init; }
    public DateOnly? SeriesEndsOn { get; init; }
}
public sealed record CalendarVacationEntry(Guid Id, DateTimeOffset StartsAt, DateTimeOffset EndsAt);
public sealed record CalendarWorkingIntervalEntry(DateTimeOffset StartsAt, DateTimeOffset EndsAt);
public sealed record CalendarStaffAvailabilityEntry(Guid StaffId, bool HasSchedule,
    IReadOnlyList<CalendarWorkingIntervalEntry> WorkingHours, IReadOnlyList<CalendarWorkingIntervalEntry> Breaks,
    IReadOnlyList<CalendarVacationEntry> Vacations);
public sealed record CalendarReadEntry(IReadOnlyList<CalendarAppointmentEntry> Appointments,
    IReadOnlyList<CalendarVacationEntry> ClientVacations, CalendarStaffAvailabilityEntry? StaffAvailability = null)
{
    public int FirstHour { get; init; } = 10;
    public int LastHour { get; init; } = 21;
}
public sealed record CalendarOptionsEntry(IReadOnlyList<CalendarOption> Clients, IReadOnlyList<CalendarOption> Services,
    IReadOnlyList<CalendarOption> Staff, IReadOnlyList<CalendarOption> Rooms, IReadOnlyList<CalendarOption> RecentStaff,
    IReadOnlyList<CalendarOption> FilterClients, IReadOnlyList<CalendarOption> FilterServices,
    IReadOnlyList<CalendarOption> FilterStaff, IReadOnlyList<CalendarOption> FilterRooms);
public sealed record CalendarOption(Guid Id, string Name, int? DurationMinutes = null);
public sealed record CreateCalendarAppointment(Guid CommandId, IReadOnlyList<Guid> ClientIds, Guid ServiceId,
    Guid StaffId, Guid? RoomId, DateTimeOffset StartsAt);
public sealed record CalendarPlacement(DateTimeOffset StartsAt, Guid StaffId, Guid? RoomId);
public sealed record EditCalendarAppointment(Guid CommandId, Guid MeetingId, CalendarPlacement Expected,
    CalendarPlacement Placement);
public sealed record DeleteCalendarAppointment(Guid CommandId, Guid MeetingId, CalendarPlacement Expected);
public sealed record CreatedCalendarAppointment(Guid Id, DateTimeOffset StartsAt, DateTimeOffset EndsAt,
    int DurationMinutes, Guid StaffId, Guid ServiceId, Guid? RoomId,
    IReadOnlyList<(Guid ClientId, AppointmentStatus Status)> Participants);

public interface ICalendarStore
{
    Task<CalendarReadEntry> ReadAsync(CalendarFilter filter, StaffId actorId,
        bool allStaff, CancellationToken cancellationToken);
    Task<CalendarAppointmentEntry?> ReadOneAsync(Guid id, StaffId actorId, bool allStaff,
        CancellationToken cancellationToken);
    Task<CalendarOptionsEntry> ReadOptionsAsync(StaffId actorId, bool canPlan, bool allStaffPlan,
        bool allStaffRead, bool allowFilters, Guid? clientId, DateTimeOffset? historyStartsAt,
        DateTimeOffset? historyEndsAt,
        CancellationToken cancellationToken);
    Task<Result<CreatedCalendarAppointment, ErrorList>> CreateAsync(CreateCalendarAppointment command,
        StaffId authorId, CancellationToken cancellationToken);
}

public interface ICalendarEditor
{
    Task<UnitResult<ErrorList>> EditAsync(EditCalendarAppointment command, StaffId authorId,
        CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> DeleteAsync(DeleteCalendarAppointment command, StaffId authorId,
        CancellationToken cancellationToken);
}

public sealed class CalendarEditor(ICalendarEditor store)
{
    public async Task<UnitResult<OperationError>> EditAsync(EditCalendarAppointment command, Actor actor,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff) return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (command.CommandId == Guid.Empty || command.MeetingId == Guid.Empty
            || !Valid(command.Expected) || !Valid(command.Placement))
            return UnitResult.Failure<OperationError>(new OperationError.Validation(
                ErrorList.Single(new ModelError.InvalidValue(), "appointment")));
        return ToOperationResult(await store.EditAsync(command, staff.Id, cancellationToken));
    }

    public async Task<UnitResult<OperationError>> DeleteAsync(DeleteCalendarAppointment command, Actor actor,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff) return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (command.CommandId == Guid.Empty || command.MeetingId == Guid.Empty || !Valid(command.Expected))
            return UnitResult.Failure<OperationError>(new OperationError.Validation(
                ErrorList.Single(new ModelError.InvalidValue(), "appointment")));
        return ToOperationResult(await store.DeleteAsync(command, staff.Id, cancellationToken));
    }

    private static UnitResult<OperationError> ToOperationResult(UnitResult<ErrorList> result)
    {
        if (result.IsSuccess) return UnitResult.Success<OperationError>();
        return UnitResult.Failure<OperationError>(result.Error.Issues.Any(issue => issue.Error is ModelError.Forbidden)
            ? new OperationError.Forbidden() : result.Error.Issues.Any(issue => issue.Error is ModelError.NotFound)
                ? new OperationError.NotFound() : new OperationError.Conflict(result.Error));
    }

    private static bool Valid(CalendarPlacement? value) => value is not null
        && value.StaffId != Guid.Empty && value.RoomId != Guid.Empty
        && value.StartsAt.Offset == TimeSpan.Zero && SchoolTime.IsWholeMinute(value.StartsAt);
}

public sealed class CalendarService(ICalendarStore store, ICurrentStaffAccess currentStaffAccess)
{
    public async Task<Result<CalendarAppointmentEntry, OperationError>> ReadOneAsync(Guid id, Actor actor,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (id == Guid.Empty || actor is not Actor.Staff staff) return new OperationError.NotFound();
        var current = await currentStaffAccess.ResolveAsync(staff.Id, cancellationToken);
        if (current.IsFailure || current.Value.Permissions?.For(StaffPermission.ScheduleRead).Allowed != true)
            return new OperationError.Forbidden();
        var grant = current.Value.Permissions!.For(StaffPermission.ScheduleRead);
        var appointment = await store.ReadOneAsync(id, staff.Id,
            grant.DataScope == PermissionDataScope.Available, cancellationToken);
        if (appointment is null) return new OperationError.NotFound();
        var allowed = ClipReadRange(current.Value, appointment.StartsAt, appointment.EndsAt);
        return allowed is null ? new OperationError.NotFound() : appointment;
    }

    public async Task<Result<CalendarReadEntry, OperationError>> ReadAsync(
        Actor actor, CalendarFilter filter, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (filter.StartsAt.Offset != TimeSpan.Zero || filter.EndsAt.Offset != TimeSpan.Zero
            || filter.EndsAt <= filter.StartsAt)
            return new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "range"));
        if (actor is not Actor.Staff staff) return new OperationError.Forbidden();
        var current = await currentStaffAccess.ResolveAsync(staff.Id, cancellationToken);
        if (current.IsFailure || current.Value.Permissions?.For(StaffPermission.ScheduleRead).Allowed != true)
            return new OperationError.Forbidden();
        var permittedRange = ClipReadRange(current.Value, filter.StartsAt, filter.EndsAt);
        if (permittedRange is null) return new CalendarReadEntry([], []);
        var allStaff = current.Value.Permissions!.For(StaffPermission.ScheduleRead).DataScope
            == PermissionDataScope.Available;
        if (!allStaff && filter.StaffId is { } selected && selected != staff.Id.Value)
            return new OperationError.Forbidden();
        return await store.ReadAsync(filter with { StartsAt = permittedRange.StartsAt, EndsAt = permittedRange.EndsAt },
            staff.Id, allStaff, cancellationToken);
    }

    public async Task<Result<CalendarOptionsEntry, OperationError>> ReadOptionsAsync(Actor actor, Guid? clientId,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff) return new OperationError.Forbidden();
        var current = await currentStaffAccess.ResolveAsync(staff.Id, cancellationToken);
        if (current.IsFailure || current.Value.Permissions?.For(StaffPermission.ScheduleRead).Allowed != true) return new OperationError.Forbidden();
        var canPlan = current.Value.Permissions!.For(StaffPermission.SchedulePlan).Allowed;
        var readScope = current.Value.Permissions!.For(StaffPermission.ScheduleRead).DataScope;
        var planScope = canPlan
            ? current.Value.Permissions.For(StaffPermission.SchedulePlan).DataScope
            : PermissionDataScope.Own;
        var allowFilters = readScope == PermissionDataScope.Available;
        var historyRange = ReadScopeBounds(current.Value);
        return await store.ReadOptionsAsync(staff.Id, canPlan,
            canPlan && planScope == PermissionDataScope.Available,
            readScope == PermissionDataScope.Available, allowFilters, clientId,
            historyRange?.StartsAt, historyRange?.EndsAt, cancellationToken);
    }

    public async Task<Result<CreatedCalendarAppointment, OperationError>> CreateAsync(
        CreateCalendarAppointment command, Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff staff || staff.Id.Value == Guid.Empty) return new OperationError.Forbidden();
        if (command.CommandId == Guid.Empty || command.ClientIds is null || command.ClientIds.Count is < 1 or > 2
            || command.ClientIds.Any(id => id == Guid.Empty) || command.ClientIds.Distinct().Count() != command.ClientIds.Count
            || command.ServiceId == Guid.Empty || command.StaffId == Guid.Empty || command.RoomId == Guid.Empty
            || command.StartsAt.Offset != TimeSpan.Zero || !SchoolTime.IsWholeMinute(command.StartsAt))
            return new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "appointment"));

        var current = await currentStaffAccess.ResolveAsync(staff.Id, cancellationToken);
        if (current.IsFailure || current.Value.Permissions?.For(StaffPermission.SchedulePlan).Allowed != true) return new OperationError.Forbidden();
        var live = current.Value;
        var planScope = live.Permissions!.For(StaffPermission.SchedulePlan).DataScope;
        if (planScope == PermissionDataScope.Own && command.StaffId != staff.Id.Value)
            return new OperationError.Forbidden();
        var now = DateTimeOffset.UtcNow;
        if (!live.HasPermission(StaffPermission.SchedulePlan,
                subjectOwner: planScope == PermissionDataScope.Own
                    ? new StaffId(command.StaffId) : null,
                recordAt: command.StartsAt, now: now)) return new OperationError.Forbidden();
        if (command.StartsAt < now && live.Role == StaffRole.Administrator
            && SchoolTime.Date(command.StartsAt) != SchoolTime.Date(now))
            return new OperationError.Conflict(ErrorList.Single(new AppointmentError.OutsideEditableMonth()));

        var created = await store.CreateAsync(command, staff.Id, cancellationToken);
        if (created.IsFailure) return created.Error.Issues.Any(issue => issue.Error is ModelError.Forbidden)
            ? new OperationError.Forbidden() : created.Error.Issues.Any(issue => issue.Error is ModelError.NotFound)
                ? new OperationError.NotFound() : created.Error.Issues.Any(issue => issue.Error is ModelError.InvalidValue)
                    ? new OperationError.Validation(created.Error) : new OperationError.Conflict(created.Error);
        return created.Value;
    }

    private static TimeInterval? ClipReadRange(Actor.Staff actor, DateTimeOffset startsAt, DateTimeOffset endsAt)
    {
        // Ownership is enforced by the store; the requested period is clipped below.
        if (actor.Permissions?.For(StaffPermission.ScheduleRead).Allowed != true) return null;
        var grant = actor.Permissions!.For(StaffPermission.ScheduleRead);
        if (grant.TimeScope == PermissionTimeScope.Any) return TimeInterval.Create(startsAt, endsAt).Value;
        var today = SchoolTime.Date(DateTimeOffset.UtcNow);
        DateOnly fromDate;
        DateOnly toDate;
        switch (grant.TimeScope)
        {
            case PermissionTimeScope.Today:
                fromDate = today;
                toDate = today.AddDays(1);
                break;
            case PermissionTimeScope.CurrentMonth:
                fromDate = new DateOnly(today.Year, today.Month, 1);
                toDate = fromDate.AddMonths(1);
                break;
            default:
                return null;
        }
        var lower = SchoolTime.At(fromDate, TimeOnly.MinValue);
        var upper = SchoolTime.At(toDate, TimeOnly.MinValue);
        if (lower.IsFailure || upper.IsFailure) return null;
        var clippedStart = startsAt > lower.Value ? startsAt : lower.Value;
        var clippedEnd = endsAt < upper.Value ? endsAt : upper.Value;
        return clippedEnd <= clippedStart ? null : TimeInterval.Create(clippedStart, clippedEnd).Value;
    }

    private static TimeInterval? ReadScopeBounds(Actor.Staff actor)
    {
        var grant = actor.Permissions!.For(StaffPermission.ScheduleRead);
        if (grant.TimeScope == PermissionTimeScope.Any) return null;
        var today = SchoolTime.Date(DateTimeOffset.UtcNow);
        var from = grant.TimeScope switch
        {
            PermissionTimeScope.Today => today,
            PermissionTimeScope.CurrentMonth => new DateOnly(today.Year, today.Month, 1),
            _ => today
        };
        var to = grant.TimeScope switch
        {
            PermissionTimeScope.Today => from.AddDays(1),
            PermissionTimeScope.CurrentMonth => from.AddMonths(1),
            _ => from.AddDays(1)
        };
        var start = SchoolTime.At(from, TimeOnly.MinValue);
        var end = SchoolTime.At(to, TimeOnly.MinValue);
        return start.IsFailure || end.IsFailure ? null : TimeInterval.Create(start.Value, end.Value).Value;
    }
}
