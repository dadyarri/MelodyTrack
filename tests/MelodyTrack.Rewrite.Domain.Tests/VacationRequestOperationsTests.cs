using MelodyTrack.Rewrite.Application.Operations;
using MelodyTrack.Rewrite.Domain.Rules;
using Xunit;
using static MelodyTrack.Rewrite.Domain.Tests.TestData;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class VacationRequestOperationsTests
{
    private static Actor Owner => new Actor.Staff(TestData.StaffId, StaffRole.Teacher);
    private static Actor Other => new Actor.Staff(new(Guid(301)), StaffRole.Teacher);
    private static Actor Super => new Actor.Staff(new(Guid(302)), StaffRole.Superuser);
    private static TimeInterval RequestedPeriod => Period(Utc(5, 15), Utc(6, 15));

    private static VacationRequest Request() => Ok(VacationRequestOperations.Create(new(Guid(300)),
        RequestedPeriod, "Семейные обстоятельства", Owner));

    [Fact]
    public void Edit_OwnerPendingRequest_ChangesExactDatesAndComment()
    {
        var request = Request();
        var period = Period(Utc(5, 15).AddMinutes(25), Utc(7, 16).AddMinutes(10));

        var edited = Ok(request.Edit(period, "  Новые даты  ", Owner));

        Assert.Equal(period, edited.Period);
        Assert.Equal("Новые даты", edited.Comment);
        Assert.Equal(request.Id, edited.Id);
        Assert.Equal(RequestedPeriod, request.Period);
    }

    [Fact]
    public void Edit_AnotherEmployeeRequest_RejectsChange()
    {
        var request = Request();

        AssertError(new ModelError.Forbidden(), request.Edit(RequestedPeriod, "Изменение", Other));
    }

    [Fact]
    public void Withdraw_OwnerPendingRequest_BlocksLaterApproval()
    {
        var withdrawn = Ok(Request().Withdraw(Owner));

        Assert.IsType<VacationRequestStatus.Withdrawn>(withdrawn.Status);
        AssertError(new VacationError.RequestAlreadyDecided(), withdrawn.Approve(new(Guid(303)), null, [], Super));
    }

    [Fact]
    public void Withdraw_AnotherEmployeeRequest_RejectsChange()
    {
        AssertError(new ModelError.Forbidden(), Request().Withdraw(Other));
    }

    [Fact]
    public void Reject_SuperuserDecision_PreventsResubmittingSameRequest()
    {
        var rejected = Ok(Request().Reject("  Выберите другой период  ", Super));

        Assert.IsType<VacationRequestStatus.Rejected>(rejected.Status);
        Assert.Equal("Выберите другой период", rejected.ResponseComment);
        AssertError(new VacationError.RequestAlreadyDecided(), rejected.Edit(RequestedPeriod, "Повтор", Owner));
        AssertError(new VacationError.RequestAlreadyDecided(), rejected.Withdraw(Owner));
        Assert.IsType<VacationRequestStatus.Pending>(Request().Status);
    }

    [Fact]
    public void Reject_OrdinaryEmployee_RejectsDecision()
    {
        AssertError(new ModelError.Forbidden(), Request().Reject(null, Owner));
    }

    [Fact]
    public void Approve_SuperuserChangesDates_UsesFinalPeriod()
    {
        var period = Period(Utc(7, 15).AddMinutes(20), Utc(8, 15));
        var appointment = MakeAppointment(304, Utc(5, 15));

        var approval = Ok(Request().Approve(new(Guid(303)), period, null, [appointment], Super));

        Assert.Equal(period, approval.Vacation.Period);
        Assert.Equal(AppointmentStatus.Scheduled, appointment.Status);
        Assert.Equal(new VacationRequestStatus.Approved(approval.Vacation.Id), approval.Request.Status);
    }

    [Fact]
    public void Approve_AdjustedDatesIntersectCompletedLesson_RejectsDecision()
    {
        var request = Request();
        var appointment = Ok(AppointmentRules.Complete(MakeAppointment(304, Utc(7, 15)), Utc(8, 15)));

        var result = request.Approve(new(Guid(303)), Period(Utc(7, 15), Utc(8, 15)), null, [appointment], Super);

        AssertError(new AbsenceError.ConflictingAppointments(), result);
        Assert.IsType<VacationRequestStatus.Pending>(request.Status);
        Assert.Equal(AppointmentStatus.Completed, appointment.Status);
    }

    [Fact]
    public void CreateChange_OwnCompletedVacation_CreatesLinkedRequest()
    {
        var vacation = MakeVacation(303, new VacationSubject.Staff(TestData.StaffId), Utc(5, 15), Utc(6, 15));
        var period = Period(Utc(5, 15), Utc(6, 14));

        var request = Ok(VacationRequestOperations.CreateChange(new(Guid(300)), vacation, period, "Досрочное завершение", Owner));
        var approval = Ok(request.ApproveChange(vacation, null, [], Super));

        Assert.Equal(vacation.Id, request.Target);
        Assert.Equal(vacation.Id, approval.Vacation.Id);
        Assert.Equal(period, approval.Vacation.Period);
        Assert.Equal(RequestedPeriod, vacation.Period);
    }

    [Fact]
    public void CreateChange_AnotherEmployeeVacation_RejectsRequest()
    {
        var vacation = MakeVacation(303, new VacationSubject.Staff(TestData.StaffId), Utc(5, 15), Utc(6, 15));

        AssertError(new ModelError.Forbidden(), VacationRequestOperations.CreateChange(new(Guid(300)),
            vacation, RequestedPeriod, "Изменение", Other));
    }

    [Fact]
    public void ApproveDeletion_OwnVacationRequest_PreservesIdentityAndPeriod()
    {
        var vacation = MakeVacation(303, new VacationSubject.Staff(TestData.StaffId), Utc(5, 15), Utc(6, 15));
        var request = Ok(VacationRequestOperations.CreateDeletion(new(Guid(300)), vacation, "Отмена отпуска", Owner));
        var approval = Ok(request.ApproveDeletion(vacation, null, Super));

        Assert.True(approval.Vacation.IsDeleted);
        Assert.False(vacation.IsDeleted);
        Assert.Equal(vacation.Id, approval.Vacation.Id);
        Assert.Equal(vacation.Period, approval.Vacation.Period);
        Assert.Equal(new VacationRequestStatus.Approved(vacation.Id), approval.Request.Status);
    }

    [Fact]
    public void CreateStaff_SuperuserOwnVacation_CreatesWithoutRequest()
    {
        var subject = ((Actor.Staff)Super).Id;

        var vacation = Ok(VacationOperations.CreateStaff(new(Guid(303)), subject, RequestedPeriod,
            "Отпуск", [], Super));

        Assert.Equal(new VacationSubject.Staff(subject), vacation.Subject);
        Assert.Null(vacation.RequestId);
    }

    [Fact]
    public void CreateStaff_OrdinaryEmployee_RequiresRequest()
    {
        AssertError(new ModelError.Forbidden(), VacationOperations.CreateStaff(new(Guid(303)), TestData.StaffId,
            RequestedPeriod, "Отпуск", [], Owner));
    }

    [Fact]
    public void CanRead_Request_RestrictsCommentsToOwnerAndSuperuser()
    {
        var request = Request();

        Assert.True(VacationRequestOperations.CanRead(request, Owner));
        Assert.True(VacationRequestOperations.CanRead(request, Super));
        Assert.False(VacationRequestOperations.CanRead(request, Other));
        Assert.False(VacationRequestOperations.CanRead(request, new Actor.Client(TestData.ClientId)));
    }
}
