namespace MelodyTrack.Rewrite.Persistence.RecurringWork;

/// <summary>
/// Selects and processes up to <c>batchSize</c> eligible items in the supplied transaction.
/// The handler owns the cursor format and must use only technical values in it.
/// All effects must use this transaction, including any durable records for later delivery.
/// </summary>
public interface IRecurringWorkHandler
{
    /// <summary>Processes one batch without committing the transaction.</summary>
    Task<RecurringWorkBatch> ProcessBatchAsync(
        DatabaseTransaction transaction,
        string? cursor,
        int batchSize,
        CancellationToken cancellationToken);
}

/// <summary>
/// Cursor to persist for the next batch or scheduled run, and whether to continue
/// in the current run. A null cursor represents the handler's starting position.
/// </summary>
public sealed record RecurringWorkBatch(string? Cursor, bool HasMore);
