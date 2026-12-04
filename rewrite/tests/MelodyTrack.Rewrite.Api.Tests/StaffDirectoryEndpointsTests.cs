using System.Collections.Immutable;
using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Xunit;

namespace MelodyTrack.Rewrite.Api.Tests;

public sealed class StaffDirectoryEndpointsTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Read_Superuser_ReturnsAccountAccessStateWithoutCaching()
    {
        var staffId = Guid.Parse("019a2c63-8c00-7000-8000-000000000101");
        var store = new Store
        {
            Entries = [new(staffId, "synthetic.teacher", "teacher", true, true, null, null, [])]
        };
        await using var host = await StaffApiHost.StartAsync(Actor(StaffRole.Superuser), Token, staffDirectory: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.GetAsync("/api/catalogues/users", Token);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Token));
        var entry = document.RootElement[0];

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        Assert.Equal(staffId, entry.GetProperty("id").GetGuid());
        Assert.Equal("synthetic.teacher", entry.GetProperty("login").GetString());
        Assert.Equal("teacher", entry.GetProperty("role").GetString());
        Assert.True(entry.GetProperty("isBlocked").GetBoolean());
        Assert.True(entry.GetProperty("isArchived").GetBoolean());
        Assert.False(entry.GetProperty("participatesInScheduling").GetBoolean());
        Assert.False(entry.GetProperty("isListedOnLanding").GetBoolean());
        Assert.Equal(10, entry.EnumerateObject().Count());
        Assert.Equal(1, store.Reads);
    }

    [Fact]
    public async Task Read_AdministratorWithStaffManageGrant_DeniesWithoutReading()
    {
        var store = new Store();
        var permissions = new StaffPermissions(ImmutableDictionary<StaffPermission, PermissionGrant>.Empty.Add(
            StaffPermission.StaffManage, new(true, PermissionDataScope.Available, PermissionTimeScope.Any)));
        await using var host = await StaffApiHost.StartAsync(
            new Actor.Staff(StaffApiHost.Staff, StaffRole.Administrator, permissions), Token, staffDirectory: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.GetAsync("/api/catalogues/users", Token);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        Assert.Equal(0, store.Reads);
    }

    [Fact]
    public async Task Read_AnonymousRequest_DoesNotReadDirectory()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Actor(StaffRole.Superuser), Token, staffDirectory: store);

        using var response = await host.Client.GetAsync("/api/catalogues/users", Token);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Equal(0, store.Reads);
    }

    [Fact]
    public async Task ReadOwn_TeacherGetsOnlyTheirOwnProfileWithoutDirectoryPermission()
    {
        var store = new Store { OwnEntry = new(StaffApiHost.Staff.Value, "synthetic.teacher", "teacher", false, false,
            "Ada", "Lovelace", []) };
        await using var host = await StaffApiHost.StartAsync(Actor(StaffRole.Teacher), Token, staffDirectory: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.GetAsync("/api/auth/staff/profile", Token);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Token));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        Assert.Equal(StaffApiHost.Staff.Value, document.RootElement.GetProperty("id").GetGuid());
        Assert.Equal("synthetic.teacher", document.RootElement.GetProperty("login").GetString());
        Assert.Equal("teacher", document.RootElement.GetProperty("role").GetString());
        Assert.Equal(StaffApiHost.Staff, store.OwnProfileReadFor!.Value);
        Assert.Equal(0, store.Reads);
    }

    [Fact]
    public async Task ReadOwnContactKinds_TeacherGetsOptionsWithoutCataloguePermission()
    {
        var store = new Store { ContactKinds = [new(Guid.Parse("019a2c63-8c00-7000-8000-000000000304"), "Email", "email", false, false, "mail")] };
        await using var host = await StaffApiHost.StartAsync(Actor(StaffRole.Teacher), Token, staffDirectory: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.GetAsync("/api/auth/staff/profile/contact-kinds", Token);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Token));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        Assert.Equal("Email", document.RootElement[0].GetProperty("name").GetString());
        Assert.Equal(1, store.ContactKindReads);
        Assert.Equal(0, store.Reads);
    }

    [Fact]
    public async Task UpdateOwn_TeacherCanUpdateNamesAndContacts()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Actor(StaffRole.Teacher), Token, staffDirectory: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);
        var contactId = Guid.Parse("019a2c63-8c00-7000-8000-000000000305");
        var kindId = Guid.Parse("019a2c63-8c00-7000-8000-000000000306");

        using var response = await host.Client.PutAsJsonAsync("/api/auth/staff/profile", new
        {
            firstName = "  Ada ", lastName = "Lovelace", contacts = new[]
            {
                new { id = contactId, kindId, value = "ada@example.test", comment = (string?)null, isPrimary = true }
            }
        }, Token);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal("Ada", store.OwnUpdatedProfile?.FirstName);
        Assert.Equal("Lovelace", store.OwnUpdatedProfile?.LastName);
        Assert.Null(store.OwnUpdatedProfile?.Role);
        Assert.Equal(StaffApiHost.Staff, store.OwnProfileUpdatedFor!.Value);
        Assert.Equal(contactId, Assert.Single(store.OwnUpdatedProfile!.Contacts).Id);
        Assert.Equal(0, store.Reads);
        Assert.Null(store.UpdatedProfile);
    }

    [Fact]
    public async Task UpdateOwn_AccessFieldsAreRejectedWithoutStoreCall()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Actor(StaffRole.Teacher), Token, staffDirectory: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.PutAsJsonAsync("/api/auth/staff/profile", new
        {
            firstName = "Ada", lastName = "Lovelace", contacts = Array.Empty<object>(),
            role = "superuser", isBlocked = true, isArchived = true, participatesInScheduling = false
        }, Token);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Null(store.OwnUpdatedProfile);
    }

    [Fact]
    public async Task UpdateOwn_NullContactIsRejectedBeforeStoreCall()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Actor(StaffRole.Teacher), Token, staffDirectory: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.PutAsJsonAsync("/api/auth/staff/profile",
            new { firstName = "Ada", lastName = "Lovelace", contacts = new object?[] { null } }, Token);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Null(store.OwnUpdatedProfile);
    }

    [Fact]
    public async Task UpdateOwn_WithTargetIdInRouteIsNotMapped()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Actor(StaffRole.Teacher), Token, staffDirectory: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.PutAsJsonAsync($"/api/auth/staff/profile/{StaffApiHost.OtherStaff.Value}",
            new { firstName = "Ada", lastName = "Lovelace", contacts = Array.Empty<object>() }, Token);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Null(store.OwnUpdatedProfile);
    }

    [Fact]
    public async Task UpdateProfile_SuperuserCanUpdateOwnProfile()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Actor(StaffRole.Superuser), Token, staffDirectory: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);
        var contactId = Guid.Parse("019a2c63-8c00-7000-8000-000000000301");
        var kindId = Guid.Parse("019a2c63-8c00-7000-8000-000000000302");

        using var response = await host.Client.PutAsJsonAsync($"/api/catalogues/users/{StaffApiHost.Staff.Value}/profile", new
        {
            firstName = "  Ada ", lastName = "Lovelace", participatesInScheduling = true, isListedOnLanding = false, contacts = new[]
            {
                new { id = contactId, kindId, value = "ada@example.test", comment = (string?)null, isPrimary = true }
            }
        }, Token);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal("Ada", store.UpdatedProfile?.FirstName);
        Assert.True(store.UpdatedProfile?.ParticipatesInScheduling);
        Assert.False(store.UpdatedProfile?.IsListedOnLanding);
        Assert.Equal(contactId, Assert.Single(store.UpdatedProfile!.Contacts).Id);
        Assert.Equal(StaffApiHost.Staff.Value, store.UpdatedTarget);
    }

    [Fact]
    public async Task UpdateProfile_RoleChangeSavesThroughProfileEndpoint()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Actor(StaffRole.Superuser), Token, staffDirectory: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);
        var targetId = Guid.Parse("019a2c63-8c00-7000-8000-000000000303");

        using var response = await host.Client.PutAsJsonAsync($"/api/catalogues/users/{targetId}/profile", new
        {
            firstName = "Ada", lastName = "Lovelace", participatesInScheduling = false, isListedOnLanding = true, contacts = Array.Empty<object>(), role = "administrator"
        }, Token);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal(StaffRole.Administrator, store.UpdatedProfile?.Role);
        Assert.False(store.UpdatedProfile?.ParticipatesInScheduling);
        Assert.True(store.UpdatedProfile?.IsListedOnLanding);
        Assert.Equal(targetId, store.UpdatedTarget);
    }

    [Fact]
    public async Task UpdateProfile_OwnRoleChangeIsForbiddenWithoutStoreCall()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Actor(StaffRole.Superuser), Token, staffDirectory: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.PutAsJsonAsync($"/api/catalogues/users/{StaffApiHost.Staff.Value}/profile", new
        {
            firstName = "Ada", lastName = "Lovelace", participatesInScheduling = false, isListedOnLanding = false, contacts = Array.Empty<object>(), role = "superuser"
        }, Token);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Null(store.UpdatedProfile);
    }

    [Fact]
    public async Task UpdateProfile_NullContact_ReturnsBadRequestWithoutStoreCall()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Actor(StaffRole.Superuser), Token, staffDirectory: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.PutAsJsonAsync($"/api/catalogues/users/{StaffApiHost.Staff.Value}/profile",
            new { firstName = (string?)null, lastName = (string?)null, participatesInScheduling = false, isListedOnLanding = false, contacts = new object?[] { null } }, Token);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Null(store.UpdatedProfile);
    }

    [Fact]
    public async Task UpdateProfile_MissingParticipationValue_ReturnsBadRequestWithoutStoreCall()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Actor(StaffRole.Superuser), Token, staffDirectory: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.PutAsJsonAsync($"/api/catalogues/users/{StaffApiHost.Staff.Value}/profile",
            new { firstName = "Ada", lastName = "Lovelace", contacts = Array.Empty<object>() }, Token);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Null(store.UpdatedProfile);
    }

    private static Actor.Staff Actor(StaffRole role) => new(StaffApiHost.Staff, role, InitialPermissionPolicies.ForRole(role));

    private sealed class Store : IStaffDirectoryStore
    {
        internal int Reads;
        internal IReadOnlyList<StaffDirectoryEntry> Entries { get; init; } = [];
        internal StaffDirectoryEntry? OwnEntry { get; init; }
        internal IReadOnlyList<ContactKindEntry> ContactKinds { get; init; } = [];
        internal StaffProfileValues? UpdatedProfile { get; private set; }
        internal Guid? UpdatedTarget { get; private set; }
        internal StaffProfileValues? OwnUpdatedProfile { get; private set; }
        internal StaffId? OwnProfileUpdatedFor { get; private set; }
        internal StaffId? OwnProfileReadFor { get; private set; }
        internal int ContactKindReads;

        public Task<IReadOnlyList<StaffDirectoryEntry>> ReadAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Reads++;
            return Task.FromResult(Entries);
        }

        public Task<StaffDirectoryEntry?> ReadOwnAsync(StaffId staffId, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            OwnProfileReadFor = staffId;
            return Task.FromResult(OwnEntry);
        }

        public Task<IReadOnlyList<ContactKindEntry>> ReadOwnContactKindsAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            ContactKindReads++;
            return Task.FromResult(ContactKinds);
        }

        public Task<CSharpFunctionalExtensions.UnitResult<ErrorList>> UpdateProfileAsync(
            StaffId authorId, StaffId staffId, StaffProfileValues values, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            UpdatedProfile = values;
            UpdatedTarget = staffId.Value;
            return Task.FromResult(CSharpFunctionalExtensions.UnitResult.Success<ErrorList>());
        }

        public Task<CSharpFunctionalExtensions.UnitResult<ErrorList>> UpdateOwnProfileAsync(
            StaffId staffId, StaffProfileValues values, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            OwnUpdatedProfile = values;
            OwnProfileUpdatedFor = staffId;
            return Task.FromResult(CSharpFunctionalExtensions.UnitResult.Success<ErrorList>());
        }
    }
}
