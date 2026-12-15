using MelodyTrack.Rewrite.Init;
using MelodyTrack.Rewrite.Persistence;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class StaffSessionAuditTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    [Fact]
    public async Task Migrate_WithHistoricalRefreshes_RemovesOnlyRefreshesFromCommonJournal()
    {
        var token = TestContext.Current.CancellationToken;
        var connectionString = await fixture.CreateDatabaseAsync(token);
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(token);
        await MigrationRunner.PrepareAsync(connection, token);
        foreach (var step in GeneratedMigrations.All.Where(step => step.Version < 76))
            await MigrationRunner.ApplyAsync(connection, step, NullLogger.Instance, token);

        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        var database = new Database(dataSource);
        var staff = Guid.NewGuid();
        await database.Query("INSERT INTO public.staff_access_state(staff_id,role) VALUES (@staff,'superuser')")
            .WithParameter("staff", staff).ExecuteAsync(token);

        Task RecordAsync(string operation) => database.Query("""
            INSERT INTO public.staff_security_events(id,author_staff_id,target_staff_id,operation,occurred_at)
            VALUES (@id,@staff,@staff,@operation,clock_timestamp())
            """).WithParameter("id", Guid.NewGuid()).WithParameter("staff", staff)
            .WithParameter("operation", operation).ExecuteAsync(token);
        Task<IReadOnlyList<string>> ReadJournalAsync() => database.Query("""
            SELECT operation FROM public.change_audit_entries WHERE entity_type='access' AND entity_id=@staff ORDER BY id
            """).WithParameter("staff", staff).GetAllAsync<string>(token);

        await RecordAsync("SessionStarted");
        await RecordAsync("SessionRefreshed");
        Assert.Equal(["access.staff_SessionStarted", "access.staff_SessionRefreshed"], await ReadJournalAsync());

        await MigrationRunner.ApplyAsync(connection, GeneratedMigrations.All.Single(step => step.Version == 76),
            NullLogger.Instance, token);
        Assert.Equal(["access.staff_SessionStarted"], await ReadJournalAsync());

        await RecordAsync("SessionRefreshed");
        await RecordAsync("SessionResumed");
        Assert.Equal(["access.staff_SessionStarted", "access.staff_SessionResumed"], await ReadJournalAsync());
    }
}
