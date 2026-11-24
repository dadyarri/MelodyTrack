using System.Collections.Immutable;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Xunit;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class ClientCataloguesServiceTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly StaffId Staff = new(Guid.Parse("019a4000-0000-7000-8000-000000000002"));
    private static Actor.Staff Superuser => new(Staff, StaffRole.Superuser);

    [Fact]
    public async Task CreateSource_Superuser_ForwardsReplayIdentityAndPayloadFingerprint()
    {
        var store = new Store();
        var commandId = Guid.NewGuid();
        var sourceId = Guid.NewGuid();

        var result = await new ClientCataloguesService(store).CreateSourceAsync(commandId, sourceId, "Referral", Superuser, Token);

        Assert.True(result.IsSuccess);
        Assert.Equal(commandId, store.Command!.Id);
        Assert.Equal(Staff, store.Command.AuthorId);
        Assert.Equal("client-source.create", store.Command.Operation);
        Assert.Equal(sourceId, store.Command.TargetId);
        Assert.Equal(32, store.Command.Fingerprint.Length);
    }

    [Fact]
    public async Task CreateSource_AdministratorWithPermissionOverride_IsForbidden()
    {
        var store = new Store();
        var admin = new Actor.Staff(Staff, StaffRole.Administrator,
            new(ImmutableDictionary<StaffPermission, PermissionGrant>.Empty.Add(StaffPermission.CataloguesManage,
                new(true, PermissionDataScope.Available, PermissionTimeScope.Any))));

        var result = await new ClientCataloguesService(store).CreateSourceAsync(Guid.NewGuid(), Guid.NewGuid(), "Referral", admin, Token);

        Assert.IsType<OperationError.Forbidden>(result.Error);
        Assert.Null(store.Command);
    }

    [Fact]
    public async Task CreateContactKind_UnsupportedFormat_IsRejectedBeforeStore()
    {
        var store = new Store();

        var result = await new ClientCataloguesService(store).CreateContactKindAsync(Guid.NewGuid(), Guid.NewGuid(), "Phone", "fax", Superuser, Token);

        Assert.IsType<OperationError.Validation>(result.Error);
        Assert.Null(store.Command);
    }

    [Fact]
    public async Task UpdateContactKind_MissingExpectedState_IsRejectedBeforeStore()
    {
        var store = new Store();

        var result = await new ClientCataloguesService(store).UpdateContactKindAsync(Guid.NewGuid(), Guid.NewGuid(), null,
            "Phone", "phone", Superuser, Token);

        Assert.IsType<OperationError.Validation>(result.Error);
        Assert.Null(store.Command);
    }

    private sealed class Store : IClientCataloguesStore
    {
        internal CatalogueCommand? Command { get; private set; }

        public Task<IReadOnlyList<ClientSourceEntry>> ReadSourcesAsync(CancellationToken cancellationToken) =>
            Task.FromResult<IReadOnlyList<ClientSourceEntry>>([]);
        public Task<IReadOnlyList<ContactKindEntry>> ReadContactKindsAsync(CancellationToken cancellationToken) =>
            Task.FromResult<IReadOnlyList<ContactKindEntry>>([]);
        public Task<UnitResult<ErrorList>> CreateSourceAsync(CatalogueCommand command, string? name, CancellationToken cancellationToken) => Success(command);
        public Task<UnitResult<ErrorList>> RenameSourceAsync(CatalogueCommand command, string? expectedName, string? name, CancellationToken cancellationToken) => Success(command);
        public Task<UnitResult<ErrorList>> DeleteSourceAsync(CatalogueCommand command, string? expectedName, CancellationToken cancellationToken) => Success(command);
        public Task<UnitResult<ErrorList>> CreateContactKindAsync(CatalogueCommand command, string? name, ContactFormat format, CancellationToken cancellationToken) => Success(command);
        public Task<UnitResult<ErrorList>> UpdateContactKindAsync(CatalogueCommand command, ContactKindExpectedState expectedState, string? name, ContactFormat format, CancellationToken cancellationToken) => Success(command);
        public Task<UnitResult<ErrorList>> SetContactKindArchivedAsync(CatalogueCommand command, bool expectedArchived, bool archived, CancellationToken cancellationToken) => Success(command);
        public Task<UnitResult<ErrorList>> DeleteContactKindAsync(CatalogueCommand command, ContactKindExpectedState expectedState, CancellationToken cancellationToken) => Success(command);

        private Task<UnitResult<ErrorList>> Success(CatalogueCommand command)
        {
            Command = command;
            return Task.FromResult(UnitResult.Success<ErrorList>());
        }
    }
}
