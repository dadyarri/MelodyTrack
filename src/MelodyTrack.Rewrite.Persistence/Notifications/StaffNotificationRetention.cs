using MelodyTrack.Rewrite.Persistence.RecurringWork;

namespace MelodyTrack.Rewrite.Persistence.Notifications;

/// <summary>Removes old read entries outside each employee's twenty newest read notifications.</summary>
public sealed class StaffNotificationRetention : IRecurringWorkHandler
{
    /// <inheritdoc/>
    public async Task<RecurringWorkBatch> ProcessBatchAsync(DatabaseTransaction transaction, string? cursor,
        int batchSize, CancellationToken cancellationToken)
    {
        var deleted = await transaction.Query("""
            WITH candidates AS (
                SELECT old.id
                FROM public.notifications old
                WHERE old.recipient_type = 'staff'
                    AND old.read_at < now() - interval '2160 hours'
                    AND EXISTS (
                        SELECT 1
                        FROM public.notifications newer
                        WHERE newer.recipient_type = 'staff'
                            AND newer.recipient_staff_id = old.recipient_staff_id
                            AND newer.read_at IS NOT NULL
                            AND (newer.created_at, newer.id) > (old.created_at, old.id)
                        ORDER BY newer.created_at DESC, newer.id DESC
                        LIMIT 1 OFFSET 19
                    )
                ORDER BY old.read_at, old.id
                LIMIT @batchSize
            )
            DELETE FROM public.notifications notification
            USING candidates WHERE notification.id = candidates.id
            RETURNING notification.id
            """).WithParameter("batchSize", batchSize).GetAllAsync<Guid>(cancellationToken);

        // Deletion advances the next query. A deleted ID records progress for the recurring runner.
        return deleted.Count == batchSize
            ? new RecurringWorkBatch(deleted[0].ToString(), true)
            : new RecurringWorkBatch(null, false);
    }
}
