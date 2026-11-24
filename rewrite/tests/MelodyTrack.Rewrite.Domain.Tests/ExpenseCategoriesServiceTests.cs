using System.Collections.Immutable;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Xunit;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class ExpenseCategoriesServiceTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly StaffId Staff = new(Guid.Parse("019a4000-0000-7000-8000-000000000002"));
    private static Actor.Staff Superuser => new(Staff, StaffRole.Superuser);

    [Fact]
    public async Task Create_Superuser_ForwardsReplayIdentityAndPayloadFingerprint()
    {
        var store = new Store();
        var commandId = Guid.NewGuid();
        var categoryId = Guid.NewGuid();

        var result = await new ExpenseCategoriesService(store).CreateAsync(
            commandId, categoryId, "Rent", Superuser, Token);

        Assert.True(result.IsSuccess);
        Assert.Equal(commandId, store.Command!.Id);
        Assert.Equal(Staff, store.Command.AuthorId);
        Assert.Equal("expense-category.create", store.Command.Operation);
        Assert.Equal(categoryId, store.Command.TargetId);
        Assert.Equal(32, store.Command.Fingerprint.Length);
    }

    [Fact]
    public async Task Delete_AdministratorWithPermissionOverride_IsForbidden()
    {
        var store = new Store();
        var administrator = new Actor.Staff(Staff, StaffRole.Administrator,
            new(ImmutableDictionary<StaffPermission, PermissionGrant>.Empty.Add(
                StaffPermission.CataloguesManage,
                new(true, PermissionDataScope.Available, PermissionTimeScope.Any))));

        var result = await new ExpenseCategoriesService(store).DeleteAsync(
            Guid.NewGuid(), Guid.NewGuid(), "Rent", administrator, Token);

        Assert.IsType<OperationError.Forbidden>(result.Error);
        Assert.Null(store.Command);
    }

    private sealed class Store : IExpenseCategoriesStore
    {
        internal ExpenseCategoryCommand? Command { get; private set; }

        public Task<IReadOnlyList<ExpenseCategoryEntry>> ReadAsync(CancellationToken cancellationToken) =>
            Task.FromResult<IReadOnlyList<ExpenseCategoryEntry>>([]);

        public Task<UnitResult<ErrorList>> CreateAsync(
            ExpenseCategoryCommand command, string? name, CancellationToken cancellationToken) => Success(command);
        public Task<UnitResult<ErrorList>> RenameAsync(
            ExpenseCategoryCommand command, string? expectedName, string? name, CancellationToken cancellationToken) => Success(command);
        public Task<UnitResult<ErrorList>> DeleteAsync(
            ExpenseCategoryCommand command, string? expectedName, CancellationToken cancellationToken) => Success(command);

        private Task<UnitResult<ErrorList>> Success(ExpenseCategoryCommand command)
        {
            Command = command;
            return Task.FromResult(UnitResult.Success<ErrorList>());
        }
    }
}
