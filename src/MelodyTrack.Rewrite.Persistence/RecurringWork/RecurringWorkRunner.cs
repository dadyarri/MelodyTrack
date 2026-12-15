using System.Data;

namespace MelodyTrack.Rewrite.Persistence.RecurringWork;

/// <summary>Serializes batches per work key and commits each batch with its cursor.</summary>
/// <param name="database">Database shared by the handler and the cursor store.</param>
public sealed class RecurringWorkRunner(Database database)
{
    /// <summary>Runs bounded batches until the handler reports that no work remains.</summary>
    public async Task RunAsync(
        string workKey,
        IRecurringWorkHandler handler,
        int batchSize,
        int maxBatches,
        CancellationToken cancellationToken)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(workKey);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(batchSize);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(maxBatches);

        for (var batch = 0; batch < maxBatches; batch++)
        {
            await using var transaction = await database.BeginTransactionAsync(cancellationToken);
            await transaction.Query("""
                INSERT INTO public.recurring_work_positions (work_key)
                VALUES (@workKey)
                ON CONFLICT (work_key) DO NOTHING
                """)
                .WithParameter("workKey", workKey)
                .ExecuteAsync(cancellationToken);

            var cursor = await transaction.Query("""
                SELECT cursor
                FROM public.recurring_work_positions
                WHERE work_key = @workKey
                FOR UPDATE
                """)
                .WithParameter("workKey", workKey)
                .GetSingleAsync<string?>(cancellationToken);

            var result = await handler.ProcessBatchAsync(transaction, cursor, batchSize, cancellationToken);
            if (result.HasMore && string.Equals(result.Cursor, cursor, StringComparison.Ordinal))
            {
                throw new InvalidOperationException("An unfinished recurring work batch must advance its cursor.");
            }

            await transaction.Query("""
                UPDATE public.recurring_work_positions
                SET cursor = @cursor
                WHERE work_key = @workKey
                """)
                .WithParameter("workKey", workKey)
                .WithParameter("cursor", result.Cursor, DbType.String)
                .ExecuteAsync(cancellationToken);

            await transaction.CommitAsync(cancellationToken);
            if (!result.HasMore)
            {
                return;
            }
        }
    }
}
