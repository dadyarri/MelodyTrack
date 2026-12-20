using MelodyTrack.Rewrite.Application;

using Xunit;
using static MelodyTrack.Rewrite.Domain.Tests.TestData;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class SchedulingValueTests
{
    [Theory]
    [InlineData(0L)]
    [InlineData(-1L)]
    public void Create_NonPositiveSequence_RejectsValue(long value) => AssertError(new SchedulingError.InvalidSequenceNumber(value), SequenceNumber.Create(value));
    [Fact]
    public void Next_MaxSequence_RejectsOverflow() => AssertError(new SchedulingError.SequenceNumberExhausted(), Number(long.MaxValue).Next());
    [Theory]
    [InlineData(-1)]
    [InlineData(1440)]
    public void Create_StartMinuteOutsideDay_RejectsValue(int value) => AssertError(new SchedulingError.InvalidStartMinute(value), StartMinute.Create(value));
    [Theory]
    [InlineData(0)]
    [InlineData(-5)]
    [InlineData(7)]
    public void Create_UnsupportedDuration_RejectsValue(int value) => AssertError(new SchedulingError.InvalidLessonDuration(value), LessonDuration.Create(value));
    [Theory]
    [InlineData(5)]
    [InlineData(15)]
    [InlineData(75)]
    [InlineData(115)]
    [InlineData(120)]
    [InlineData(125)]
    [InlineData(2147483645)]
    public void Create_DurationInFiveMinuteSteps_PreservesMinutes(int value) => Assert.Equal(value, LessonDuration.Create(value).Value.Minutes);
    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    public void Create_NonPositiveAppointmentCount_RejectsValue(int value) => AssertError(new SchedulingError.InvalidAppointmentCount(value), AppointmentCount.Create(value));
    [Fact]
    public void Create_EmptyWeeklyRule_RejectsRule() => AssertError(new SchedulingError.EmptyWeeklyRule(), WeeklyRule.Create([]));
    [Fact]
    public void Create_DuplicateWeekday_RejectsEvenDifferentHours() => AssertError(new SchedulingError.DuplicateWeekday(Weekday.Monday),
        WeeklyRule.Create([new(Weekday.Monday, Ok(StartMinute.Create(18 * 60))), new(Weekday.Monday, Ok(StartMinute.Create(19 * 60)))]));
    [Fact]
    public void NextOnOrAfter_StartingBetweenSlots_SelectsNextWeekdayAndItsHour()
    {
        var next = Assert.IsType<WeeklyOccurrence>(Weekly.NextOnOrAfter(Date(6)));
        Assert.Equal(Date(8), next.Date);
        Assert.Equal(19 * 60, next.StartMinute.Value);
    }

    [Theory]
    [InlineData(30)]
    [InlineData(45)]
    [InlineData(60)]
    [InlineData(90)]
    [InlineData(125)]
    public void Create_SupportedDuration_PreservesMinutes(int minutes) => Assert.Equal(TimeSpan.FromMinutes(minutes), Duration(minutes).ToTimeSpan());
}
