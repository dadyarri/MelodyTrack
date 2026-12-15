using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using Xunit;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class WorkingScheduleDefinitionTests
{
    private static WorkingScheduleDefinition Valid() => new(
        Enumerable.Range(0, 7).Select(day => new WorkingScheduleDay(day, day == 6,
            day == 6 ? [] : [new WorkingScheduleWindow("20:00", "23:00"), new WorkingScheduleWindow("09:00", "11:00")])).ToArray(),
        [new WorkingScheduleException(new DateOnly(2026, 12, 7), true, [])],
        [new WorkingScheduleBreak(0, null, "22:00", "22:30"), new WorkingScheduleBreak(null, new DateOnly(2026, 12, 8), "12:00", "13:00")]);

    [Fact]
    public void ValidateDefinition_AcceptsSevenExplicitWeekdaysMultipleWindowsAndBothBreakKinds()
    {
        Assert.True(WorkingScheduleRules.ValidateDefinition(Valid()).IsSuccess);
    }

    [Theory]
    [InlineData("22:00", "02:00")]
    [InlineData("12:00", "12:00")]
    public void ValidateDefinition_RejectsReversedOrEmptyHoursExceptionsAndBreaks(string start, string end)
    {
        var schedule = Valid();
        Assert.True(WorkingScheduleRules.ValidateDefinition(schedule with
        {
            Days = schedule.Days.Select(day => day.Weekday == 0
                ? day with { Windows = [new WorkingScheduleWindow(start, end)] } : day).ToArray()
        }).IsFailure);
        Assert.True(WorkingScheduleRules.ValidateDefinition(schedule with
        {
            Exceptions = [new WorkingScheduleException(new DateOnly(2026, 12, 7), false,
                [new WorkingScheduleWindow(start, end)])]
        }).IsFailure);
        Assert.True(WorkingScheduleRules.ValidateDefinition(schedule with
        {
            Breaks = [new WorkingScheduleBreak(0, null, start, end)]
        }).IsFailure);
        Assert.True(WorkingScheduleRules.ValidateDefinition(schedule with
        {
            Breaks = [new WorkingScheduleBreak(null, new DateOnly(2026, 12, 7), start, end)]
        }).IsFailure);
    }

    [Fact]
    public void ValidateDefinition_RejectsMissingOrRepeatedWeekday()
    {
        var schedule = Valid();
        Assert.True(WorkingScheduleRules.ValidateDefinition(schedule with { Days = schedule.Days.Take(6).ToArray() }).IsFailure);
        Assert.True(WorkingScheduleRules.ValidateDefinition(schedule with
        {
            Days = schedule.Days.Select(day => day.Weekday == 6 ? day with { Weekday = 5 } : day).ToArray()
        }).IsFailure);
    }

    [Fact]
    public void ValidateDefinition_RequiresExplicitDayOffWhenNoWindowsAreSpecified()
    {
        var schedule = Valid();
        Assert.True(WorkingScheduleRules.ValidateDefinition(schedule with
        {
            Days = schedule.Days.Select(day => day.Weekday == 6 ? day with { DayOff = false } : day).ToArray()
        }).IsFailure);
    }

    [Fact]
    public void ValidateDefinition_RejectsWindowsOnDayOffAndInvalidOrEqualTimes()
    {
        var schedule = Valid();
        Assert.True(WorkingScheduleRules.ValidateDefinition(schedule with
        {
            Days = schedule.Days.Select(day => day.Weekday == 6
                ? day with { Windows = [new WorkingScheduleWindow("10:00", "11:00")] } : day).ToArray()
        }).IsFailure);
        Assert.True(WorkingScheduleRules.ValidateDefinition(schedule with
        {
            Days = schedule.Days.Select(day => day.Weekday == 0
                ? day with { Windows = [new WorkingScheduleWindow("9:00", "09:00")] } : day).ToArray()
        }).IsFailure);
    }

    [Fact]
    public void ValidateDefinition_RejectsNullElementsInsteadOfThrowing()
    {
        var schedule = Valid();
        Assert.True(WorkingScheduleRules.ValidateDefinition(schedule with
        {
            Days = [.. schedule.Days, null!]
        }).IsFailure);
        Assert.True(WorkingScheduleRules.ValidateDefinition(schedule with
        {
            Exceptions = [null!]
        }).IsFailure);
        Assert.True(WorkingScheduleRules.ValidateDefinition(schedule with
        {
            Breaks = [null!]
        }).IsFailure);
        Assert.True(WorkingScheduleRules.ValidateDefinition(schedule with
        {
            Days = schedule.Days.Select(day => day.Weekday == 0
                ? day with { Windows = [null!] } : day).ToArray()
        }).IsFailure);
    }
}
