using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Xunit;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class CalendarServiceTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly Actor.Staff Teacher = new(new(Guid.NewGuid()), StaffRole.Teacher,
        InitialPermissionPolicies.ForRole(StaffRole.Teacher));

    [Fact]
    public async Task Read_TeacherDefaultGrant_ReadsOwnCalendarAndOptions()
    {
        var store = new Store();
        var service = new CalendarService(store, new Access(Teacher));

        var calendar = await service.ReadAsync(Teacher, new(store.Appointment.StartsAt, store.Appointment.EndsAt), Token);
        var appointment = await service.ReadOneAsync(store.Appointment.Id, Teacher, Token);
        var options = await service.ReadOptionsAsync(Teacher, null, Token);

        Assert.True(calendar.IsSuccess);
        Assert.True(appointment.IsSuccess);
        Assert.True(options.IsSuccess);
        Assert.Equal(Teacher.Id, store.ReaderId);
        Assert.False(store.AllStaffRead);
        Assert.False(store.CanPlan);
        Assert.False(store.AllowFilters);
    }

    [Fact]
    public async Task Read_TeacherSelectsAnotherStaff_DeniesBeforeReadingStore()
    {
        var store = new Store();
        var service = new CalendarService(store, new Access(Teacher));

        var result = await service.ReadAsync(Teacher,
            new(store.Appointment.StartsAt, store.Appointment.EndsAt, StaffId: Guid.NewGuid()), Token);

        Assert.IsType<OperationError.Forbidden>(result.Error);
        Assert.Null(store.ReaderId);
    }

    [Fact]
    public async Task Read_PermissionRevokedSinceLogin_DeniesAllReads()
    {
        var store = new Store();
        var revoked = Teacher with { Permissions = new(Teacher.Permissions!.Grants.SetItem(
            StaffPermission.ScheduleRead, PermissionGrant.Denied)) };
        var service = new CalendarService(store, new Access(revoked));

        var calendar = await service.ReadAsync(Teacher, new(store.Appointment.StartsAt, store.Appointment.EndsAt), Token);
        var appointment = await service.ReadOneAsync(store.Appointment.Id, Teacher, Token);
        var options = await service.ReadOptionsAsync(Teacher, null, Token);

        Assert.IsType<OperationError.Forbidden>(calendar.Error);
        Assert.IsType<OperationError.Forbidden>(appointment.Error);
        Assert.IsType<OperationError.Forbidden>(options.Error);
        Assert.Null(store.ReaderId);
    }

    [Theory]
    [InlineData(PermissionTimeScope.Today)]
    [InlineData(PermissionTimeScope.CurrentMonth)]
    public async Task Read_OwnTimeLimitedGrant_ClipsRequestedPeriod(PermissionTimeScope timeScope)
    {
        var store = new Store();
        var actor = Teacher with { Permissions = new(Teacher.Permissions!.Grants.SetItem(
            StaffPermission.ScheduleRead, new(true, PermissionDataScope.Own, timeScope))) };
        var service = new CalendarService(store, new Access(actor));
        var now = DateTimeOffset.UtcNow;

        var result = await service.ReadAsync(actor, new(now.AddYears(-1), now.AddYears(1)), Token);

        Assert.True(result.IsSuccess);
        Assert.NotNull(store.Filter);
        Assert.True(store.Filter.StartsAt > now.AddYears(-1));
        Assert.True(store.Filter.EndsAt < now.AddYears(1));
        Assert.InRange((store.Filter.EndsAt - store.Filter.StartsAt).TotalDays, 1, 31);
        Assert.False(store.AllStaffRead);
    }

    private sealed class Access(Actor.Staff actor) : ICurrentStaffAccess
    {
        public Task<Result<Actor.Staff, ErrorList>> ResolveAsync(StaffId staffId, CancellationToken cancellationToken)
            => Task.FromResult(Result.Success<Actor.Staff, ErrorList>(actor));
    }

    private sealed class Store : ICalendarStore
    {
        public CalendarAppointmentEntry Appointment { get; } = new(Guid.NewGuid(),
            DateTimeOffset.UtcNow.AddDays(1), DateTimeOffset.UtcNow.AddDays(1).AddHours(1),
            Teacher.Id.Value, "Teacher", Guid.NewGuid(), "Service", null, null, []);
        public StaffId? ReaderId { get; private set; }
        public CalendarFilter? Filter { get; private set; }
        public bool AllStaffRead { get; private set; }
        public bool CanPlan { get; private set; }
        public bool AllowFilters { get; private set; }

        public Task<CalendarReadEntry> ReadAsync(CalendarFilter filter, StaffId actorId, bool allStaff,
            CancellationToken cancellationToken)
        {
            ReaderId = actorId;
            Filter = filter;
            AllStaffRead = allStaff;
            return Task.FromResult(new CalendarReadEntry([Appointment], []));
        }

        public Task<CalendarAppointmentEntry?> ReadOneAsync(Guid id, StaffId actorId, bool allStaff,
            CancellationToken cancellationToken)
        {
            ReaderId = actorId;
            AllStaffRead = allStaff;
            return Task.FromResult<CalendarAppointmentEntry?>(Appointment);
        }

        public Task<CalendarOptionsEntry> ReadOptionsAsync(StaffId actorId, bool canPlan, bool allStaffPlan,
            bool allStaffRead, bool allowFilters, Guid? clientId, DateTimeOffset? historyStartsAt,
            DateTimeOffset? historyEndsAt, CancellationToken cancellationToken)
        {
            ReaderId = actorId;
            CanPlan = canPlan;
            AllStaffRead = allStaffRead;
            AllowFilters = allowFilters;
            return Task.FromResult(new CalendarOptionsEntry([], [], [], [], [], [], [], [], []));
        }

        public Task<Result<CreatedCalendarAppointment, ErrorList>> CreateAsync(CreateCalendarAppointment command,
            StaffId authorId, CancellationToken cancellationToken) => throw new NotSupportedException();
    }
}
