using System.Text.Json;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Init;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Finance;
using MelodyTrack.Rewrite.Persistence.Security;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class PaymentAuditTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    [Fact]
    public async Task Read_NewPaymentCommands_ShowsOnlyActualChangesOnce()
    {
        var token = TestContext.Current.CancellationToken;
        var connectionString = await fixture.CreateDatabaseAsync(token);
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(token);
        await MigrationRunner.PrepareAsync(connection, token);
        var migrations = GeneratedMigrations.All;
        foreach (var step in migrations.Where(step => step.Version <= 71))
            await MigrationRunner.ApplyAsync(connection, step, NullLogger.Instance, token);

        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        var database = new Database(dataSource);
        var author = new StaffId(Guid.NewGuid());
        var client = new ClientId(Guid.NewGuid());
        var service = new ServiceId(Guid.NewGuid());
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role) VALUES (@author,'superuser');
            INSERT INTO public.clients(id,first_name,last_name,created_at)
                VALUES (@client,'Test','Client',clock_timestamp());
            INSERT INTO public.services(id,name,duration_minutes,is_consultation)
                VALUES (@service,'Lesson',60,false);
            INSERT INTO public.service_prices(service_id,effective_from,amount)
                VALUES (@service,'2000-01-01T00:00:00Z',10);
            """).WithParameter("author", author.Value).WithParameter("client", client.Value)
            .WithParameter("service", service.Value).ExecuteAsync(token);
        using var protector = new PersonalDataProtector("test",
            new Dictionary<string, string> { ["test"] = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" });
        var actor = (await new StaffPolicyStore(database).ResolveAsync(author, token)).Value;
        var creation = new PaymentCreationService(new PaymentCreationStore(database, protector), TimeProvider.System);
        var values = new NewPaymentValues(service, 1, 10m, DateTimeOffset.UtcNow.AddHours(-1), "private note");
        Assert.True((await creation.CreateAsync(Guid.NewGuid(), client, values, actor, token)).IsSuccess);

        foreach (var step in migrations.Where(step => step.Version > 71))
            await MigrationRunner.ApplyAsync(connection, step, NullLogger.Instance, token);

        var paymentId = Guid.NewGuid();
        var created = await creation.CreateAsync(paymentId, client, values, actor, token);
        Assert.True(created.IsSuccess);
        Assert.True((await creation.CreateAsync(paymentId, client, values, actor, token)).IsSuccess);
        var maintenance = new PaymentMaintenanceStore(database, protector);
        var correction = new PaymentCorrection(client.Value, service.Value, 1, created.Value.PaidAt, "another note", null);
        var correctionId = Guid.NewGuid();
        var corrected = await maintenance.CorrectAsync(paymentId, correctionId, 1, correction, author, token);
        Assert.True(corrected.IsSuccess);
        Assert.True((await maintenance.CorrectAsync(paymentId, correctionId, 1, correction, author, token)).IsSuccess);
        var unchanged = await maintenance.CorrectAsync(paymentId, Guid.NewGuid(), corrected.Value.Version, correction, author, token);
        Assert.True(unchanged.IsSuccess);
        Assert.True((await maintenance.DeleteAsync(paymentId, Guid.NewGuid(), unchanged.Value.Version, author, token)).IsSuccess);

        var page = await new AuditReadStore(database).ReadAsync(author, new(null, null, "payment", null, 1, 10), token);

        Assert.NotNull(page);
        Assert.Equal(3L, page.Total);
        Assert.Equal(new[] { "payment.deleted", "payment.corrected", "payment.created" },
            page.Entries.Select(entry => entry.Action));
        using var changes = JsonDocument.Parse(page.Entries[1].Changes);
        Assert.True(Assert.Single(changes.RootElement.EnumerateObject()).Value.GetBoolean());
        Assert.True(changes.RootElement.GetProperty("commentChanged").GetBoolean());
        Assert.All(page.Entries, entry =>
        {
            Assert.DoesNotContain("note", entry.Changes);
            Assert.DoesNotContain(client.Value.ToString(), entry.Changes);
        });
    }
}
