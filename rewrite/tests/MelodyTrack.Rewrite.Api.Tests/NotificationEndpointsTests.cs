using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Xunit;

namespace MelodyTrack.Rewrite.Api.Tests;

public sealed class NotificationEndpointsTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static Actor.Staff Staff => new(StaffApiHost.Staff, StaffRole.Teacher,
        InitialPermissionPolicies.ForRole(StaffRole.Teacher));

    [Fact]
    public async Task ReadInboxUsesAuthenticatedStaffAndDisablesCaching()
    {
        var entry = new StaffNotificationEntry(Guid.NewGuid(), "appointmentMoved", Guid.NewGuid(), null,
            DateTimeOffset.UnixEpoch, DateTimeOffset.UnixEpoch.AddHours(1), [],
            DateTimeOffset.UnixEpoch.AddHours(-1), null);
        var store = new Store([entry]);
        await using var host = await StaffApiHost.StartAsync(Staff, Token, notifications: store);

        using var response = await host.Client.SendAsync(Request(HttpMethod.Get, "/api/notifications"), Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl!.NoStore);
        Assert.Equal(StaffApiHost.Staff, store.ReadStaffId);
        var result = await response.Content.ReadFromJsonAsync<StaffNotificationEntry[]>(Token);
        var actual = Assert.Single(result!);
        Assert.Equal(entry.Id, actual.Id);
        Assert.Equal(entry.EventKind, actual.EventKind);
        Assert.Equal(entry.SubjectId, actual.SubjectId);
        Assert.Equal(entry.PreviousStart, actual.PreviousStart);
        Assert.Equal(entry.CurrentStart, actual.CurrentStart);
        Assert.Equal(entry.TopicIds, actual.TopicIds);
        Assert.Equal(entry.CreatedAt, actual.CreatedAt);
    }

    [Fact]
    public async Task MarkReadIsScopedToAuthenticatedStaffAndMissingNotificationIsNotFound()
    {
        var store = new Store([]) { MarkReadResult = true };
        await using var host = await StaffApiHost.StartAsync(Staff, Token, notifications: store);
        var id = Guid.NewGuid();

        using var response = await host.Client.SendAsync(Request(HttpMethod.Post, $"/api/notifications/{id}/read"), Token);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal(StaffApiHost.Staff, store.MarkReadStaffId);
        Assert.Equal(id, store.MarkReadNotificationId);

        store.MarkReadResult = false;
        using var missing = await host.Client.SendAsync(Request(HttpMethod.Post, $"/api/notifications/{Guid.NewGuid()}/read"), Token);
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
    }

    [Fact]
    public async Task InboxRequiresAuthentication()
    {
        var store = new Store([]);
        await using var host = await StaffApiHost.StartAsync(Staff, Token, notifications: store);

        using var response = await host.Client.SendAsync(new HttpRequestMessage(HttpMethod.Get, "/api/notifications"), Token);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Null(store.ReadStaffId);
    }

    private static HttpRequestMessage Request(HttpMethod method, string path)
    {
        var request = new HttpRequestMessage(method, path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);
        return request;
    }

    private sealed class Store(IReadOnlyList<StaffNotificationEntry> entries) : IStaffNotificationsStore
    {
        public StaffId? ReadStaffId { get; private set; }
        public StaffId? MarkReadStaffId { get; private set; }
        public Guid? MarkReadNotificationId { get; private set; }
        public bool MarkReadResult { get; set; }

        public Task<IReadOnlyList<StaffNotificationEntry>> ReadAsync(StaffId staffId, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            ReadStaffId = staffId;
            return Task.FromResult(entries);
        }

        public Task<bool> MarkReadAsync(StaffId staffId, Guid notificationId, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            MarkReadStaffId = staffId;
            MarkReadNotificationId = notificationId;
            return Task.FromResult(MarkReadResult);
        }
    }
}
