using System.Globalization;

namespace MelodyTrack.Rewrite.Domain.Rules;

/// <summary>Pure availability rules for a meeting against a staff working schedule.</summary>
public static class CalendarAvailabilityRules
{
    public static (IReadOnlyList<TimeInterval> WorkingHours, IReadOnlyList<TimeInterval> Breaks)
        ScheduleIntervals(WorkingScheduleDefinition? schedule,
        TimeInterval range, IReadOnlyList<TimeInterval> vacations)
    {
        if (WorkingScheduleRules.ValidateDefinition(schedule).IsFailure) return ([], []);
        var hours = new List<TimeInterval>();
        var breaks = new List<TimeInterval>();
        var lastDate = SchoolTime.Date(range.EndsAt.AddTicks(-1));
        for (var date = SchoolTime.Date(range.StartsAt); date <= lastDate; date = date.AddDays(1))
        {
            var weekday = ((int)date.DayOfWeek + 6) % 7;
            var day = schedule!.Days.First(item => item.Weekday == weekday);
            var exception = schedule.Exceptions.FirstOrDefault(item => item.Date == date);
            var windows = exception is { Windows.Count: > 0 } ? exception.Windows : day.Windows;
            var boundaries = new SortedSet<DateTimeOffset>();
            Add(SchoolTime.At(date, TimeOnly.MinValue).Value);
            Add(SchoolTime.At(date.AddDays(1), TimeOnly.MinValue).Value);
            foreach (var window in windows)
            {
                Add(SchoolTime.At(date, TimeOnly.ParseExact(window.StartsAt, "HH:mm", CultureInfo.InvariantCulture)).Value);
                Add(SchoolTime.At(date, TimeOnly.ParseExact(window.EndsAt, "HH:mm", CultureInfo.InvariantCulture)).Value);
            }
            foreach (var pause in schedule.Breaks.Where(item => item.Date == date || item.Weekday == weekday))
            {
                Add(SchoolTime.At(date, TimeOnly.ParseExact(pause.StartsAt, "HH:mm", CultureInfo.InvariantCulture)).Value);
                Add(SchoolTime.At(date, TimeOnly.ParseExact(pause.EndsAt, "HH:mm", CultureInfo.InvariantCulture)).Value);
            }
            foreach (var vacation in vacations)
            {
                Add(vacation.StartsAt);
                Add(vacation.EndsAt);
            }
            var points = boundaries.ToArray();
            for (var index = 1; index < points.Length; index++)
            {
                var start = points[index - 1];
                var end = points[index];
                if (vacations.Any(item => item.StartsAt < end && start < item.EndsAt)) continue;
                switch (CheckSchedule(schedule, start, end))
                {
                    case null:
                        Append(hours, start, end);
                        break;
                    case AvailabilityError.Conflict { Resource: "break" }:
                        Append(breaks, start, end);
                        break;
                }
            }

            void Add(DateTimeOffset value)
            {
                var dayStart = SchoolTime.At(date, TimeOnly.MinValue).Value;
                var dayEnd = SchoolTime.At(date.AddDays(1), TimeOnly.MinValue).Value;
                if (value < dayStart) value = dayStart;
                if (value > dayEnd) value = dayEnd;
                if (value < range.StartsAt) value = range.StartsAt;
                if (value > range.EndsAt) value = range.EndsAt;
                boundaries.Add(value);
            }
        }
        return (hours, breaks);
    }

    private static void Append(List<TimeInterval> intervals, DateTimeOffset start, DateTimeOffset end)
    {
        if (intervals.Count > 0 && intervals[^1].EndsAt == start)
            intervals[^1] = TimeInterval.Create(intervals[^1].StartsAt, end).Value;
        else intervals.Add(TimeInterval.Create(start, end).Value);
    }

    public static AvailabilityError? CheckSchedule(WorkingScheduleDefinition? schedule,
        DateTimeOffset startsAt, DateTimeOffset endsAt)
    {
        if (schedule?.Days is null || schedule.Exceptions is null || schedule.Breaks is null
            || endsAt <= startsAt || WorkingScheduleRules.ValidateDefinition(schedule).IsFailure)
            return new AvailabilityError.ScheduleUnavailable();

        var localStart = SchoolTime.ToLocal(startsAt);
        var localEnd = SchoolTime.ToLocal(endsAt);
        var date = DateOnly.FromDateTime(localStart.DateTime);
        if (DateOnly.FromDateTime(localEnd.DateTime) != date)
            return OutsideHours(new("nextDay", Minutes: Minutes(localEnd.DateTime - localStart.DateTime.Date.AddDays(1))));

        var exception = schedule.Exceptions.FirstOrDefault(item => item.Date == date);
        var weekday = ((int)date.DayOfWeek + 6) % 7;
        var day = schedule.Days.FirstOrDefault(item => item.Weekday == weekday);
        if (exception?.DayOff == true || exception is null && day?.DayOff != false)
            return OutsideHours(new("dayOff"));

        // An exception with no windows changes only dated breaks; the weekly hours still apply.
        var windows = exception is { Windows.Count: > 0 } ? exception.Windows : day?.Windows;
        var from = TimeOnly.FromDateTime(localStart.DateTime);
        var to = TimeOnly.FromDateTime(localEnd.DateTime);
        if (FindUncoveredTime(windows ?? [], from, to) is { } detail)
            return OutsideHours(detail);

        foreach (var pause in schedule.Breaks.Where(item => item.Date == date || item.Weekday == weekday))
            if (Parse(pause.StartsAt, out var start) && Parse(pause.EndsAt, out var end)
                && from < end && start < to)
                return new AvailabilityError.Conflict("break")
                {
                    ScheduleDetail = new("break", MinuteOfDay(start), MinuteOfDay(end),
                        Minutes((end < to ? end : to) - (start > from ? start : from))),
                };
        return null;
    }

    private static bool Parse(string value, out TimeOnly time) => TimeOnly.TryParseExact(value, "HH:mm",
        CultureInfo.InvariantCulture, DateTimeStyles.None, out time);

    private static AvailabilityError.Conflict OutsideHours(ScheduleConflictDetail detail) =>
        new("outsideWorkingHours") { ScheduleDetail = detail };

    private static int Minutes(TimeSpan span) => (int)Math.Ceiling(span.TotalMinutes);

    private static int MinuteOfDay(TimeOnly time) => time.Hour * 60 + time.Minute;

    private static ScheduleConflictDetail? FindUncoveredTime(
        IReadOnlyList<WorkingScheduleWindow> windows, TimeOnly from, TimeOnly to)
    {
        var ranges = windows.Select(window => Parse(window.StartsAt, out var start)
                && Parse(window.EndsAt, out var end) ? (Valid: true, Start: start, End: end)
                : (Valid: false, Start: default, End: default))
            .Where(range => range.Valid).OrderBy(range => range.Start).ToArray();
        var cursor = from;
        TimeOnly? previousEnd = null;
        foreach (var range in ranges)
        {
            if (range.End <= cursor)
            {
                if (previousEnd is null || range.End > previousEnd) previousEnd = range.End;
                continue;
            }
            if (range.Start > cursor)
                return previousEnd is { } closedAt
                    ? new("gap", MinuteOfDay(closedAt), MinuteOfDay(range.Start),
                        Minutes((to < range.Start ? to : range.Start) - cursor))
                    : new("beforeOpening", ToMinute: MinuteOfDay(range.Start), Minutes: Minutes(range.Start - from));
            cursor = range.End;
            if (cursor >= to) return null;
            previousEnd = cursor;
        }
        return previousEnd is { } lastEnd
            ? new("afterClosing", FromMinute: MinuteOfDay(lastEnd), Minutes: Minutes(to - lastEnd))
            : new("dayOff");
    }
}
