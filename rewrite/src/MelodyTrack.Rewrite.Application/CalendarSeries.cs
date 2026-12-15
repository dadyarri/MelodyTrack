using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;

namespace MelodyTrack.Rewrite.Application;

public sealed record SkipCalendarSeriesConflict(Guid CommandId, Guid SeriesId, long SequenceNumber,
    CalendarPlacement Expected);
public sealed record CreateCalendarSeries(Guid CommandId, IReadOnlyList<Guid> ClientIds, Guid ServiceId,
    Guid StaffId, Guid? RoomId, DateOnly StartsOn, DateOnly EndsOn, IReadOnlyList<short> WeeklyHours,
    IReadOnlyList<int> SkipNumbers);
public sealed record CalendarSeriesOccurrence(int Number, DateTimeOffset StartsAt);
public sealed record CalendarSeriesConflict(CalendarSeriesOccurrence Occurrence, DomainIssue Issue)
{
    public string ReasonCode => Issue.Error switch
    {
        AvailabilityError.ScheduleUnavailable => "scheduleUnavailable",
        AppointmentError.OutsideEditableMonth => "pastDate",
        AvailabilityError.Conflict conflict => conflict.Resource,
        _ => "unavailable",
    };
}
public sealed record CalendarSeriesCreation(Guid? SeriesId, IReadOnlyList<CalendarSeriesConflict> Conflicts, int CreatedCount);

public interface ICalendarSeriesStore
{
    Task<Result<CalendarSeriesCreation, ErrorList>> CreateAsync(CreateCalendarSeries command, StaffId author,
        IReadOnlyList<CalendarSeriesOccurrence> occurrences, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> SkipConflictAsync(SkipCalendarSeriesConflict command, StaffId author,
        CancellationToken cancellationToken);
}

public sealed class CalendarSeriesService(ICalendarSeriesStore store)
{
    public async Task<Result<CalendarSeriesCreation, OperationError>> CreateAsync(CreateCalendarSeries command, Actor actor,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff { Role: StaffRole.Administrator or StaffRole.Superuser } staff)
            return new OperationError.Forbidden();
        var invalid = new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "series"));
        if (command.CommandId == Guid.Empty || command.StaffId == Guid.Empty || command.ServiceId == Guid.Empty
            || command.RoomId == Guid.Empty || command.ClientIds is null || command.ClientIds.Count is < 1 or > 2
            || command.ClientIds.Any(id => id == Guid.Empty) || command.ClientIds.Distinct().Count() != command.ClientIds.Count
            || command.WeeklyHours is null || command.WeeklyHours.Count != 7 || command.WeeklyHours.All(hour => hour == -1)
            || command.WeeklyHours.Any(hour => hour is < -1 or > 23) || command.StartsOn > command.EndsOn
            || command.SkipNumbers is null || command.SkipNumbers.Distinct().Count() != command.SkipNumbers.Count)
            return invalid;

        var occurrences = new List<CalendarSeriesOccurrence>();
        for (var day = command.StartsOn.DayNumber; day <= command.EndsOn.DayNumber; day++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var date = DateOnly.FromDayNumber(day);
            var hour = command.WeeklyHours[((int)date.DayOfWeek + 6) % 7];
            if (hour < 0) continue;
            var start = SchoolTime.At(date, new TimeOnly(hour, 0));
            if (start.IsFailure || start.Value > DateTimeOffset.MaxValue.AddMinutes(-775)) return invalid;
            occurrences.Add(new CalendarSeriesOccurrence(occurrences.Count + 1, start.Value));
        }
        if (occurrences.Count == 0)
            return new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "weeklyHours"));
        if (command.SkipNumbers.Any(number => number < 1 || number > occurrences.Count))
            return invalid;
        var canonical = command with { ClientIds = command.ClientIds.Order().ToArray(), SkipNumbers = command.SkipNumbers.Order().ToArray() };
        var result = await store.CreateAsync(canonical, staff.Id, occurrences, cancellationToken);
        return result.IsSuccess ? result.Value : ToError(result.Error);
    }

    public async Task<UnitResult<OperationError>> SkipConflictAsync(SkipCalendarSeriesConflict command, Actor actor,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff { Role: StaffRole.Administrator or StaffRole.Superuser } staff)
            return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (command.CommandId == Guid.Empty || command.SeriesId == Guid.Empty || command.SequenceNumber <= 0
            || command.Expected is null || command.Expected.StaffId == Guid.Empty || command.Expected.RoomId == Guid.Empty
            || command.Expected.StartsAt.Offset != TimeSpan.Zero || !SchoolTime.IsWholeHour(command.Expected.StartsAt))
            return UnitResult.Failure<OperationError>(new OperationError.Validation(
                ErrorList.Single(new ModelError.InvalidValue(), "seriesConflict")));

        var result = await store.SkipConflictAsync(command, staff.Id, cancellationToken);
        if (result.IsSuccess) return UnitResult.Success<OperationError>();
        return UnitResult.Failure<OperationError>(ToError(result.Error));
    }

    private static OperationError ToError(ErrorList errors) => errors.Issues.Any(issue => issue.Error is ModelError.Forbidden)
        ? new OperationError.Forbidden()
        : errors.Issues.Any(issue => issue.Error is ModelError.NotFound)
            ? new OperationError.NotFound()
            : errors.Issues.All(issue => issue.Error is ModelError.InvalidValue)
                ? new OperationError.Validation(errors)
                : new OperationError.Conflict(errors);
}
