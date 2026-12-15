using MelodyTrack.Rewrite.Init;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class PaymentRevisionMigrationTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    [Fact]
    public async Task Apply_ExistingPaymentAuditGuard_AddsRevisionsWithoutReplacingGuard()
    {
        var token = TestContext.Current.CancellationToken;
        var connectionString = await fixture.CreateDatabaseAsync(token);
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(token);
        await MigrationRunner.PrepareAsync(connection, token);
        var migrations = GeneratedMigrations.All.Where(step => step.Version <= 37).ToArray();
        foreach (var step in migrations)
            await MigrationRunner.ApplyAsync(connection, step, NullLogger.Instance, token);

        await using var command = new NpgsqlCommand("""
            SELECT
                EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema='public' AND table_name='payments' AND column_name='is_deleted')
                AND EXISTS (SELECT 1 FROM pg_trigger
                    WHERE tgrelid='public.payments'::regclass AND NOT tgisinternal
                        AND tgfoid='public.keep_payment_audit_immutable()'::regprocedure)
                AND EXISTS (SELECT 1 FROM pg_trigger
                    WHERE tgrelid='public.payment_audit_markers'::regclass AND NOT tgisinternal
                        AND tgfoid='public.keep_payment_audit_marker_immutable()'::regprocedure)
            """, connection);
        Assert.True((bool)(await command.ExecuteScalarAsync(token))!);
        Assert.Empty(await MigrationHistory.GetPendingAsync(connection, migrations, token));
    }
}
