using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;

namespace MelodyTrack.Rewrite.Persistence.Notifications;

/// <summary>Reads and updates the private notifications addressed to one staff account.</summary>
public sealed class StaffNotificationsStore(Database database) : IStaffNotificationsStore
{
    /// <summary>Reads all unread notifications and the newest twenty read notifications in stable newest-first order.</summary>
    /// <param name="staffId">The authenticated staff account.</param>
    /// <param name="cancellationToken">Cancels the database read.</param>
    /// <returns>Only notifications addressed to the supplied staff account.</returns>
    public async Task<IReadOnlyList<StaffNotificationEntry>> ReadAsync(StaffId staffId,
        CancellationToken cancellationToken)
    {
        var rows = await database.Query("""
            SELECT id AS "Id", event_kind AS "EventKind", subject_id AS "SubjectId",
                related_id AS "RelatedId", previous_start AS "PreviousStart", current_start AS "CurrentStart",
                topic_ids AS "TopicIds", created_at AS "CreatedAt", read_at AS "ReadAt",
                moved_count AS "MovedCount", transferred_count AS "TransferredCount",
                assigned_count AS "AssignedCount", cancelled_count AS "CancelledCount"
            FROM public.notifications
            WHERE recipient_type = 'staff' AND recipient_staff_id = @staffId
                AND (read_at IS NULL OR id IN (
                    SELECT id FROM public.notifications
                    WHERE recipient_type = 'staff' AND recipient_staff_id = @staffId AND read_at IS NOT NULL
                    ORDER BY created_at DESC, id DESC
                    LIMIT 20
                ))
            ORDER BY created_at DESC, id DESC
            """).WithParameter("staffId", staffId.Value).GetAllAsync<NotificationRow>(cancellationToken);
        return rows.Select(row => new StaffNotificationEntry(row.Id, row.EventKind, row.SubjectId, row.RelatedId,
            Utc(row.PreviousStart), Utc(row.CurrentStart), row.TopicIds, Utc(row.CreatedAt), Utc(row.ReadAt),
            row.MovedCount, row.TransferredCount, row.AssignedCount, row.CancelledCount)).ToArray();
    }

    /// <summary>Marks an owned notification read once and treats repeats as success.</summary>
    /// <param name="staffId">The authenticated staff account.</param>
    /// <param name="notificationId">The notification to mark read.</param>
    /// <param name="cancellationToken">Cancels the database transaction.</param>
    /// <returns>Whether the notification belongs to this staff account.</returns>
    public async Task<bool> MarkReadAsync(StaffId staffId, Guid notificationId,
        CancellationToken cancellationToken)
    {
        await using var transaction = await database.BeginTransactionAsync(cancellationToken);
        var updated = await transaction.Query("""
            UPDATE public.notifications SET read_at = clock_timestamp()
            WHERE id = @id AND recipient_type = 'staff' AND recipient_staff_id = @staffId AND read_at IS NULL
            RETURNING id
            """).WithParameter("id", notificationId).WithParameter("staffId", staffId.Value)
            .GetSingleOrDefaultAsync<Guid?>(cancellationToken);
        if (updated is not null)
        {
            await transaction.CommitAsync(cancellationToken);
            return true;
        }

        var exists = await transaction.Query("""
            SELECT EXISTS(SELECT 1 FROM public.notifications
                WHERE id = @id AND recipient_type = 'staff' AND recipient_staff_id = @staffId)
            """).WithParameter("id", notificationId).WithParameter("staffId", staffId.Value)
            .GetSingleAsync<bool>(cancellationToken);
        if (exists) await transaction.CommitAsync(cancellationToken);
        return exists;
    }

    private static DateTimeOffset? Utc(DateTime? value) => value is null ? null : Utc(value.Value);
    private static DateTimeOffset Utc(DateTime value) =>
        new(DateTime.SpecifyKind(value, DateTimeKind.Utc), TimeSpan.Zero);

    // Npgsql exposes uuid[] as System.Array in reader metadata. Property mapping avoids
    // Dapper's constructor-signature matching while retaining the typed Guid[] value.
    private sealed class NotificationRow
    {
        public Guid Id { get; set; }
        public string EventKind { get; set; } = string.Empty;
        public Guid SubjectId { get; set; }
        public Guid? RelatedId { get; set; }
        public DateTime? PreviousStart { get; set; }
        public DateTime? CurrentStart { get; set; }
        public Guid[] TopicIds { get; set; } = [];
        public DateTime CreatedAt { get; set; }
        public DateTime? ReadAt { get; set; }
        public int? MovedCount { get; set; }
        public int? TransferredCount { get; set; }
        public int? AssignedCount { get; set; }
        public int? CancelledCount { get; set; }
    }
}
