using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using Xunit;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class CalendarAvailabilityRulesTests
{
    private static readonly DateOnly Monday = new(2026, 12, 7);
    private static readonly WorkingScheduleDefinition Schedule = new(
        Enumerable.Range(0, 7).Select(day => new WorkingScheduleDay(day, day != 0,
            day == 0 ? [new WorkingScheduleWindow("09:00", "12:00")] : [])).ToArray(),
        [], []);

    private static DateTimeOffset Moscow(int hour) => new(2026, 12, 7, hour - 3, 0, 0, TimeSpan.Zero);

    [Fact]
    public void ScheduleIntervals_ReturnsWeeklyAndDatedBreaksAndExcludesVacation()
    {
        var schedule = Schedule with
        {
            Exceptions = [new WorkingScheduleException(Monday, false, [])],
            Breaks = [new WorkingScheduleBreak(0, null, "10:00", "10:30"),
                new WorkingScheduleBreak(null, Monday, "11:15", "11:45")]
        };
        var range = TimeInterval.Create(Moscow(9).AddMinutes(30), Moscow(13)).Value;
        var vacation = TimeInterval.Create(Moscow(11).AddMinutes(30), Moscow(13)).Value;

        var (hours, breaks) = CalendarAvailabilityRules.ScheduleIntervals(schedule, range, [vacation]);

        Assert.Equal(2, hours.Count);
        Assert.Equal(Moscow(9).AddMinutes(30), hours[0].StartsAt);
        Assert.Equal(Moscow(10), hours[0].EndsAt);
        Assert.Equal(Moscow(10).AddMinutes(30), hours[1].StartsAt);
        Assert.Equal(Moscow(11).AddMinutes(15), hours[1].EndsAt);
        Assert.Equal(new[]
        {
            TimeInterval.Create(Moscow(10), Moscow(10).AddMinutes(30)).Value,
            TimeInterval.Create(Moscow(11).AddMinutes(15), Moscow(11).AddMinutes(30)).Value,
        }, breaks);
    }

    [Fact]
    public void ScheduleIntervals_UsesDateExceptionInsteadOfWeeklyHours()
    {
        var schedule = Schedule with { Exceptions = [new WorkingScheduleException(Monday, false,
            [new("14:00", "16:00")])] };
        var range = TimeInterval.Create(Moscow(8), Moscow(18)).Value;

        var hours = Assert.Single(CalendarAvailabilityRules.ScheduleIntervals(schedule, range, []).WorkingHours);

        Assert.Equal(Moscow(14), hours.StartsAt);
        Assert.Equal(Moscow(16), hours.EndsAt);
        Assert.Empty(CalendarAvailabilityRules.ScheduleIntervals(schedule with
            { Exceptions = [new WorkingScheduleException(Monday, true, [])] }, range, []).WorkingHours);
        Assert.Empty(CalendarAvailabilityRules.ScheduleIntervals(null, range, []).WorkingHours);
    }

    [Fact]
    public void CheckSchedule_AllowsMeetingAtExactWorkingWindowBoundaries()
    {
        Assert.Null(CalendarAvailabilityRules.CheckSchedule(Schedule, Moscow(9), Moscow(10)));
        Assert.Null(CalendarAvailabilityRules.CheckSchedule(Schedule, Moscow(11), Moscow(12)));
    }

    [Fact]
    public void CheckSchedule_RejectsMeetingOutsideWorkingWindow()
    {
        var result = Assert.IsType<AvailabilityError.Conflict>(
            CalendarAvailabilityRules.CheckSchedule(Schedule, Moscow(8), Moscow(9)));
        Assert.Equal("outsideWorkingHours", result.Resource);
        Assert.Equal(new ScheduleConflictDetail("beforeOpening", ToMinute: 540, Minutes: 60), result.ScheduleDetail);
    }

    [Fact]
    public void CheckSchedule_ExplainsTimeAfterClosingAndDateSpecificDayOff()
    {
        var afterClosing = Assert.IsType<AvailabilityError.Conflict>(
            CalendarAvailabilityRules.CheckSchedule(Schedule, Moscow(11), Moscow(12).AddMinutes(25)));
        Assert.Equal(new ScheduleConflictDetail("afterClosing", FromMinute: 720, Minutes: 25), afterClosing.ScheduleDetail);

        var dayOff = Schedule with { Exceptions = [new WorkingScheduleException(Monday, true, [])] };
        var closed = Assert.IsType<AvailabilityError.Conflict>(
            CalendarAvailabilityRules.CheckSchedule(dayOff, Moscow(10), Moscow(11)));
        Assert.Equal(new ScheduleConflictDetail("dayOff"), closed.ScheduleDetail);
    }

    [Fact]
    public void CheckSchedule_ExplainsGapEvenWhenMeetingStartsAndEndsInWorkingWindows()
    {
        var schedule = Schedule with
        {
            Exceptions = [new WorkingScheduleException(Monday, false, [new("09:00", "10:15"), new("10:45", "12:00")])],
        };
        var conflict = Assert.IsType<AvailabilityError.Conflict>(
            CalendarAvailabilityRules.CheckSchedule(schedule, Moscow(10), Moscow(11)));
        Assert.Equal(new ScheduleConflictDetail("gap", 615, 645, 30), conflict.ScheduleDetail);
    }

    [Fact]
    public void CheckSchedule_BreakOnlyExceptionKeepsWeeklyWorkingWindows()
    {
        var withBreakOnlyException = Schedule with
        {
            Exceptions = [new WorkingScheduleException(Monday, false, [])],
            Breaks = [new WorkingScheduleBreak(null, Monday, "10:00", "11:00")]
        };

        Assert.Null(CalendarAvailabilityRules.CheckSchedule(withBreakOnlyException, Moscow(9), Moscow(10)));
        var breakResult = Assert.IsType<AvailabilityError.Conflict>(
            CalendarAvailabilityRules.CheckSchedule(withBreakOnlyException, Moscow(10), Moscow(11)));
        Assert.Equal("break", breakResult.Resource);
        Assert.Equal(new ScheduleConflictDetail("break", 600, 660, 60), breakResult.ScheduleDetail);
        Assert.Null(CalendarAvailabilityRules.CheckSchedule(withBreakOnlyException, Moscow(11), Moscow(12)));
    }

    [Fact]
    public void CheckSchedule_AdjacentWindowsCoverOneContinuousMeeting()
    {
        var schedule = Schedule with
        {
            Days = Schedule.Days.Select(day => day.Weekday == 0
                ? day with { Windows = [new("09:00", "10:00"), new("10:00", "11:00")] }
                : day).ToArray()
        };

        Assert.Null(CalendarAvailabilityRules.CheckSchedule(schedule, Moscow(9), Moscow(11)));
    }

    [Fact]
    public void CalendarMeeting_CreateAcceptsOneOrTwoIndependentParticipants()
    {
        var participants = new[]
        {
            new CalendarParticipant(new ClientId(Guid.NewGuid()), AppointmentStatus.Scheduled),
            new CalendarParticipant(new ClientId(Guid.NewGuid()), AppointmentStatus.Scheduled)
        };
        var meeting = CalendarMeetingRules.Create(Guid.NewGuid(), Moscow(9), LessonDuration.Create(60).Value,
            new StaffId(Guid.NewGuid()), new ServiceId(Guid.NewGuid()), null, participants);

        Assert.True(meeting.IsSuccess);
        Assert.Equal(Moscow(10), meeting.Value.EndsAt);
        Assert.Equal(2, meeting.Value.Participants.Count);
    }

    [Fact]
    public void CalendarMeeting_CreateRejectsDuplicateParticipants()
    {
        var clientId = new ClientId(Guid.NewGuid());
        var participants = new[]
        {
            new CalendarParticipant(clientId, AppointmentStatus.Scheduled),
            new CalendarParticipant(clientId, AppointmentStatus.Scheduled)
        };

        Assert.True(CalendarMeetingRules.Create(Guid.NewGuid(), Moscow(9), LessonDuration.Create(60).Value,
            new StaffId(Guid.NewGuid()), new ServiceId(Guid.NewGuid()), null, participants).IsFailure);
    }
}
