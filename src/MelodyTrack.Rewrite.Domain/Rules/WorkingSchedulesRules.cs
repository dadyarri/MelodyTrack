using System.Collections.Immutable;
using CSharpFunctionalExtensions;

namespace MelodyTrack.Rewrite.Domain.Rules;

public static class WorkingScheduleRules
{
    public static UnitResult<ErrorList> ValidateDefinition(WorkingScheduleDefinition? schedule)
    {
        if (schedule is null) return UnitResult.Failure(ErrorList.Single(new ModelError.InvalidValue(), "schedule"));
        var errors = new ErrorListBuilder();
        if (schedule.Days is null || schedule.Days.Count != 7 || schedule.Days.Any(day => day is null)
            || schedule.Days.Where(day => day is not null).Select(day => day.Weekday).Distinct().Count() != 7
            || schedule.Days.Where(day => day is not null).Any(day => day.Weekday is < 0 or > 6))
            errors.Add(new ModelError.InvalidValue(), "days");
        foreach (var day in schedule.Days ?? [])
            if (day is not null) ValidateWindows(day.Windows, day.DayOff, "days");
            else errors.Add(new ModelError.InvalidValue(), "days");
        if (schedule.Exceptions is null || schedule.Breaks is null) errors.Add(new ModelError.InvalidValue(), "schedule");
        foreach (var exception in schedule.Exceptions ?? [])
            if (exception is not null) ValidateWindows(exception.Windows, exception.DayOff, "exceptions",
                allowEmptyNonDayOff: true);
            else errors.Add(new ModelError.InvalidValue(), "exceptions");
        if (schedule.Exceptions?.Where(item => item is not null).Select(item => item.Date).Distinct().Count() != schedule.Exceptions?.Count)
            errors.Add(new ModelError.InvalidValue(), "exceptions");
        foreach (var item in schedule.Breaks ?? [])
        {
            if (item is null || (item.Weekday is null) == (item.Date is null) || item.Weekday is < 0 or > 6
                || !ValidWindow(item.StartsAt, item.EndsAt)) errors.Add(new ModelError.InvalidValue(), "breaks");
        }
        return errors.ToResult();

        void ValidateWindows(IReadOnlyList<WorkingScheduleWindow>? windows, bool dayOff, string field,
            bool allowEmptyNonDayOff = false)
        {
            if (windows is null || dayOff && windows.Count > 0
                || !dayOff && windows.Count == 0 && !allowEmptyNonDayOff
                || windows.Any(window => window is null || !ValidWindow(window.StartsAt, window.EndsAt)))
                errors.Add(new ModelError.InvalidValue(), field);
        }
    }

    private static bool ValidWindow(string startsAt, string endsAt) => ParseTime(startsAt, out var start)
        && ParseTime(endsAt, out var end) && start < end;

    private static bool ParseTime(string? value, out TimeOnly time) => TimeOnly.TryParseExact(value, "HH:mm",
        System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out time);

    public static Result<WorkingSchedule, ErrorList> Create(WorkingScheduleId id, StaffId staffId, DateOnly effectiveFrom, IEnumerable<WeeklyWorkingSlot> hours, IEnumerable<WeeklyWorkingSlot> breaks, IEnumerable<DatedBreak> datedBreaks)
    {
        var validation = Validation.Collect(Validation.Identifier(id.Value), Validation.Identifier(staffId.Value, "staffId"));
        if (validation.IsFailure) return validation.Error;
        return new WorkingSchedule(id, staffId, effectiveFrom, hours, breaks, datedBreaks);
    }

    public static Result<WorkingSchedule, ErrorList> Submit(this WorkingSchedule model)
    {
        if (model.Status is not (WorkingScheduleStatus.Draft or WorkingScheduleStatus.Rejected)) return ErrorList.Single(new WorkingScheduleError.InvalidState());
        return model with { Status = WorkingScheduleStatus.Submitted };
    }

    public static Result<WorkingSchedule, ErrorList> Revise(this WorkingSchedule model, DateOnly effectiveFrom, IEnumerable<WeeklyWorkingSlot> hours, IEnumerable<WeeklyWorkingSlot> breaks, IEnumerable<DatedBreak> datedBreaks)
    {
        if (model.Status is not (WorkingScheduleStatus.Draft or WorkingScheduleStatus.Rejected)) return ErrorList.Single(new WorkingScheduleError.InvalidState());
        return model with
        {
            EffectiveFrom = effectiveFrom,
            Hours = hours.ToImmutableArray(),
            Breaks = breaks.ToImmutableArray(),
            DatedBreaks = datedBreaks.ToImmutableArray(),
            Status = WorkingScheduleStatus.Draft
        };
    }

    public static Result<WorkingSchedule, ErrorList> Approve(this WorkingSchedule model, DateTimeOffset now, bool hasConflictingAppointments, bool hasConflictingSeries)
    {

        if (model.Status != WorkingScheduleStatus.Submitted) return ErrorList.Single(new WorkingScheduleError.InvalidState());
        var validation = new ErrorListBuilder()
            .AddIf(hasConflictingAppointments, new WorkingScheduleError.ConflictingAppointments())
            .AddIf(hasConflictingSeries, new WorkingScheduleError.ConflictingSeries())
            .ToResult();
        if (validation.IsFailure) return validation.Error;
        return model with { Status = WorkingScheduleStatus.Approved, ApprovedAt = now.ToUniversalTime(), EffectiveFrom = SchoolTime.Date(now) };
    }

    public static Result<WorkingSchedule, ErrorList> Reject(this WorkingSchedule model)
    {

        if (model.Status != WorkingScheduleStatus.Submitted) return ErrorList.Single(new WorkingScheduleError.InvalidState());
        return model with { Status = WorkingScheduleStatus.Rejected };
    }

    public static Result<WorkingPeriods, ErrorList> PeriodsOn(this WorkingSchedule model, DateOnly date)
    {
        if (model.Status != WorkingScheduleStatus.Approved || date < model.EffectiveFrom) return new WorkingPeriods([], []);
        var hours = new List<TimeInterval>();
        var breaks = new List<TimeInterval>();
        var errors = new ErrorListBuilder();

        void Add(LocalTimeWindow window, List<TimeInterval> destination)
        {
            var period = window.OnDate(date);
            if (period.IsSuccess)
            {
                destination.Add(period.Value);
            }
            else errors.AddRange(period.Error.Issues.Select(issue => new DomainIssue(new WorkingScheduleError.InvalidTime((TimeError)issue.Error))));
        }

        foreach (var slot in model.Hours.Where(slot => slot.Weekday == Weekdays.OfDate(date))) Add(slot.Window, hours);
        foreach (var slot in model.Breaks.Where(slot => slot.Weekday == Weekdays.OfDate(date))) Add(slot.Window, breaks);
        foreach (var slot in model.DatedBreaks.Where(slot => slot.Date == date)) Add(slot.Window, breaks);
        var validation = errors.ToResult();
        if (validation.IsFailure) return validation.Error;
        return new WorkingPeriods(hours.ToImmutableArray(), breaks.ToImmutableArray());
    }
}
