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

public sealed class VacationSubjectsTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task ClientPickerWorksWithoutClientsReadAndSerializesOnlyIdAndName()
    {
        var permissions = InitialPermissionPolicies.ForRole(StaffRole.Teacher);
        permissions = permissions with
        {
            Grants = permissions.Grants.SetItem(StaffPermission.ClientsRead, PermissionGrant.Denied)
        };
        var actor = new Actor.Staff(StaffApiHost.Staff, StaffRole.Teacher, permissions);
        var selected = new VacationSubjectOption(Guid.NewGuid(), "Synthetic Client");
        var store = new Store(new VacationSubjectPage([selected], true));
        await using var host = await StaffApiHost.StartAsync(actor, Token, vacationSubjects: store);
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/vacations/subjects?kind=client&q=Synthetic");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.SendAsync(request, Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl!.NoStore);
        Assert.Equal(new VacationSubjectQuery("client", "Synthetic", 1), store.Query);
        Assert.Equal(StaffApiHost.Staff, store.ActorId);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Token));
        var root = document.RootElement;
        Assert.True(root.GetProperty("hasMore").GetBoolean());
        var item = Assert.Single(root.GetProperty("items").EnumerateArray());
        Assert.Equal(selected.Id, item.GetProperty("id").GetGuid());
        Assert.Equal(selected.Name, item.GetProperty("name").GetString());
        Assert.Equal(2, item.EnumerateObject().Count());
    }

    [Fact]
    public async Task ExactIdQueryIsForwardedAndReturnsOnlyTheSelectedSubject()
    {
        var actor = new Actor.Staff(StaffApiHost.Staff, StaffRole.Superuser,
            InitialPermissionPolicies.ForRole(StaffRole.Superuser));
        var selected = new VacationSubjectOption(Guid.NewGuid(), "Synthetic Staff");
        var store = new Store(new VacationSubjectPage([selected], false));
        await using var host = await StaffApiHost.StartAsync(actor, Token, vacationSubjects: store);
        using var request = new HttpRequestMessage(HttpMethod.Get,
            $"/api/vacations/subjects?kind=staff&id={selected.Id}&q=ignored&page=5");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.SendAsync(request, Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(new VacationSubjectQuery("staff", "ignored", 5, selected.Id), store.Query);
        var page = await response.Content.ReadFromJsonAsync<VacationSubjectPageResponse>(Token);
        var item = Assert.Single(page!.Items);
        Assert.Equal(selected.Id, item.Id);
        Assert.Equal(selected.Name, item.Name);
        Assert.False(page.HasMore);
    }

    [Fact]
    public async Task StoreAuthorizationFailureMapsToForbidden()
    {
        var store = new Store(failure: true);
        await using var host = await StaffApiHost.StartAsync(
            new Actor.Staff(StaffApiHost.Staff, StaffRole.Teacher, InitialPermissionPolicies.ForRole(StaffRole.Teacher)),
            Token, vacationSubjects: store);

        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/vacations/subjects?kind=client");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);
        using var response = await host.Client.SendAsync(request, Token);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal(StaffApiHost.Staff, store.ActorId);
    }

    private sealed class Store(VacationSubjectPage? page = null, bool failure = false) : IVacationSubjectsStore
    {
        internal VacationSubjectQuery? Query { get; private set; }
        internal StaffId ActorId { get; private set; }

        public Task<Result<VacationSubjectPage, ErrorList>> ReadAsync(StaffId actorId,
            VacationSubjectQuery query, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            ActorId = actorId;
            Query = query;
            return Task.FromResult(failure
                ? Result.Failure<VacationSubjectPage, ErrorList>(ErrorList.Single(new ModelError.Forbidden()))
                : Result.Success<VacationSubjectPage, ErrorList>(page ?? new([], false)));
        }
    }

}
