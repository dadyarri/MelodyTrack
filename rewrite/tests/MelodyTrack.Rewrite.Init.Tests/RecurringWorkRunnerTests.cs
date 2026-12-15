using System.Globalization;
using MelodyTrack.Rewrite.Init;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.RecurringWork;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class RecurringWorkRunnerTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    [Fact]
    public async Task Run_FailureInSecondBatch_ResumesAfterLastCommittedBatch()
    {
        var token = TestContext.Current.CancellationToken;
        var connectionString = await fixture.CreateDatabaseAsync(token);
        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        await using var connection = await dataSource.OpenConnectionAsync(token);
        await MigrationRunner.PrepareAsync(connection, token);
        foreach (var migration in GeneratedMigrations.All)
        {
            await MigrationRunner.ApplyAsync(connection, migration, NullLogger.Instance, token);
        }

        var database = new Database(dataSource);
        await database.Query("CREATE TABLE public.processed_items (id integer PRIMARY KEY)").ExecuteAsync(token);

        var runner = new RecurringWorkRunner(database);
        await Assert.ThrowsAsync<BatchFailure>(() => runner.RunAsync(
            "test-work", new Handler(failAt: 2), batchSize: 1, maxBatches: 3, token));
        Assert.Equal(new[] { 1 }, await database.Query("SELECT id FROM public.processed_items ORDER BY id")
            .GetAllAsync<int>(token));

        var restartedRunner = new RecurringWorkRunner(new Database(dataSource));
        await restartedRunner.RunAsync("test-work", new Handler(), batchSize: 1, maxBatches: 1, token);
        Assert.Equal(new[] { 1, 2 }, await database.Query("SELECT id FROM public.processed_items ORDER BY id")
            .GetAllAsync<int>(token));

        await restartedRunner.RunAsync("test-work", new Handler(), batchSize: 1, maxBatches: 3, token);
        Assert.Equal(new[] { 1, 2, 3 }, await database.Query("SELECT id FROM public.processed_items ORDER BY id")
            .GetAllAsync<int>(token));
    }

    private sealed class Handler(int? failAt = null) : IRecurringWorkHandler
    {
        public async Task<RecurringWorkBatch> ProcessBatchAsync(
            DatabaseTransaction transaction,
            string? cursor,
            int batchSize,
            CancellationToken cancellationToken)
        {
            Assert.Equal(1, batchSize);
            var next = cursor is null ? 1 : int.Parse(cursor, CultureInfo.InvariantCulture) + 1;
            await transaction.Query("INSERT INTO public.processed_items (id) VALUES (@id)")
                .WithParameter("id", next)
                .ExecuteAsync(cancellationToken);
            if (next == failAt)
            {
                throw new BatchFailure();
            }

            return new RecurringWorkBatch(next.ToString(CultureInfo.InvariantCulture), next < 3);
        }
    }

    private sealed class BatchFailure : Exception;
}
