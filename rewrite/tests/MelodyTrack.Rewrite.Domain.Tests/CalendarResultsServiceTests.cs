using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Xunit;

namespace MelodyTrack.Rewrite.Domain.Tests;

public sealed class CalendarResultsServiceTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Save_CurrentAppointmentResultsGrant_WritesAsCurrentStaff()
    {
        var actor = StaffWithResultsGrant(Guid.NewGuid(), allowed: false);
        var current = StaffWithResultsGrant(actor.Id.Value, allowed: true);
        var access = new Access(current);
        var store = new Store();
        var command = Command();

        var result = await new CalendarResultsService(store, access).SaveAsync(command, actor, Token);

        Assert.True(result.IsSuccess);
        Assert.Equal(actor.Id, access.ResolvedId);
        Assert.Equal(actor.Id, store.AuthorId);
        Assert.Equal(command.CommandId, store.Command!.CommandId);
        Assert.Equal(Token, store.Token);
    }

    [Fact]
    public async Task Save_GrantRevokedInCurrentIdentity_DeniesWithoutWriting()
    {
        var actor = StaffWithResultsGrant(Guid.NewGuid(), allowed: true);
        var current = StaffWithResultsGrant(actor.Id.Value, allowed: false);
        var store = new Store();

        var result = await new CalendarResultsService(store, new Access(current)).SaveAsync(Command(), actor, Token);

        Assert.IsType<OperationError.Forbidden>(result.Error);
        Assert.Equal(0, store.Calls);
    }

    [Fact]
    public async Task Save_NonStaffActor_DeniesWithoutResolvingOrWriting()
    {
        var access = new Access(StaffWithResultsGrant(Guid.NewGuid(), allowed: true));
        var store = new Store();

        var result = await new CalendarResultsService(store, access).SaveAsync(Command(),
            new Actor.Client(new(Guid.NewGuid())), Token);

        Assert.IsType<OperationError.Forbidden>(result.Error);
        Assert.Null(access.ResolvedId);
        Assert.Equal(0, store.Calls);
    }

    [Fact]
    public async Task Save_CancelledBeforeValidation_ThrowsAndDoesNotWrite()
    {
        using var source = new CancellationTokenSource();
        source.Cancel();
        var store = new Store();
        var service = new CalendarResultsService(store, new Access(StaffWithResultsGrant(Guid.NewGuid(), true)));

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            service.SaveAsync(Command(), StaffWithResultsGrant(Guid.NewGuid(), true), source.Token));

        Assert.Equal(0, store.Calls);
    }

    [Theory]
    [InlineData("commandId")]
    [InlineData("participants")]
    [InlineData("noOp")]
    public async Task Save_InvalidCommand_DoesNotResolveOrWrite(string invalidField)
    {
        var valid = Command();
        var command = invalidField switch
        {
            "commandId" => valid with { CommandId = Guid.Empty },
            "participants" => valid with { Participants = [new(Guid.NewGuid(), "unknown", "completed")] },
            _ => valid with { Participants = [new(Guid.NewGuid(), "completed", "completed")] }
        };
        var access = new Access(StaffWithResultsGrant(Guid.NewGuid(), true));
        var store = new Store();

        var result = await new CalendarResultsService(store, access).SaveAsync(command,
            StaffWithResultsGrant(Guid.NewGuid(), true), Token);

        Assert.IsType<OperationError.Validation>(result.Error);
        Assert.Null(access.ResolvedId);
        Assert.Equal(0, store.Calls);
    }

    [Theory]
    [InlineData("completed", "scheduled")]
    [InlineData("burned", "completed")]
    [InlineData("cancelled", "scheduled")]
    [InlineData("scheduled", "cancelled")]
    public async Task Save_AllowedStatusTransition_WritesAsCurrentStaff(string expected, string target)
    {
        var actor = StaffWithResultsGrant(Guid.NewGuid(), allowed: true);
        var store = new Store();
        var command = new SaveCalendarResults(Guid.NewGuid(), Guid.NewGuid(),
            [new(Guid.NewGuid(), expected, target)]);

        var result = await new CalendarResultsService(store,
            new Access(StaffWithResultsGrant(actor.Id.Value, allowed: true))).SaveAsync(command, actor, Token);

        Assert.True(result.IsSuccess);
        Assert.Equal(command, store.Command);
    }

    private static SaveCalendarResults Command() => new(Guid.NewGuid(), Guid.NewGuid(),
        [new(Guid.NewGuid(), "scheduled", "completed")]);

    private static Actor.Staff StaffWithResultsGrant(Guid id, bool allowed) => new(new(id), StaffRole.Teacher,
        new(System.Collections.Immutable.ImmutableDictionary<StaffPermission, PermissionGrant>.Empty.Add(
            StaffPermission.AppointmentResults, new(allowed, PermissionDataScope.Own, PermissionTimeScope.CurrentMonth))));

    private sealed class Access(Actor.Staff current) : ICurrentStaffAccess
    {
        public StaffId? ResolvedId { get; private set; }

        public Task<Result<Actor.Staff, ErrorList>> ResolveAsync(StaffId staffId, CancellationToken cancellationToken)
        {
            ResolvedId = staffId;
            cancellationToken.ThrowIfCancellationRequested();
            return Task.FromResult(Result.Success<Actor.Staff, ErrorList>(current));
        }
    }

    private sealed class Store : ICalendarResultsStore
    {
        public int Calls { get; private set; }
        public StaffId? AuthorId { get; private set; }
        public SaveCalendarResults? Command { get; private set; }
        public CancellationToken Token { get; private set; }

        public Task<Result<SavedCalendarResults, ErrorList>> SaveAsync(SaveCalendarResults command,
            StaffId authorId, CancellationToken cancellationToken)
        {
            Calls++;
            Command = command;
            AuthorId = authorId;
            Token = cancellationToken;
            return Task.FromResult(Result.Success<SavedCalendarResults, ErrorList>(new(command.MeetingId)));
        }
    }
}
