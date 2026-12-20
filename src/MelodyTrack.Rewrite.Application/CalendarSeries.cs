using System.Text.Json.Serialization;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;

namespace MelodyTrack.Rewrite.Application;

public sealed record SkipCalendarSeriesConflict(Guid CommandId, Guid SeriesId, long SequenceNumber,
    CalendarPlacement Expected);
public sealed record CreateCalendarSeries(Guid CommandId, IReadOnlyList<Guid> ClientIds, Guid ServiceId,
    Guid StaffId, Guid? RoomId, DateOnly StartsOn, DateOnly? EndsOn, IReadOnlyList<short> WeeklyHours,
    IReadOnlyList<int> SkipNumbers,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    IReadOnlyList<CalendarSeriesCreationResolution>? Resolutions = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<short>? WeeklyStartMinutes = null)
{
    public short StartMinute(int day) => WeeklyStartMinutes?[day] ?? (short)(WeeklyHours[day] < 0 ? -1 : WeeklyHours[day] * 60);
}
public sealed record CalendarSeriesCreationResolution(int Number, DateTimeOffset? StartsAt, Guid? StaffId);
public sealed record CalendarSeriesOccurrence(int Number, DateTimeOffset StartsAt);
public sealed record CalendarSeriesConflict(CalendarSeriesOccurrence Occurrence, DomainIssue Issue,
    bool CanMove = false, bool CanReplaceStaff = false)
{
    public string ReasonCode => GetReasonCode(Issue.Error);

    public static string GetReasonCode(DomainError error) => error switch
    {
        AvailabilityError.ScheduleUnavailable => "scheduleUnavailable",
        AppointmentError.OutsideEditableMonth => "pastDate",
        BookingError.StaffUnavailable => "staffUnavailable",
        AvailabilityError.Conflict conflict => conflict.Resource,
        _ => "unavailable",
    };
}
public sealed record CalendarSeriesCreation(Guid? SeriesId, IReadOnlyList<CalendarSeriesConflict> Conflicts, int CreatedCount);
public sealed record CalendarSeriesResolution(Guid MeetingId, DateTimeOffset? StartsAt, Guid? StaffId, bool Skip = false);
public sealed record ChangeCalendarSeries(Guid MeetingId, Guid CommandId, DateOnly? EndFrom,
    int? StartHour, Guid? StaffId, CalendarSeriesResolution[]? Resolutions, string? PreviewToken,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool DeleteFollowing = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] DateOnly? TargetDate = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] DateOnly? ExtendThrough = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? StartMinuteOfDay = null)
{
    [JsonIgnore]
    public int? EffectiveStartMinute => StartMinuteOfDay ?? StartHour * 60;
}
public sealed record CalendarSeriesChangeRow(Guid MeetingId, DateTimeOffset StartsAt, DateTimeOffset? NewStartsAt,
    Guid StaffId, bool IndividualMove, string Effect, string? Conflict, bool CanSkip = false,
    bool CanMove = false, bool CanReplaceStaff = false, ScheduleConflictDetail? ScheduleDetail = null);
public sealed record CalendarSeriesChangePreview(string Token, bool Applied, IReadOnlyList<CalendarSeriesChangeRow> Meetings);

public interface ICalendarSeriesStore
{
    Task<Result<CalendarSeriesCreation, ErrorList>> CreateAsync(CreateCalendarSeries command, StaffId author,
        IReadOnlyList<CalendarSeriesOccurrence> occurrences, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> SkipConflictAsync(SkipCalendarSeriesConflict command, StaffId author,
        CancellationToken cancellationToken);
    Task<Result<CalendarSeriesChangePreview, ErrorList>> ChangeAsync(ChangeCalendarSeries command, StaffId author,
        CancellationToken cancellationToken);
}

public sealed class CalendarSeriesService(ICalendarSeriesStore store, TimeProvider? clock = null)
{
    public async Task<Result<CalendarSeriesChangePreview, OperationError>> ChangeAsync(ChangeCalendarSeries command,
        Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (actor is not Actor.Staff { Role: StaffRole.Administrator or StaffRole.Superuser } staff)
            return new OperationError.Forbidden();
        if (command.MeetingId == Guid.Empty || command.CommandId == Guid.Empty || command.StaffId == Guid.Empty
            || command.StartHour is < 0 or > 23 || command.StartMinuteOfDay is < 0 or >= 1440
            || (command.StartHour.HasValue && command.StartMinuteOfDay.HasValue)
            || (command.EndFrom.HasValue || command.DeleteFollowing
                ? command.EffectiveStartMinute.HasValue || command.TargetDate.HasValue || command.StaffId.HasValue || command.Resolutions is { Length: > 0 }
                : command.ExtendThrough.HasValue
                    ? command.EffectiveStartMinute.HasValue || command.StaffId.HasValue || command.TargetDate.HasValue
                    : !command.EffectiveStartMinute.HasValue && !command.StaffId.HasValue)
            || (command.DeleteFollowing && command.EndFrom.HasValue)
            || (command.ExtendThrough.HasValue && (command.DeleteFollowing || command.EndFrom.HasValue))
            || (command.TargetDate.HasValue && !command.EffectiveStartMinute.HasValue)
            || command.Resolutions?.Any(item => item is null || item.MeetingId == Guid.Empty || (item.Skip
                ? item.StartsAt.HasValue || item.StaffId.HasValue
                : item.StaffId is null || item.StaffId == Guid.Empty || item.StartsAt is not { } start
                    || start.Offset != TimeSpan.Zero || !SchoolTime.IsWholeMinute(start))) == true
            || command.Resolutions is { } items && items.Select(item => item.MeetingId).Distinct().Count() != items.Length)
            return new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "series"));

        var result = await store.ChangeAsync(command, staff.Id, cancellationToken);
        return result.IsSuccess ? result.Value : ToError(result.Error);
    }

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
            || (command.WeeklyStartMinutes is { } minutes
                ? command.WeeklyHours is { Count: > 0 } || !ValidWeek(minutes, 1439)
                : !ValidWeek(command.WeeklyHours, 23)) || command.StartsOn > command.EndsOn
            || command.SkipNumbers is null || command.SkipNumbers.Distinct().Count() != command.SkipNumbers.Count)
            return invalid;

        var today = SchoolTime.Date((clock ?? TimeProvider.System).GetUtcNow());
        var horizonStart = command.StartsOn > today ? command.StartsOn : today;
        if (command.EndsOn is null && horizonStart >= DateOnly.MaxValue.AddMonths(-12)) return invalid;
        var through = command.EndsOn ?? horizonStart.AddMonths(12);
        var occurrences = new List<CalendarSeriesOccurrence>();
        for (var day = command.StartsOn.DayNumber; day <= through.DayNumber; day++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var date = DateOnly.FromDayNumber(day);
            var minute = command.StartMinute(((int)date.DayOfWeek + 6) % 7);
            if (minute < 0) continue;
            var start = SchoolTime.AtMinute(date, minute);
            if (start.IsFailure || start.Value > DateTimeOffset.MaxValue.AddMinutes(-775)) return invalid;
            occurrences.Add(new CalendarSeriesOccurrence(occurrences.Count + 1, start.Value));
        }
        if (occurrences.Count == 0)
            return new OperationError.Validation(ErrorList.Single(new ModelError.InvalidValue(), "weeklyHours"));
        if (command.SkipNumbers.Any(number => number < 1 || number > occurrences.Count)
            || command.Resolutions?.Any(item => item is null || item.Number < 1 || item.Number > occurrences.Count
                || item.StaffId == Guid.Empty || (item.StaffId is null && item.StartsAt is null)
                || (item.StartsAt is { } start && (start.Offset != TimeSpan.Zero || !SchoolTime.IsWholeMinute(start)
                    || start > DateTimeOffset.MaxValue.AddMinutes(-775)))) == true
            || (command.Resolutions is { } fixes && fixes.Select(item => item.Number).Distinct().Count() != fixes.Count))
            return invalid;
        var canonical = command with
        {
            ClientIds = command.ClientIds.Order().ToArray(),
            SkipNumbers = command.SkipNumbers.Order().ToArray(),
            Resolutions = command.Resolutions is { Count: > 0 } resolutions ? resolutions.OrderBy(item => item.Number).ToArray() : null,
        };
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
            || command.Expected.StartsAt.Offset != TimeSpan.Zero || !SchoolTime.IsWholeMinute(command.Expected.StartsAt))
            return UnitResult.Failure<OperationError>(new OperationError.Validation(
                ErrorList.Single(new ModelError.InvalidValue(), "seriesConflict")));

        var result = await store.SkipConflictAsync(command, staff.Id, cancellationToken);
        if (result.IsSuccess) return UnitResult.Success<OperationError>();
        return UnitResult.Failure<OperationError>(ToError(result.Error));
    }

    private static bool ValidWeek(IReadOnlyList<short>? slots, int max) => slots is { Count: 7 }
        && slots.Any(slot => slot >= 0) && slots.All(slot => slot >= -1 && slot <= max);

    private static OperationError ToError(ErrorList errors) => errors.Issues.Any(issue => issue.Error is ModelError.Forbidden)
        ? new OperationError.Forbidden()
        : errors.Issues.Any(issue => issue.Error is ModelError.NotFound)
            ? new OperationError.NotFound()
            : errors.Issues.All(issue => issue.Error is ModelError.InvalidValue)
                ? new OperationError.Validation(errors)
                : new OperationError.Conflict(errors);
}
