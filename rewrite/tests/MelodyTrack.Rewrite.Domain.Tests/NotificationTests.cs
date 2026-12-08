using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Application.Operations;
using MelodyTrack.Rewrite.Domain.Rules;
using Xunit;
using static MelodyTrack.Rewrite.Domain.Tests.TestData;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class NotificationTests
{
    [Fact]
    public void CanDeliver_InactiveRememberedAccount_ReceivesNoPush()
    {
        var recipient = new Actor.Client(TestData.ClientId);
        var notification = Ok(NotificationRules.Create(new(Guid(100)), recipient, new NotificationEvent.CourseAssigned(new(Guid(101))), Utc(1, 0)));
        var preferences = new DevicePushPreference(new Actor.Client(new(Guid(102))), true);

        Assert.False(preferences.CanDeliver(notification, true));
    }

    [Fact]
    public void CanDeliver_InvalidSession_ReceivesNoPush()
    {
        var recipient = new Actor.Client(TestData.ClientId);
        var notification = Ok(NotificationRules.Create(new(Guid(100)), recipient, new NotificationEvent.CourseAssigned(new(Guid(101))), Utc(1, 0)));

        Assert.False(new DevicePushPreference(recipient, true).CanDeliver(notification, false));
    }

    [Fact]
    public void Create_VacationRequestChanged_RequiresStaffRecipientAndValidCommand()
    {
        var recipient = new Actor.Staff(TestData.StaffId, StaffRole.Teacher);
        var notification = Ok(NotificationRules.Create(new(Guid(100)), recipient,
            new NotificationEvent.VacationRequestChanged(new(Guid(101)), Guid(102)), Utc(1, 0)));

        Assert.Equal(new NotificationEvent.VacationRequestChanged(new(Guid(101)), Guid(102)), notification.Event);
        AssertError(new ModelError.WrongOwner(), NotificationRules.Create(new(Guid(100)),
            new Actor.Client(TestData.ClientId), notification.Event, Utc(1, 0)));
        AssertError(new IdentifierError.Empty(), NotificationRules.Create(new(Guid(100)), recipient,
            new NotificationEvent.VacationRequestChanged(new(Guid(101)), System.Guid.Empty), Utc(1, 0)));
    }

    [Fact]
    public void Create_VacationChanged_UsesStaffRecipient()
    {
        var recipient = new Actor.Staff(TestData.StaffId, StaffRole.Superuser);
        var notification = Ok(NotificationRules.Create(new(Guid(100)), recipient,
            new NotificationEvent.VacationChanged(new(Guid(101)), Guid(102)), Utc(1, 0)));

        Assert.Equal(new NotificationEvent.VacationChanged(new(Guid(101)), Guid(102)), notification.Event);
    }

    [Fact]
    public void Create_WorkingScheduleChanged_RequiresStaffRecipientAndValidIdentifiers()
    {
        var recipient = new Actor.Staff(TestData.StaffId, StaffRole.Administrator);
        var subject = new NotificationEvent.WorkingScheduleChanged(TestData.StaffId, Guid(102));

        var notification = Ok(NotificationRules.Create(new(Guid(100)), recipient, subject, Utc(1, 0)));

        Assert.Equal(subject, notification.Event);
        AssertError(new ModelError.WrongOwner(), NotificationRules.Create(new(Guid(100)),
            new Actor.Client(TestData.ClientId), subject, Utc(1, 0)));
        AssertError(new IdentifierError.Empty(), NotificationRules.Create(new(Guid(100)), recipient,
            new NotificationEvent.WorkingScheduleChanged(new(System.Guid.Empty), Guid(102)), Utc(1, 0)));
        AssertError(new IdentifierError.Empty(), NotificationRules.Create(new(Guid(100)), recipient,
            new NotificationEvent.WorkingScheduleChanged(TestData.StaffId, System.Guid.Empty), Utc(1, 0)));
    }
}
