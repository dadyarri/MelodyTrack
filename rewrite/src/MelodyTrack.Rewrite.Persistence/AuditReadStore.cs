using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;

namespace MelodyTrack.Rewrite.Persistence;

/// <summary>Reads the journal while holding a lock on the reader's current access state.</summary>
/// <param name="database">Database containing staff access state and audit entries.</param>
public sealed class AuditReadStore(Database database) : IAuditReadStore
{
    /// <inheritdoc />
    public async Task<AuditPage?> ReadAsync(StaffId reader, AuditQuery query, CancellationToken cancellationToken)
    {
        await using var transaction = await database.BeginTransactionAsync(cancellationToken);
        var authorized = await transaction.Query("""
            SELECT true FROM public.staff_access_state
            WHERE staff_id=@id AND role='superuser' AND NOT is_blocked AND NOT is_archived
            FOR SHARE
            """).WithParameter("id", reader.Value).GetSingleOrDefaultAsync<bool>(cancellationToken);
        if (!authorized) return null;

        const string filter = """
            WHERE (CAST(@from AS timestamptz) IS NULL OR a.recorded_at >= @from)
              AND (CAST(@until AS timestamptz) IS NULL OR a.recorded_at < @until)
              AND (CAST(@module AS text) IS NULL OR a.entity_type = @module)
              AND (CAST(@action AS text) IS NULL OR a.operation = @action)
            """;
        DatabaseQuery Bind(string sql) => transaction.Query(sql)
            .WithParameter("from", query.From?.UtcDateTime).WithParameter("until", query.Until?.UtcDateTime)
            .WithParameter("module", query.Module).WithParameter("action", query.Action);

        var total = await Bind("SELECT count(*) FROM public.change_audit_entries a " + filter)
            .GetSingleAsync<long>(cancellationToken);
        var entries = await Bind("""
            SELECT a.id AS "Id", a.entity_type AS "Module", a.operation AS "Action", a.recorded_at AS "RecordedAt",
                coalesce(nullif(trim(concat_ws(' ', author.first_name, author.last_name)), ''),
                    author_credential.login) AS "AuthorName",
                a.system_actor AS "SystemActor", a.reason_code AS "Reason", a.changed_fields::text AS "Changes",
                assignment.names::text AS "AssignmentNames",
                nullif(trim(concat_ws(' ', client.first_name, client.last_name)), '') AS "ParticipantName",
                coalesce(nullif(trim(concat_ws(' ', target.first_name, target.last_name)), ''),
                    target_credential.login) AS "TargetStaffName",
                skip.reason_code AS "SeriesSkipReasonCode"
            FROM (
                SELECT a.* FROM public.change_audit_entries a

            """ + filter + """

                ORDER BY a.recorded_at DESC, a.id DESC
                LIMIT @limit OFFSET @offset
            ) a
            LEFT JOIN public.staff_access_state author ON author.staff_id=a.author_staff_id
            LEFT JOIN public.staff_credentials author_credential ON author_credential.staff_id=author.staff_id
            LEFT JOIN public.clients client ON client.id=a.client_id
            LEFT JOIN public.staff_access_state target ON target.staff_id=a.entity_id
                AND (a.entity_type IN ('staff','working_schedule')
                    OR (a.entity_type='policy' AND NOT (a.changed_fields ? 'targetRole'))
                    OR (a.entity_type='access' AND starts_with(a.operation,'access.staff_')
                        AND a.operation <> 'access.staff_InvitationCreated'))
            LEFT JOIN public.staff_credentials target_credential ON target_credential.staff_id=target.staff_id
            LEFT JOIN public.calendar_series_skips skip ON a.operation='appointment.series_skipped'
                AND skip.series_id=a.entity_id
                AND skip.series_sequence_number=(a.changed_fields #>> '{seriesSequenceNumber,after}')::bigint
            LEFT JOIN LATERAL (
                SELECT jsonb_object_agg(field.name || '.' || side.name,
                    coalesce(room.name, service.name, category.name, source.name,
                        nullif(trim(concat_ws(' ', staff.first_name, staff.last_name)), ''),
                        staff_credential.login))
                    AS names
                FROM (VALUES ('roomId'), ('staffId'), ('serviceId'), ('sourceServiceId'), ('targetServiceId'),
                    ('categoryId'), ('sourceId')) field(name)
                CROSS JOIN (VALUES ('before'), ('after')) side(name)
                CROSS JOIN LATERAL (SELECT (a.changed_fields #>> ARRAY[field.name, side.name])::uuid AS id) reference
                LEFT JOIN public.rooms room ON field.name='roomId' AND room.id=reference.id
                LEFT JOIN public.services service ON field.name IN ('serviceId','sourceServiceId','targetServiceId')
                    AND service.id=reference.id
                LEFT JOIN public.expense_categories category ON field.name='categoryId' AND category.id=reference.id
                LEFT JOIN public.client_sources source ON field.name='sourceId' AND source.id=reference.id
                LEFT JOIN public.staff_access_state staff ON field.name='staffId' AND staff.staff_id=reference.id
                LEFT JOIN public.staff_credentials staff_credential ON staff_credential.staff_id=staff.staff_id
                WHERE reference.id IS NOT NULL
            ) assignment ON true
            ORDER BY a.recorded_at DESC, a.id DESC
            """).WithParameter("limit", query.PageSize).WithParameter("offset", ((long)query.Page - 1) * query.PageSize)
            .GetAllAsync<AuditRow>(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return new(entries.Select(row => new AuditReadEntry(row.Id, row.Module, row.Action,
            new DateTimeOffset(DateTime.SpecifyKind(row.RecordedAt, DateTimeKind.Utc)), row.AuthorName,
            row.SystemActor, row.Reason, row.Changes, row.AssignmentNames, row.ParticipantName, row.TargetStaffName,
            row.SeriesSkipReasonCode)).ToArray(), total);
    }

    private sealed record AuditRow(long Id, string Module, string Action, DateTime RecordedAt,
        string? AuthorName, string? SystemActor, string? Reason, string Changes,
        string? AssignmentNames, string? ParticipantName, string? TargetStaffName, string? SeriesSkipReasonCode);
}
