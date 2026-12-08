using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Api;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Xunit;

namespace MelodyTrack.Rewrite.Api.Tests;

public sealed class WorkingScheduleEndpointsTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static Actor.Staff Staff(StaffRole role = StaffRole.Teacher) => new(StaffApiHost.Staff, role,
        InitialPermissionPolicies.ForRole(role));
    private static WorkingScheduleDefinition Schedule => new(
        Enumerable.Range(0, 7).Select(day => new WorkingScheduleDay(day, day != 0,
            day == 0 ? [new("20:00", "23:00"), new("09:00", "12:00")] : [])).ToArray(),
        [new(new DateOnly(2026, 12, 12), true, [])],
        [new(null, new DateOnly(2026, 12, 13), "22:00", "22:30")]);

    [Fact]
    public async Task ReadOverview_ScopesToAuthorAndDisablesCaching()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartWorkingSchedulesAsync(Staff(), store, Token);
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/working-schedules");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.SendAsync(request, Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl!.NoStore);
        Assert.Equal(StaffApiHost.Staff, Assert.Single(store.Readers));
        var overview = await response.Content.ReadFromJsonAsync<WorkingScheduleOverviewResponse>(Token);
        Assert.NotNull(overview);
        Assert.Equal(StaffApiHost.Staff.Value, overview.OwnStaffId);
        Assert.True(overview.CanPrepare);
        Assert.False(overview.CanManage);
        Assert.False(overview.AvailabilityCheckAvailable);
        Assert.True(overview.OwnNeedsInitialSetup);
        Assert.Equal(StaffApiHost.Staff.Value, Assert.Single(overview.Employees).StaffId);
    }

    [Fact]
    public async Task CreateRequest_PreservesHoursAndUsesAuthenticatedAuthor()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartWorkingSchedulesAsync(Staff(StaffRole.Administrator), store, Token);
        var commandId = Guid.NewGuid();
        var id = Guid.NewGuid();

        using var response = await host.SendAsync(HttpMethod.Post, "/api/working-schedule-requests",
            new { commandId, id, comment = "fixture", schedule = Schedule }, Token);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        var command = Assert.Single(store.Commands);
        Assert.Equal(StaffApiHost.Staff, command.AuthorId);
        Assert.Equal(commandId, command.CommandId);
        Assert.Equal(id, command.TargetId);
        Assert.Equal(WorkingScheduleCommandKind.CreateRequest, command.Kind);
        Assert.Equal("23:00", command.Schedule!.Days[0].Windows[0].EndsAt);
        Assert.Equal(new DateOnly(2026, 12, 12), Assert.Single(command.Schedule.Exceptions).Date);
        Assert.Equal(new DateOnly(2026, 12, 13), Assert.Single(command.Schedule.Breaks).Date);
    }

    [Fact]
    public async Task RejectRequest_MapsRevisionAndRequiredReason()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartWorkingSchedulesAsync(Staff(StaffRole.Superuser), store, Token);
        var id = Guid.NewGuid();

        using var response = await host.SendAsync(HttpMethod.Post, $"/api/working-schedule-requests/{id}/reject",
            new { commandId = Guid.NewGuid(), expectedRevision = 4, decisionComment = "fixture reason" }, Token);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        var command = Assert.Single(store.Commands);
        Assert.Equal(WorkingScheduleCommandKind.RejectRequest, command.Kind);
        Assert.Equal(4, command.ExpectedRevision);
        Assert.Equal(id, command.TargetId);
        Assert.Equal("fixture reason", command.DecisionComment);
    }

    [Fact]
    public async Task MissingRevisionAndAnonymousCommand_DoNotReachStore()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartWorkingSchedulesAsync(Staff(), store, Token);

        using var missing = await host.SendAsync(HttpMethod.Post,
            $"/api/working-schedule-requests/{Guid.NewGuid()}/withdraw", new { commandId = Guid.NewGuid() }, Token);
        using var anonymous = await host.SendAsync(HttpMethod.Post, "/api/working-schedule-requests",
            new { commandId = Guid.NewGuid(), id = Guid.NewGuid(), comment = "fixture", schedule = Schedule }, Token,
            authenticated: false);

        Assert.Equal(HttpStatusCode.BadRequest, missing.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
        Assert.Empty(store.Commands);
    }

    [Theory]
    [InlineData("approve")]
    [InlineData("apply")]
    public async Task ApplicationWithoutConflictChecker_ReturnsDecisionRequired(string action)
    {
        var store = new Store { Failure = new WorkingScheduleError.DecisionRequired() };
        await using var host = await StaffApiHost.StartWorkingSchedulesAsync(Staff(StaffRole.Superuser), store, Token);
        var path = action == "apply" ? $"/api/working-schedules/{StaffApiHost.Staff.Value}"
            : $"/api/working-schedule-requests/{Guid.NewGuid()}/approve";

        object body = action == "apply"
            ? new { commandId = Guid.NewGuid(), expectedRevision = 1, schedule = Schedule }
            : new { commandId = Guid.NewGuid(), expectedRevision = 1 };
        using var response = await host.SendAsync(action == "apply" ? HttpMethod.Put : HttpMethod.Post, path,
            body, Token);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        using var problem = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Token));
        Assert.Contains("working_schedule.decision_required", problem.RootElement.GetRawText());
    }

    private sealed class Store : IWorkingSchedulesStore
    {
        internal List<WorkingScheduleCommand> Commands { get; } = [];
        internal List<StaffId> Readers { get; } = [];
        internal DomainError? Failure { get; init; }

        public Task<Result<WorkingScheduleOverview, ErrorList>> ReadOverviewAsync(StaffId actorId, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            Readers.Add(actorId);
            return Task.FromResult(Result.Success<WorkingScheduleOverview, ErrorList>(new(actorId, false, false, false,
                false, [new(actorId, "fixture", 0, null, false), new(StaffApiHost.OtherStaff, "other fixture", 0, null, false)], [])));
        }

        public Task<UnitResult<ErrorList>> ExecuteAsync(WorkingScheduleCommand command, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            Commands.Add(command);
            return Task.FromResult(Failure is null ? UnitResult.Success<ErrorList>()
                : UnitResult.Failure(ErrorList.Single(Failure)));
        }
    }
}
