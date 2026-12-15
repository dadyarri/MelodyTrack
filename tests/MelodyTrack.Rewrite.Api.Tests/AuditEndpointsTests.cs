using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using MelodyTrack.Rewrite.Api;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using Xunit;

namespace MelodyTrack.Rewrite.Api.Tests;

public sealed class AuditEndpointsTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Read_UsesMoscowDatesAndReturnsReadableChanges()
    {
        var store = new AuditReader();
        await using var host = await StaffApiHost.StartAsync(ActorFor(StaffRole.Superuser), Token, audit: store);
        using var request = Authorized("/api/audit?from=2026-12-14&to=2026-12-14&module=room&action=room.update&page=2&pageSize=10");
        using var response = await host.Client.SendAsync(request, Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl!.NoStore);
        Assert.Equal(new(new DateTimeOffset(2026, 12, 13, 21, 0, 0, TimeSpan.Zero),
            new DateTimeOffset(2026, 12, 14, 21, 0, 0, TimeSpan.Zero), "room", "room.update", 2, 10), store.Query);
        var result = await response.Content.ReadFromJsonAsync<AuditPageResponse>(Token);
        Assert.NotNull(result);
        var entry = Assert.Single(result.Items);
        Assert.Equal("Помещения", entry.Module);
        Assert.Equal("Изменение помещения", entry.Action);
        Assert.Contains(entry.Details, detail => detail is { Label: "Название помещения", Before: "Зал", After: "Класс" });
        Assert.Contains(entry.Details, detail => detail is { Label: "Комментарий", Value: "Изменён" });
        Assert.DoesNotContain(entry.Details, detail => detail.Label.Contains("Идентификатор", StringComparison.Ordinal));
        Assert.DoesNotContain("private-value", await response.Content.ReadAsStringAsync(Token));
    }

    [Fact]
    public async Task AppointmentDetails_ShowNamedAssignmentsAndResultTransitions()
    {
        const string technicalId = "9cb6414a-6eee-4d2f-974d-56a5e5e4ed1c";
        AuditReadEntry editRow = new(11, "appointment", "appointment.edit",
            DateTimeOffset.UnixEpoch, "Анна", null, null,
            $$$"""{"roomId":{"before":"{{{technicalId}}}","after":null},"staffId":{"before":"{{{technicalId}}}","after":"4fc17b25-696f-4687-beef-f14f81e0cb61"}}""",
            """{"roomId.before":"Большой зал","staffId.before":"Ольга","staffId.after":"Анна"}""");
        AuditReadEntry resultRow = new(12, "appointment", "appointment.result_retracted",
            DateTimeOffset.UnixEpoch, "Анна", null, null,
            """{"status":{"before":"completed","after":"scheduled"},"amount":{"before":650,"after":0}}""",
            ParticipantName: "Ольга Смирнова");
        AuditReadEntry migratedEdit = new(13, "appointment", "appointment.edit",
            DateTimeOffset.UnixEpoch, "Анна", null, null,
            $$$"""
            {"roomId":{"before":null,"after":null},
             "staffId":{"before":"{{{technicalId}}}","after":"{{{technicalId}}}"},
             "startsAt":{"before":"2026-12-14T10:00:00Z","after":"2026-12-16T07:00:00Z"}}
            """);
        await using var host = await StaffApiHost.StartAsync(ActorFor(StaffRole.Superuser), Token,
            audit: new AuditReader([editRow, resultRow, migratedEdit]));
        using var request = Authorized("/api/audit");
        using var response = await host.Client.SendAsync(request, Token);
        response.EnsureSuccessStatusCode();
        var page = await response.Content.ReadFromJsonAsync<AuditPageResponse>(Token);
        Assert.NotNull(page);
        var edit = page.Items[0];
        Assert.Contains(edit.Details, detail => detail is { Label: "Помещение", Before: "Большой зал", After: "Не назначено" });
        Assert.Contains(edit.Details, detail => detail is { Label: "Преподаватель", Before: "Ольга", After: "Анна" });
        Assert.DoesNotContain(edit.Details, detail => detail.Before == technicalId || detail.After == technicalId);

        var result = page.Items[1];
        Assert.Contains(result.Details, detail => detail is { Label: "Участник", Value: "Ольга Смирнова" });
        Assert.Contains(result.Details, detail => detail is { Label: "Статус участника", Before: "Завершено", After: "Запланировано" });
        Assert.Contains(result.Details, detail => detail is { Label: "Сумма списания", Before: "650,00 ₽", After: "0,00 ₽" });
        Assert.Equal(
            new AuditDetail("Начало занятия", "14.12.2026 13:00", "16.12.2026 10:00", null),
            Assert.Single(page.Items[2].Details));
    }

    [Fact]
    public async Task Read_AdministratorCannotReadAudit()
    {
        var store = new AuditReader();
        await using var host = await StaffApiHost.StartAsync(ActorFor(StaffRole.Administrator), Token, audit: store);
        using var request = Authorized("/api/audit");
        using var response = await host.Client.SendAsync(request, Token);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Null(store.Query);
    }

    private static Actor.Staff ActorFor(StaffRole role) => new(StaffApiHost.Staff, role, InitialPermissionPolicies.ForRole(role));

    private static HttpRequestMessage Authorized(string path) => new(HttpMethod.Get, path)
    {
        Headers = { Authorization = new AuthenticationHeaderValue("Bearer", StaffApiHost.BearerToken) },
    };

    private sealed class AuditReader(IReadOnlyList<AuditReadEntry>? rows = null) : IAuditReadStore
    {
        public AuditQuery? Query { get; private set; }

        public Task<AuditPage?> ReadAsync(StaffId reader, AuditQuery query, CancellationToken cancellationToken)
        {
            Query = query;
            return Task.FromResult<AuditPage?>(new(rows ?? [
                new(11, "room", "room.update", DateTimeOffset.UnixEpoch, "Анна", null, null, """
                    {"name":{"before":"Зал","after":"Класс"},"commentChanged":true,"private":{"after":"private-value"}}
                    """),
            ], 11));
        }
    }
}
