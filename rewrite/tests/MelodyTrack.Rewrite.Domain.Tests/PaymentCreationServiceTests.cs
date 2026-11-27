using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Application.Operations;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using Xunit;
using static MelodyTrack.Rewrite.Domain.Tests.TestData;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class PaymentCreationServiceTests
{
    private static ClientId ClientId => TestData.ClientId;
    private static ServiceId ServiceId => TestData.ServiceId;
    private static StaffId StaffId => TestData.StaffId;
    private static RoomId RoomId => TestData.RoomId;
    private static readonly DateTimeOffset Now = new(2026, 11, 10, 1, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task Create_CompleteDebtFreeHistory_PreservesKopecksAndPriceTerms()
    {
        var store = new Store(Snapshot(price: 1234.56m));
        var service = new PaymentCreationService(store, new Clock(Now));

        var result = await service.CreateAsync(Guid(100), ClientId,
            new(ServiceId, 3, 1234.56m, new DateTimeOffset(2026, 11, 10, 4, 0, 0, TimeSpan.FromHours(3)), "Оплата"), Super,
            TestContext.Current.CancellationToken);

        var payment = Assert.IsType<Payment>(result.Value);
        Assert.Equal(new PaymentId(Guid(100)), payment.Id);
        Assert.Equal(3703.68m, payment.Amount.Amount);
        Assert.Equal(new PaymentConditions(ServiceId, 3, Ok(Money.Create(1234.56m)), null, null), payment.Conditions);
        Assert.Equal(new DateTimeOffset(2026, 11, 10, 1, 0, 0, TimeSpan.Zero), payment.PaidAt);
        Assert.Equal("Оплата", payment.Comment);
        Assert.Empty(payment.DebtCoverage);
    }

    [Fact]
    public async Task Create_ExistingDebtForSelectedService_Conflicts()
    {
        var service = MakeService();
        var debtAppointment = Ok(AppointmentRules.Create(new(Guid(102)), ClientId, ServiceId, StaffId, RoomId,
            PaymentUtc(5, 15), Duration(60)));
        var debt = Ok(AppointmentAccounting.SetResult(debtAppointment, AppointmentStatus.Completed,
            new(Guid(103)), service, [], [], Super, PaymentUtc(6, 0), "Поздняя отметка")).SettlementChanges;
        var existingReserve = Ok(PaymentRules.Create(new(Guid(116)), ClientId, service, 2,
            PaymentUtc(4, 0), null, null, [], []));
        var snapshot = Snapshot(payments: [existingReserve], settlements: debt);
        Assert.True(Ok(ClientBalance.CalculateForService(ClientId, ServiceId, snapshot.Payments, snapshot.Settlements)).Amount > 0);
        var store = new Store(snapshot);
        var serviceUnderTest = new PaymentCreationService(store, new Clock(Now));

        var result = await serviceUnderTest.CreateAsync(Guid(104), ClientId, Values(), Super,
            TestContext.Current.CancellationToken);

        AssertConflict(result, "finance.existing_debt");
    }

    [Fact]
    public async Task Create_UncoveredDebtForAnotherService_DoesNotBlockSelectedService()
    {
        var otherServiceId = new ServiceId(Guid(105));
        var otherService = Ok(ServiceRules.Create(otherServiceId, "Другая услуга", Duration(60), false,
            Ok(ServicePrice.Create(Now.AddDays(-10), 500m))));
        var appointment = Ok(AppointmentRules.Create(new(Guid(106)), ClientId, otherServiceId, StaffId, RoomId,
            PaymentUtc(5, 15), Duration(60)));
        var debt = Ok(AppointmentAccounting.SetResult(appointment, AppointmentStatus.Completed,
            new(Guid(107)), otherService, [], [], Super, PaymentUtc(6, 0), "Поздняя отметка")).SettlementChanges;
        var snapshot = Snapshot(settlements: debt);
        var store = new Store(snapshot);
        var service = new PaymentCreationService(store, new Clock(Now));

        var result = await service.CreateAsync(Guid(108), ClientId, Values(), Super,
            TestContext.Current.CancellationToken);

        Assert.True(result.IsSuccess);
        Assert.Equal(ServiceId, result.Value.Conditions!.ServiceId);
    }

    [Fact]
    public async Task Create_IncompleteHistory_ConflictsWithoutTreatingMissingRowsAsNoDebt()
    {
        var store = new Store(Snapshot(complete: false));
        var service = new PaymentCreationService(store, new Clock(Now));

        var result = await service.CreateAsync(Guid(109), ClientId, Values(), Super,
            TestContext.Current.CancellationToken);

        AssertConflict(result, "finance.history_incomplete");
    }

    [Fact]
    public async Task Create_ArchivedClient_RequiresRestoreBeforePayment()
    {
        var store = new Store(Snapshot(archived: true));
        var service = new PaymentCreationService(store, new Clock(Now));

        var result = await service.CreateAsync(Guid(110), ClientId, Values(), Super,
            TestContext.Current.CancellationToken);

        AssertConflict(result, "finance.client_archived");
    }

    [Fact]
    public async Task Create_ExpectedPriceDiffersFromPriceAtPaymentTime_Conflicts()
    {
        var store = new Store(Snapshot(price: 1250m));
        var service = new PaymentCreationService(store, new Clock(Now));

        var result = await service.CreateAsync(Guid(111), ClientId, Values(price: 1200m), Super,
            TestContext.Current.CancellationToken);

        AssertConflict(result, "finance.price_changed");
    }

    [Fact]
    public async Task Create_AdministratorUsesMoscowDateForBackdatingLimit()
    {
        var store = new Store(Snapshot());
        var service = new PaymentCreationService(store, new Clock(Now));
        var admin = new Actor.Staff(StaffId, StaffRole.Administrator);

        var priorMoscowDay = await service.CreateAsync(Guid(112), ClientId,
            Values(paidAt: new DateTimeOffset(2026, 11, 9, 20, 59, 0, TimeSpan.Zero)), admin,
            TestContext.Current.CancellationToken);
        var sameMoscowDay = await service.CreateAsync(Guid(113), ClientId,
            Values(paidAt: new DateTimeOffset(2026, 11, 9, 21, 0, 0, TimeSpan.Zero)), admin,
            TestContext.Current.CancellationToken);

        Assert.IsType<OperationError.Forbidden>(priorMoscowDay.Error);
        Assert.True(sameMoscowDay.IsSuccess);
    }

    [Fact]
    public async Task Create_ExplicitlyDeniedOrOwnOnlyPaymentPermission_DoesNotReachStore()
    {
        var permissions = InitialPermissionPolicies.ForRole(StaffRole.Administrator);
        var denied = new Actor.Staff(StaffId, StaffRole.Administrator,
            permissions with { Grants = permissions.Grants.SetItem(StaffPermission.PaymentRecord, PermissionGrant.Denied) });
        var ownOnlyPermissions = InitialPermissionPolicies.ForRole(StaffRole.Teacher);
        var ownOnly = new Actor.Staff(StaffId, StaffRole.Teacher,
            ownOnlyPermissions with { Grants = ownOnlyPermissions.Grants.SetItem(StaffPermission.PaymentRecord,
                new(true, PermissionDataScope.Own, PermissionTimeScope.Any)) });

        foreach (var actor in new[] { denied, ownOnly })
        {
            var store = new Store(Snapshot());
            var service = new PaymentCreationService(store, new Clock(Now));
            var result = await service.CreateAsync(System.Guid.CreateVersion7(), ClientId, Values(), actor,
                TestContext.Current.CancellationToken);

            Assert.IsType<OperationError.Forbidden>(result.Error);
            Assert.Equal(0, store.Calls);
        }
    }

    [Fact]
    public async Task Create_ConsultationDoesNotAcceptZeroPayment()
    {
        var consultation = Ok(ServiceRules.Create(ServiceId, "Консультация", Duration(60), true,
            Ok(ServicePrice.Create(Now.AddDays(-1), 0m))));
        var store = new Store(Snapshot(service: consultation));
        var service = new PaymentCreationService(store, new Clock(Now));

        var result = await service.CreateAsync(Guid(114), ClientId, Values(price: 0m), Super,
            TestContext.Current.CancellationToken);

        Assert.IsType<OperationError.Validation>(result.Error);
    }

    [Fact]
    public async Task Create_CancellationBeforePersistence_PropagatesAndDoesNotCallStore()
    {
        var store = new Store(Snapshot());
        var service = new PaymentCreationService(store, new Clock(Now));
        using var cancellation = new CancellationTokenSource();
        await cancellation.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            service.CreateAsync(Guid(115), ClientId, Values(), Super, cancellation.Token));

        Assert.Equal(0, store.Calls);
    }

    private static NewPaymentValues Values(decimal price = 1000m, DateTimeOffset? paidAt = null) =>
        new(ServiceId, 2, price, paidAt, "Оплата");

    private static DateTimeOffset PaymentUtc(int day, int hour) =>
        new(2026, 11, day, hour, 0, 0, TimeSpan.Zero);

    private static PaymentCreationSnapshot Snapshot(Service? service = null, bool archived = false,
        bool complete = true, IReadOnlyList<Payment>? payments = null,
        IReadOnlyList<AppointmentSettlement>? settlements = null, decimal price = 1000m) =>
        new(service ?? Ok(ServiceRules.Create(ServiceId, "Гитара", Duration(60), false,
                Ok(ServicePrice.Create(Now.AddDays(-10), price)))), archived, complete,
            payments ?? [], settlements ?? [], Now, Now);

    private static void AssertConflict(Result<Payment, OperationError> result, string code)
    {
        var conflict = Assert.IsType<OperationError.Conflict>(result.Error);
        Assert.Contains(conflict.Errors.Issues, issue => issue.Error.Code == code);
    }

    private static Actor Super => new Actor.Staff(StaffId, StaffRole.Superuser);

    private sealed class Store(PaymentCreationSnapshot snapshot) : IPaymentCreationStore
    {
        public int Calls { get; private set; }

        public Task<Result<Payment, ErrorList>> CreateAsync(PaymentCreationCommand command,
            Func<PaymentCreationSnapshot, Result<Payment, ErrorList>> decide, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Calls++;
            return Task.FromResult(decide(snapshot with
            {
                PaidAt = command.Values.PaidAt ?? snapshot.Now
            }));
        }
    }

    private sealed class Clock(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }
}
