using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using MelodyTrack.Rewrite.Api;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Xunit;

namespace MelodyTrack.Rewrite.Api.Tests;

public sealed class VacationEndpointsTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static Actor.Staff Staff => new(StaffApiHost.Staff, StaffRole.Teacher,
        InitialPermissionPolicies.ForRole(StaffRole.Teacher));

    [Fact]
    public void DirectoryQueryDefaultsToStaffAndPreservesClientIdRequests()
    {
        var clientId = Guid.NewGuid();

        var staff = new VacationDirectoryRequest().ToQuery(requests: false);
        var client = new VacationDirectoryRequest { ClientId = clientId }.ToQuery(requests: false);
        var clients = new VacationDirectoryRequest { SubjectType = "client" }.ToQuery(requests: false);

        Assert.Equal("staff", staff.SubjectType);
        Assert.Equal("all", staff.State);
        Assert.Equal("client", client.SubjectType);
        Assert.Equal(clientId, client.ClientId);
        Assert.Equal("client", clients.SubjectType);
        Assert.True(staff.Validate(requests: false).IsSuccess);
        Assert.True(client.Validate(requests: false).IsSuccess);
        Assert.True(clients.Validate(requests: false).IsSuccess);
    }

    [Fact]
    public async Task VacationReadSerializesSubjectIdentityAndExactPeriod()
    {
        var clientId = Guid.NewGuid();
        var vacationId = Guid.NewGuid();
        var startsAt = DateTimeOffset.UnixEpoch.AddHours(9);
        var endsAt = startsAt.AddHours(2);
        var store = new Store
        {
            Vacations = [new(new(vacationId), new VacationSubject.Client(new(clientId)),
                TimeInterval.Create(startsAt, endsAt).Value, "fixture", 3, false)]
        };
        await using var host = await StaffApiHost.StartAsync(Staff, Token, vacations: store);
        using var request = new HttpRequestMessage(HttpMethod.Get, $"/api/vacations?clientId={clientId}");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.SendAsync(request, Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var entry = Assert.Single((await response.Content.ReadFromJsonAsync<VacationResponse[]>(Token))!);
        Assert.Equal(vacationId, entry.Id);
        Assert.Equal("client", entry.SubjectType);
        Assert.Equal(clientId, entry.SubjectId);
        Assert.Equal(startsAt, entry.StartsAt);
        Assert.Equal(endsAt, entry.EndsAt);
        Assert.Equal(3, entry.Revision);
    }

    [Fact]
    public async Task SubmitUsesAuthenticatedAuthorAndKeepsDeletionTarget()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Staff, Token, vacations: store);
        var id = Guid.NewGuid();
        var target = Guid.NewGuid();
        var commandId = Guid.NewGuid();

        using var response = await host.SendAsync(HttpMethod.Post, "/api/vacation-requests",
            new { commandId, id, targetVacationId = target, isDeletion = true, comment = "fixture" }, Token);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        var command = Assert.Single(store.Commands);
        Assert.Equal(StaffApiHost.Staff, command.AuthorId);
        Assert.Equal(commandId, command.CommandId);
        Assert.Equal(id, command.TargetId);
        Assert.Equal(target, command.TargetVacationId);
        Assert.True(command.IsDeletion);
        Assert.Equal(VacationCommandKinds.CreateRequest, command.Kind);
    }

    [Theory]
    [InlineData("approve", VacationCommandKinds.ApproveNewVacation)]
    [InlineData("approve-change", VacationCommandKinds.ApproveVacationChange)]
    [InlineData("approve-deletion", VacationCommandKinds.ApproveVacationDeletion)]
    [InlineData("reject", VacationCommandKinds.RejectRequest)]
    public async Task DecisionMapsExpectedRevisionAndFinalDates(string action, string kind)
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Staff, Token, vacations: store);
        var id = Guid.NewGuid();
        var vacationId = Guid.NewGuid();
        var startsAt = DateTimeOffset.UnixEpoch;
        var endsAt = startsAt.AddDays(3);

        using var response = await host.SendAsync(HttpMethod.Post, $"/api/vacation-requests/{id}/{action}",
            new { commandId = Guid.NewGuid(), expectedRevision = 7, vacationId, startsAt, endsAt, comment = "fixture" }, Token);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        var command = Assert.Single(store.Commands);
        Assert.Equal(kind, command.Kind);
        Assert.Equal(id, command.TargetId);
        Assert.Equal(7, command.ExpectedRevision);
        Assert.Equal(startsAt, command.StartsAt);
        Assert.Equal(endsAt, command.EndsAt);
        Assert.Equal(vacationId, command.VacationId);
        Assert.Equal("fixture", command.DecisionComment);
    }

    [Theory]
    [InlineData("/api/vacations")]
    [InlineData("/api/vacation-requests")]
    [InlineData("/api/vacations/019a2c63-8c00-7000-8000-000000000099/history")]
    [InlineData("/api/vacation-requests/019a2c63-8c00-7000-8000-000000000099/history")]
    public async Task ReadsAreScopedToStaffAndDisableCaching(string path)
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Staff, Token, vacations: store);
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.SendAsync(request, Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl!.NoStore);
        Assert.Equal(StaffApiHost.Staff, Assert.Single(store.Readers));
    }

    [Fact]
    public async Task MissingRevisionAndAnonymousCommandDoNotReachStore()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Staff, Token, vacations: store);
        var body = new { commandId = Guid.NewGuid() };

        using var missingRevision = await host.SendAsync(HttpMethod.Post,
            $"/api/vacation-requests/{Guid.NewGuid()}/withdraw", body, Token);
        using var anonymous = await host.SendAsync(HttpMethod.Post,
            "/api/vacation-requests", body, Token, authenticated: false);

        Assert.Equal(HttpStatusCode.BadRequest, missingRevision.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
        Assert.Empty(store.Commands);
    }

    [Theory]
    [InlineData("conflict", HttpStatusCode.Conflict)]
    [InlineData("forbidden", HttpStatusCode.Forbidden)]
    [InlineData("missing", HttpStatusCode.NotFound)]
    public async Task PersistenceFailuresKeepHttpMeaning(string failure, HttpStatusCode expected)
    {
        var store = new Store { Failure = failure };
        await using var host = await StaffApiHost.StartAsync(Staff, Token, vacations: store);

        using var response = await host.SendAsync(HttpMethod.Post,
            $"/api/vacation-requests/{Guid.NewGuid()}/withdraw",
            new { commandId = Guid.NewGuid(), expectedRevision = 1 }, Token);

        Assert.Equal(expected, response.StatusCode);
    }

    private sealed class Store : IVacationsStore
    {
        internal List<VacationCommand> Commands { get; } = [];
        internal List<StaffId> Readers { get; } = [];
        internal string? Failure { get; init; }
        internal IReadOnlyList<VacationEntry> Vacations { get; init; } = [];

        public Task<UnitResult<ErrorList>> ExecuteAsync(VacationCommand command, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Commands.Add(command);
            DomainError? error = Failure switch
            {
                "conflict" => new ModelError.InvalidState(),
                "forbidden" => new ModelError.Forbidden(),
                "missing" => new ModelError.NotFound(),
                _ => null
            };
            return Task.FromResult(error is null ? UnitResult.Success<ErrorList>()
                : UnitResult.Failure<ErrorList>(ErrorList.Single(error)));
        }

        public Task<Result<IReadOnlyList<VacationEntry>, ErrorList>> ReadVacationsAsync(StaffId actorId, Guid? clientId,
            CancellationToken cancellationToken)
        {
            Readers.Add(actorId);
            return Task.FromResult(Result.Success<IReadOnlyList<VacationEntry>, ErrorList>(Vacations));
        }

        public Task<Result<IReadOnlyList<VacationRequestEntry>, ErrorList>> ReadRequestsAsync(StaffId actorId, CancellationToken cancellationToken)
        {
            Readers.Add(actorId);
            return Task.FromResult(Result.Success<IReadOnlyList<VacationRequestEntry>, ErrorList>([]));
        }

        public Task<Result<IReadOnlyList<VacationHistoryEntry>, ErrorList>> ReadVacationHistoryAsync(StaffId actorId, VacationId vacationId, CancellationToken cancellationToken)
        {
            Readers.Add(actorId);
            return Task.FromResult(Result.Success<IReadOnlyList<VacationHistoryEntry>, ErrorList>([]));
        }

        public Task<Result<IReadOnlyList<VacationHistoryEntry>, ErrorList>> ReadRequestHistoryAsync(StaffId actorId, VacationRequestId requestId, CancellationToken cancellationToken)
        {
            Readers.Add(actorId);
            return Task.FromResult(Result.Success<IReadOnlyList<VacationHistoryEntry>, ErrorList>([]));
        }
    }
}
