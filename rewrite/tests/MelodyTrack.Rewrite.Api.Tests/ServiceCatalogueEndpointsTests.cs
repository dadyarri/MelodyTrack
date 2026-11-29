using System.Collections.Immutable;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Xunit;

namespace MelodyTrack.Rewrite.Api.Tests;

public sealed class ServiceCatalogueEndpointsTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData(775, HttpStatusCode.NoContent)]
    [InlineData(780, HttpStatusCode.BadRequest)]
    public async Task Mutate_DurationLimit_ValidatesCreateAndUpdate(int minutes, HttpStatusCode expected)
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Superuser, Token, services: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);
        using var created = await host.Client.PostAsJsonAsync("/api/catalogues/services",
            new { commandId = Guid.CreateVersion7(), id = Guid.CreateVersion7(), name = "Piano",
                publicName = (string?)null, durationMinutes = minutes, isConsultation = false, initialPrice = 0m }, Token);
        using var updated = await host.Client.PutAsJsonAsync($"/api/catalogues/services/{Guid.CreateVersion7()}",
            new { commandId = Guid.CreateVersion7(), expectedRevision = 1, name = "Piano",
                publicName = (string?)null, durationMinutes = minutes, isConsultation = false }, Token);

        Assert.Equal(expected, created.StatusCode);
        Assert.Equal(expected, updated.StatusCode);
    }

    [Fact]
    public async Task Read_Superuser_ReturnsServiceAndDisablesCaching()
    {
        var serviceId = Guid.Parse("019a2c63-8c00-7000-8000-000000000401");
        var store = new Store
        {
            Entries = [new(serviceId, "Piano", "Piano for children", 60, false, false, 2,
                [new(new DateTimeOffset(2026, 11, 8, 12, 0, 0, TimeSpan.Zero), 1200m)])]
        };
        await using var host = await StaffApiHost.StartAsync(Superuser, Token, services: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.GetAsync("/api/catalogues/services", Token);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Token));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        Assert.Equal(serviceId, document.RootElement[0].GetProperty("id").GetGuid());
        Assert.Equal(1200m, document.RootElement[0].GetProperty("prices")[0].GetProperty("amount").GetDecimal());
        Assert.Equal(1, store.Reads);
        Assert.True(document.RootElement[0].GetProperty("canArchive").GetBoolean());
        Assert.Equal(JsonValueKind.Null, document.RootElement[0].GetProperty("archiveBlockedReason").ValueKind);
    }

    [Fact]
    public async Task Archive_Superuser_PassesVersionToStore()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Superuser, Token, services: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.PostAsJsonAsync($"/api/catalogues/services/{Guid.CreateVersion7()}/archive",
            new { commandId = Guid.CreateVersion7(), expectedRevision = 3 }, Token);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal(1, store.Archives);
        Assert.Equal(3L, store.ArchiveRevision);
    }

    [Fact]
    public async Task Restore_Superuser_PassesVersionToStore()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Superuser, Token, services: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.PostAsJsonAsync($"/api/catalogues/services/{Guid.CreateVersion7()}/restore",
            new { commandId = Guid.CreateVersion7(), expectedRevision = 3 }, Token);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal(1, store.Restores);
        Assert.Equal(3L, store.RestoreRevision);
    }

    [Fact]
    public async Task Restore_AdministratorWithCatalogueGrant_IsForbiddenBeforeWrite()
    {
        var permissions = new StaffPermissions(ImmutableDictionary<StaffPermission, PermissionGrant>.Empty.Add(
            StaffPermission.CataloguesManage, new(true, PermissionDataScope.Available, PermissionTimeScope.Any)));
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(
            new Actor.Staff(StaffApiHost.Staff, StaffRole.Administrator, permissions), Token, services: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.PostAsJsonAsync($"/api/catalogues/services/{Guid.CreateVersion7()}/restore",
            new { commandId = Guid.CreateVersion7(), expectedRevision = 3 }, Token);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal(0, store.Restores);
    }

    [Fact]
    public async Task Create_Superuser_PassesConsultationAndInitialPriceToStore()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Superuser, Token, services: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);
        var serviceId = Guid.Parse("019a2c63-8c00-7000-8000-000000000402");

        using var response = await host.Client.PostAsJsonAsync("/api/catalogues/services", new
        {
            commandId = Guid.Parse("019a2c63-8c00-7000-8000-000000000403"),
            id = serviceId, name = "  Consultation ", publicName = (string?)null,
            durationMinutes = 60, isConsultation = true, initialPrice = 0m
        }, Token);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal(serviceId, store.CreatedId);
        Assert.Equal("Consultation", store.CreatedName);
        Assert.True(store.CreatedConsultation);
        Assert.Equal(0m, store.CreatedPrice);
    }

    [Fact]
    public async Task Read_AdministratorWithCatalogueGrant_IsForbidden()
    {
        var permissions = new StaffPermissions(ImmutableDictionary<StaffPermission, PermissionGrant>.Empty.Add(
            StaffPermission.CataloguesManage, new(true, PermissionDataScope.Available, PermissionTimeScope.Any)));
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(
            new Actor.Staff(StaffApiHost.Staff, StaffRole.Administrator, permissions), Token, services: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.GetAsync("/api/catalogues/services", Token);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal(0, store.Reads);
    }

    [Fact]
    public async Task Create_ConsultationWithNonzeroInitialPrice_IsRejectedBeforeWrite()
    {
        var store = new Store();
        await using var host = await StaffApiHost.StartAsync(Superuser, Token, services: store);
        host.Client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken);

        using var response = await host.Client.PostAsJsonAsync("/api/catalogues/services", new
        {
            commandId = Guid.Parse("019a2c63-8c00-7000-8000-000000000404"),
            id = Guid.Parse("019a2c63-8c00-7000-8000-000000000405"), name = "Consultation",
            publicName = (string?)null, durationMinutes = 60, isConsultation = true, initialPrice = 1m
        }, Token);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Null(store.CreatedId);
    }

    private static Actor.Staff Superuser => new(StaffApiHost.Staff, StaffRole.Superuser,
        InitialPermissionPolicies.ForRole(StaffRole.Superuser));

    private sealed class Store : IServicesCatalogueStore
    {
        internal IReadOnlyList<ServiceCatalogueEntry> Entries { get; init; } = [];
        internal int Reads { get; private set; }
        internal Guid? CreatedId { get; private set; }
        internal string? CreatedName { get; private set; }
        internal decimal? CreatedPrice { get; private set; }
        internal bool CreatedConsultation { get; private set; }
        internal int Restores { get; private set; }
        internal long RestoreRevision { get; private set; }
        internal int Archives { get; private set; }
        internal long ArchiveRevision { get; private set; }

        public Task<UnitResult<ErrorList>> ArchiveAsync(ServiceCatalogueCommand command, long expectedRevision,
            CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Archives++;
            ArchiveRevision = expectedRevision;
            return Task.FromResult(UnitResult.Success<ErrorList>());
        }

        public Task<UnitResult<ErrorList>> RestoreAsync(ServiceCatalogueCommand command, long expectedRevision,
            CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Restores++;
            RestoreRevision = expectedRevision;
            return Task.FromResult(UnitResult.Success<ErrorList>());
        }

        public Task<IReadOnlyList<ServiceCatalogueEntry>> ReadAsync(CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Reads++;
            return Task.FromResult(Entries);
        }

        public Task<UnitResult<ErrorList>> CreateAsync(ServiceCatalogueCommand command, string? name,
            string? publicName, LessonDuration duration, bool isConsultation, ServicePrice initialPrice,
            CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            CreatedId = command.TargetId;
            CreatedName = name;
            CreatedPrice = initialPrice.Amount;
            CreatedConsultation = isConsultation;
            return Task.FromResult(UnitResult.Success<ErrorList>());
        }

        public Task<UnitResult<ErrorList>> UpdateMetadataAsync(ServiceCatalogueCommand command, long expectedRevision,
            string? name, string? publicName, LessonDuration duration, bool? isConsultation,
            CancellationToken cancellationToken) =>
            Task.FromResult(UnitResult.Success<ErrorList>());

        public Task<UnitResult<ErrorList>> SchedulePriceAsync(ServiceCatalogueCommand command, long expectedRevision,
            decimal amount, DateTimeOffset? effectiveFrom, DateTimeOffset now, CancellationToken cancellationToken) =>
            Task.FromResult(UnitResult.Success<ErrorList>());
    }
}
