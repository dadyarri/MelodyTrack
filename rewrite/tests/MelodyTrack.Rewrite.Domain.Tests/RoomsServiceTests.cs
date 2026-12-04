using System.Collections.Immutable;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Xunit;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class RoomsServiceTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly StaffId StaffId = new(Guid.Parse("019a4000-0000-7000-8000-000000000170"));

    [Fact]
    public async Task Read_DefaultNonSuperPolicy_DeniesWithoutCallingStore()
    {
        var store = new Store();
        var actor = new Actor.Staff(StaffId, StaffRole.Administrator,
            InitialPermissionPolicies.ForRole(StaffRole.Administrator));

        var result = await new RoomsService(store).ReadAsync(actor, Token);

        Assert.IsType<OperationError.Forbidden>(result.Error);
        Assert.Equal(0, store.ReadCount);
    }

    [Fact]
    public async Task Read_PersonalCataloguePermissionOverride_AllowsNonSuper()
    {
        var store = new Store();
        var role = InitialPermissionPolicies.ForRole(StaffRole.Administrator);
        var personal = ImmutableDictionary<StaffPermission, PermissionGrant>.Empty.Add(
            StaffPermission.CataloguesManage, new(true, PermissionDataScope.Available, PermissionTimeScope.Any));
        var actor = new Actor.Staff(StaffId, StaffRole.Administrator,
            StaffPermissions.Resolve(StaffRole.Administrator, role.Grants, personal));

        var result = await new RoomsService(store).ReadAsync(actor, Token);

        Assert.True(result.IsSuccess);
        Assert.Equal(1, store.ReadCount);
    }

    [Fact]
    public async Task Read_SuperuserHasBaselineCataloguePermission()
    {
        var store = new Store();
        var actor = new Actor.Staff(StaffId, StaffRole.Superuser,
            InitialPermissionPolicies.ForRole(StaffRole.Superuser));

        var result = await new RoomsService(store).ReadAsync(actor, Token);

        Assert.True(result.IsSuccess);
        Assert.Equal(1, store.ReadCount);
    }

    private sealed class Store : IRoomsStore
    {
        internal int ReadCount { get; private set; }
        public Task<IReadOnlyList<RoomEntry>> ReadAsync(CancellationToken cancellationToken)
        {
            ReadCount++;
            return Task.FromResult<IReadOnlyList<RoomEntry>>([]);
        }
        public Task<UnitResult<ErrorList>> CreateAsync(RoomCommand command, string? name, string? comment, CancellationToken cancellationToken) => NotImplemented();
        public Task<UnitResult<ErrorList>> UpdateAsync(RoomCommand command, RoomExpectedState expected, string? name, string? comment, CancellationToken cancellationToken) => NotImplemented();
        public Task<UnitResult<ErrorList>> DeleteAsync(RoomCommand command, RoomExpectedState expected, CancellationToken cancellationToken) => NotImplemented();
        public Task<UnitResult<ErrorList>> ArchiveAsync(RoomCommand command, RoomExpectedState expected, CancellationToken cancellationToken) => NotImplemented();
        public Task<UnitResult<ErrorList>> RestoreAsync(RoomCommand command, RoomExpectedState expected, string? name, string? comment, CancellationToken cancellationToken) => NotImplemented();
        private static Task<UnitResult<ErrorList>> NotImplemented() =>
            Task.FromResult(UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidState())));
    }
}
