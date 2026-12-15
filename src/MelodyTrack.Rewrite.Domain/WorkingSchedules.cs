using System.Collections.Immutable;
using CSharpFunctionalExtensions;

namespace MelodyTrack.Rewrite.Domain;

public sealed record LocalTimeWindow
{
    private LocalTimeWindow(TimeOnly startsAt, TimeOnly endsAt) { StartsAt = startsAt; EndsAt = endsAt; }
    public TimeOnly StartsAt { get; }
    public TimeOnly EndsAt { get; }

    public static Result<LocalTimeWindow, ErrorList> Create(TimeOnly startsAt, TimeOnly endsAt) => startsAt >= endsAt
        ? ErrorList.Single(new TimeError.EmptyOrReversedInterval()) : new LocalTimeWindow(startsAt, endsAt);

    public Result<TimeInterval, ErrorList> OnDate(DateOnly date)
    {
        var startsAt = SchoolTime.At(date, StartsAt);
        var endsAt = SchoolTime.At(date, EndsAt);
        var validation = Validation.Collect(Validation.Check(startsAt), Validation.Check(endsAt));
        if (validation.IsFailure) return validation.Error;
        return TimeInterval.Create(startsAt.Value, endsAt.Value);
    }
}

public sealed record WeeklyWorkingSlot(Weekday Weekday, LocalTimeWindow Window);
public sealed record DatedBreak(DateOnly Date, LocalTimeWindow Window);
public sealed record WorkingScheduleWindow(string StartsAt, string EndsAt);
public sealed record WorkingScheduleDay(int Weekday, bool DayOff, IReadOnlyList<WorkingScheduleWindow> Windows);
public sealed record WorkingScheduleException(DateOnly Date, bool DayOff, IReadOnlyList<WorkingScheduleWindow> Windows);
public sealed record WorkingScheduleBreak(int? Weekday, DateOnly? Date, string StartsAt, string EndsAt);
public sealed record WorkingScheduleDefinition(IReadOnlyList<WorkingScheduleDay> Days,
    IReadOnlyList<WorkingScheduleException> Exceptions, IReadOnlyList<WorkingScheduleBreak> Breaks);
public enum WorkingScheduleStatus { Draft, Submitted, Approved, Rejected }
public sealed record WorkingPeriods(ImmutableArray<TimeInterval> Hours, ImmutableArray<TimeInterval> Breaks);

public sealed record WorkingSchedule
{
    internal WorkingSchedule(WorkingScheduleId id, StaffId staffId, DateOnly effectiveFrom, IEnumerable<WeeklyWorkingSlot> hours,
        IEnumerable<WeeklyWorkingSlot> breaks, IEnumerable<DatedBreak> datedBreaks)
    {
        Id = id; StaffId = staffId; EffectiveFrom = effectiveFrom;
        Hours = hours.ToImmutableArray(); Breaks = breaks.ToImmutableArray(); DatedBreaks = datedBreaks.ToImmutableArray();
    }

    public WorkingScheduleId Id { get; }

    public StaffId StaffId { get; }

    public DateOnly EffectiveFrom { get; internal init; }

    public ImmutableArray<WeeklyWorkingSlot> Hours { get; internal init; }

    public ImmutableArray<WeeklyWorkingSlot> Breaks { get; internal init; }

    public ImmutableArray<DatedBreak> DatedBreaks { get; internal init; }

    public WorkingScheduleStatus Status { get; internal init; } = WorkingScheduleStatus.Draft;

    public DateTimeOffset? ApprovedAt { get; internal init; }
}
