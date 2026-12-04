using MelodyTrack.Rewrite.Domain.Rules;
using Xunit;
using static MelodyTrack.Rewrite.Domain.Tests.TestData;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class TeacherPublicProfileTests
{
    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public void IsListed_IndependentFlags_UsesLandingVisibility(bool participates, bool isListed)
    {
        var staff = MakeStaff().SetParticipation(participates).SetLandingVisibility(isListed);
        var profile = Ok(TeacherPublicProfileRules.Create(staff.Id, "Teacher", null, null, null, []));

        Assert.Equal(isListed, profile.IsListed(staff));
        Assert.Equal(participates, staff.ParticipatesInScheduling());
    }
}
