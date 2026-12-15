using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using Xunit;
using static MelodyTrack.Rewrite.Domain.Tests.TestData;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class RoomTests
{
    [Fact]
    public void Create_BlankName_RejectsRoom() => AssertError(new CatalogueError.Required("name"), RoomRules.Create(TestData.RoomId, " ", null));
    [Fact]
    public void Archive_UsedRoom_PreservesIdentityAndComment()
    {
        var room = Ok(RoomRules.Create(TestData.RoomId, " Зал ", " пианино ")).Archive();
        Assert.Equal(TestData.RoomId, room.Id);
        Assert.Equal("Зал", room.Name);
        Assert.Equal("пианино", room.Comment);
        Assert.True(room.IsArchived);
        Assert.False((NoUsage with { HasHistoricalUse = true }).CanDelete());
    }
    [Fact]
    public void CanDelete_NeverUsedRoom_ReturnsTrue()
    {
        Assert.True(NoUsage.CanDelete());
        Assert.False((NoUsage with { HasActiveSeries = true }).CanDelete());
        Assert.False((NoUsage with { HasFutureAppointments = true }).CanDelete());
    }

    [Fact]
    public void RoomAndCatalogueRecords_DoNotExposeFreeFormCommentsInDiagnostics()
    {
        const string comment = "sensitive free form room comment";
        var room = Ok(RoomRules.Create(TestData.RoomId, "Studio", comment));
        var entry = new RoomEntry(room.Id.Value, room.Name, room.Comment, false, false);
        var expected = new RoomExpectedState(room.Name, room.Comment, false);

        Assert.DoesNotContain(comment, room.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(comment, entry.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(comment, expected.ToString(), StringComparison.Ordinal);
    }
}
