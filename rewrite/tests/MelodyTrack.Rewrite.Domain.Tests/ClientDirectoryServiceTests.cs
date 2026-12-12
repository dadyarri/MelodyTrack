using System.Collections.Immutable;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Xunit;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class ClientDirectoryServiceTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static Actor.Staff Actor(PermissionGrant grant) => new(new(Guid.NewGuid()), StaffRole.Administrator,
        new(ImmutableDictionary<StaffPermission, PermissionGrant>.Empty.Add(StaffPermission.ClientsRead, grant)));

    [Theory]
    [InlineData(false, PermissionDataScope.Available, PermissionTimeScope.Any)]
    [InlineData(true, PermissionDataScope.Own, PermissionTimeScope.Today)]
    [InlineData(true, PermissionDataScope.Available, PermissionTimeScope.Today)]
    public async Task Read_UnsupportedGrant_DeniesBeforeReadingStore(bool allowed, PermissionDataScope scope, PermissionTimeScope time)
    {
        var store = new Store();
        var service = new ClientDirectoryService(store);
        var actor = Actor(new(allowed, scope, time));

        var page = await service.ReadAsync(new(), actor, Token);
        var options = await service.ReadOptionsAsync(actor, Token);

        Assert.IsType<OperationError.Forbidden>(page.Error);
        Assert.IsType<OperationError.Forbidden>(options.Error);
        Assert.Equal(0, store.Reads);
    }

    [Fact]
    public async Task Read_AllowedGrant_TrimsSearchAndPreservesFilters()
    {
        var store = new Store();
        var service = new ClientDirectoryService(store);
        var query = new ClientDirectoryQuery(Q: "  Synthetic  ", Archive: "all", Page: 2, PageSize: 50, Sort: "createdAt:desc,name:asc");

        var actor = Actor(new(true, PermissionDataScope.Available, PermissionTimeScope.Any));
        var result = await service.ReadAsync(query, actor, Token);

        Assert.True(result.IsSuccess);
        Assert.Equal(query with { Q = "Synthetic" }, store.LastQuery);
        Assert.Equal(1, store.Reads);
        Assert.Equal(actor.Id, store.ReaderId);
    }

    [Fact]
    public async Task Read_OwnClientsGrant_PassesOwnerScopeToStore()
    {
        var store = new Store();
        var actor = new Actor.Staff(new(Guid.NewGuid()), StaffRole.Teacher,
            new(ImmutableDictionary<StaffPermission, PermissionGrant>.Empty.Add(StaffPermission.ClientsRead,
                new(true, PermissionDataScope.Own, PermissionTimeScope.Any))));

        var result = await new ClientDirectoryService(store).ReadAsync(new(), actor, Token);

        Assert.True(result.IsSuccess);
        Assert.Equal(actor.Id, store.ReaderId);
        Assert.True(store.OwnClientsOnly);
    }

    [Fact]
    public async Task Read_ScheduleGrant_PassesItsOwnScopeAndMoscowTimeBounds()
    {
        var now = DateTimeOffset.UtcNow;
        var today = SchoolTime.Date(now);
        var starts = SchoolTime.At(today, TimeOnly.MinValue).Value;
        var ends = SchoolTime.At(today.AddDays(1), TimeOnly.MinValue).Value;
        var actor = new Actor.Staff(new(Guid.NewGuid()), StaffRole.Teacher,
            new(ImmutableDictionary<StaffPermission, PermissionGrant>.Empty
                .Add(StaffPermission.ClientsRead, new(true, PermissionDataScope.Own, PermissionTimeScope.Any))
                .Add(StaffPermission.ScheduleRead, new(true, PermissionDataScope.Own, PermissionTimeScope.Today))));
        var store = new Store();

        var result = await new ClientDirectoryService(store).ReadAsync(new(), actor, Token);

        Assert.True(result.IsSuccess);
        Assert.Equal(new ClientDirectoryScheduleScope(PermissionDataScope.Own, PermissionTimeScope.Today, starts, ends),
            store.LastQuery!.ScheduleScope);
    }

    [Fact]
    public async Task Read_WithoutScheduleGrant_LeavesAppointmentColumnsUnavailable()
    {
        var store = new Store();
        var actor = Actor(new(true, PermissionDataScope.Available, PermissionTimeScope.Any));

        var result = await new ClientDirectoryService(store).ReadAsync(new(), actor, Token);

        Assert.True(result.IsSuccess);
        Assert.Null(store.LastQuery!.ScheduleScope);
    }

    [Theory]
    [InlineData(false, PermissionDataScope.Available, PermissionTimeScope.Any, false)]
    [InlineData(true, PermissionDataScope.Own, PermissionTimeScope.Any, false)]
    [InlineData(true, PermissionDataScope.Available, PermissionTimeScope.Today, false)]
    [InlineData(true, PermissionDataScope.Available, PermissionTimeScope.Any, true)]
    public async Task Read_FinanceGrant_ControlsBalanceWithoutHidingClients(bool allowed, PermissionDataScope scope,
        PermissionTimeScope time, bool visible)
    {
        var balance = new ClientFinancialBalance(12.50m, []);
        var store = new Store
        {
            Items = [new(Guid.NewGuid(), "First", "Last", null, null, null, null, false, DateTimeOffset.UtcNow, [])
                { Balance = balance }]
        };
        var actor = new Actor.Staff(new(Guid.NewGuid()), StaffRole.Administrator,
            new(ImmutableDictionary<StaffPermission, PermissionGrant>.Empty
                .Add(StaffPermission.ClientsRead, new(true, PermissionDataScope.Available, PermissionTimeScope.Any))
                .Add(StaffPermission.FinanceRead, new(allowed, scope, time))));

        var result = await new ClientDirectoryService(store).ReadAsync(new(), actor, Token);

        Assert.True(result.IsSuccess);
        Assert.Equal(visible ? balance : null, Assert.Single(result.Value.Items).Balance);
    }

    [Fact]
    public async Task Read_InvalidConflictingFilters_DoesNotReadStoreOrExposeQuery()
    {
        var store = new Store();
        var query = new ClientDirectoryQuery(Q: "private synthetic value", SourceId: Guid.NewGuid(), WithoutSource: true,
            Sort: "name:asc,name:desc", Page: 0);

        var result = await new ClientDirectoryService(store).ReadAsync(query,
            Actor(new(true, PermissionDataScope.Available, PermissionTimeScope.Any)), Token);

        var error = Assert.IsType<OperationError.Validation>(result.Error);
        Assert.Equal(["sourceId", "sort", "page"], error.Errors.Issues.Select(issue => issue.Field));
        Assert.Equal(0, store.Reads);
        Assert.DoesNotContain("private synthetic value", query.ToString());
    }

    [Theory]
    [InlineData("invalid", "name:asc", 10)]
    [InlineData("active", "unknown:asc", 10)]
    [InlineData("active", "name:unknown", 10)]
    [InlineData("active", "name:asc", 101)]
    [InlineData("active", "name", 10)]
    [InlineData("active", "name:asc,", 10)]
    [InlineData("active", "name:asc,name:desc", 10)]
    [InlineData("active", "name:asc,createdAt:desc,birthdate:asc,source:asc,status:asc,name:asc", 10)]
    [InlineData("active", "lastAttended:sideways", 10)]
    [InlineData("active", "balance:asc", 10)]
    public void Validate_InvalidQuery_RejectsValues(string archive, string sort, int pageSize)
    {
        var query = new ClientDirectoryQuery(Archive: archive, Sort: sort, PageSize: pageSize);

        Assert.True(query.Validate().IsFailure);
    }

    [Fact]
    public void Validate_AllSupportedSorts_AcceptsAppointmentColumns()
    {
        var query = new ClientDirectoryQuery(Sort: "name:asc,status:asc,createdAt:asc,birthdate:asc,source:asc,lastAttended:desc,nextAppointment:asc");

        Assert.True(query.Validate().IsSuccess);
    }

    [Theory]
    [InlineData(200, true)]
    [InlineData(201, false)]
    public async Task Read_QueryLength_EnforcesInclusiveLimit(int length, bool accepted)
    {
        var store = new Store();
        var query = new ClientDirectoryQuery(Q: new string('x', length));

        var result = await new ClientDirectoryService(store).ReadAsync(query,
            Actor(new(true, PermissionDataScope.Available, PermissionTimeScope.Any)), Token);

        Assert.Equal(accepted, result.IsSuccess);
        Assert.Equal(accepted ? 1 : 0, store.Reads);
        if (!accepted) Assert.IsType<OperationError.Validation>(result.Error);
    }

    [Fact]
    public void ReadSorts_MultipleColumns_PreservesPriorityAndDirection()
    {
        var query = new ClientDirectoryQuery(Sort: "source:asc,createdAt:desc,birthdate:asc,name:desc,status:asc");

        var sorts = query.ReadSorts();

        Assert.Equal(["source", "createdAt", "birthdate", "name", "status"], sorts.Value.Select(item => item.Key));
        Assert.Equal([false, true, false, true, false], sorts.Value.Select(item => item.Descending));
    }

    [Fact]
    public void ReadSorts_OmittedSelection_UsesStableNameOrderAndTenRowPage()
    {
        var query = new ClientDirectoryQuery();

        Assert.Equal(10, query.PageSize);
        Assert.Equal(new ClientDirectorySort("name", false), Assert.Single(query.ReadSorts().Value));
    }

    [Fact]
    public void ReadSorts_ExplicitEmptySelection_LeavesOnlyIdentifierTieBreaker()
    {
        var query = new ClientDirectoryQuery(Sort: "");

        Assert.True(query.Validate().IsSuccess);
        Assert.Empty(query.ReadSorts().Value);
    }

    [Fact]
    public async Task Read_CancelledRequest_DoesNotReadStore()
    {
        var store = new Store();
        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(async () => await new ClientDirectoryService(store).ReadAsync(new(),
            Actor(new(true, PermissionDataScope.Available, PermissionTimeScope.Any)), cancellation.Token));

        Assert.Equal(0, store.Reads);
    }

    [Fact]
    public async Task Read_CancellationDuringStoreIo_ForwardsCallerTokenAndStopsWaiting()
    {
        var store = new PendingStore();
        using var cancellation = new CancellationTokenSource();
        var operation = new ClientDirectoryService(store).ReadAsync(new(),
            Actor(new(true, PermissionDataScope.Available, PermissionTimeScope.Any)), cancellation.Token);

        var forwarded = await store.Received.Task.WaitAsync(Token);
        Assert.Equal(cancellation.Token, forwarded);

        cancellation.Cancel();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(async () => await operation);
    }

    private sealed class Store : IClientDirectoryStore
    {
        internal int Reads;
        internal ClientDirectoryQuery? LastQuery;
        internal StaffId ReaderId;
        internal bool OwnClientsOnly;
        internal IReadOnlyList<ClientDirectoryEntry> Items = [];
        public Task<ClientDirectoryPage> ReadAsync(ClientDirectoryQuery query, StaffId readerId,
            CancellationToken cancellationToken, bool ownClientsOnly)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Reads++;
            LastQuery = query;
            ReaderId = readerId;
            OwnClientsOnly = ownClientsOnly;
            return Task.FromResult(new ClientDirectoryPage(Items, query.Page, query.PageSize, Items.Count, Items.Count == 0 ? 0 : 1));
        }
        public Task<ClientDirectoryOptions> ReadOptionsAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Reads++;
            return Task.FromResult(new ClientDirectoryOptions([], []));
        }
    }

    private sealed class PendingStore : IClientDirectoryStore
    {
        internal TaskCompletionSource<CancellationToken> Received { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public async Task<ClientDirectoryPage> ReadAsync(ClientDirectoryQuery query, StaffId readerId,
            CancellationToken cancellationToken, bool ownClientsOnly)
        {
            Received.TrySetResult(cancellationToken);
            await Task.Delay(Timeout.Infinite, cancellationToken);
            throw new InvalidOperationException("An infinite delay must not complete normally.");
        }
        public Task<ClientDirectoryOptions> ReadOptionsAsync(CancellationToken cancellationToken) =>
            throw new NotSupportedException();
    }
}
