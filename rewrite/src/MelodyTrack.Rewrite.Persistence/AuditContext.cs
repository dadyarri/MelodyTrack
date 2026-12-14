using System.Text.Json;
using MelodyTrack.Rewrite.Domain;

namespace MelodyTrack.Rewrite.Persistence;

/// <summary>Sets the transaction-local identity required by PostgreSQL audit triggers.</summary>
public static class AuditContext
{
    internal static Task SetChangedFieldsAsync(DatabaseTransaction transaction,
        IReadOnlyDictionary<string, object> fields, CancellationToken cancellationToken) => transaction.Query("""
            SELECT set_config('melodytrack.audit.changed_fields', @fields, true)
            """).WithParameter("fields", JsonSerializer.Serialize(fields)).ExecuteAsync(cancellationToken);

    /// <summary>Sets a staff actor and command for the current transaction.</summary>
    public static Task SetStaffAsync(DatabaseTransaction transaction, StaffId authorId, Guid commandId,
        string operation, CancellationToken cancellationToken) => SetAsync(transaction, "staff", authorId.Value,
            null, commandId, operation, null, cancellationToken);

    /// <summary>Sets an explicit Init or background actor for the current transaction.</summary>
    public static Task SetSystemAsync(DatabaseTransaction transaction, string systemActor, Guid commandId,
        string operation, string? reasonCode, CancellationToken cancellationToken)
    {
        if (systemActor is not ("init" or "background")) throw new ArgumentOutOfRangeException(nameof(systemActor));
        if (reasonCode is not (null or "init_migration" or "scheduled_maintenance"))
            throw new ArgumentOutOfRangeException(nameof(reasonCode));
        return SetAsync(transaction, "system", null, systemActor, commandId, operation, reasonCode, cancellationToken);
    }

    private static Task SetAsync(DatabaseTransaction transaction, string actorType, Guid? authorId,
        string? systemActor, Guid commandId, string operation, string? reasonCode,
        CancellationToken cancellationToken) => transaction.Query("""
            SELECT set_config('melodytrack.audit.actor_type', @actor_type, true),
                   set_config('melodytrack.audit.author_id', @author_id, true),
                   set_config('melodytrack.audit.system_actor', @system_actor, true),
                   set_config('melodytrack.audit.command_id', @command, true),
                   set_config('melodytrack.audit.operation', @operation, true),
                   set_config('melodytrack.audit.reason_code', @reason_code, true)
            """).WithParameter("actor_type", actorType)
            .WithParameter("author_id", authorId?.ToString() ?? string.Empty)
            .WithParameter("system_actor", systemActor ?? string.Empty)
            .WithParameter("command", commandId.ToString())
            .WithParameter("operation", operation)
            .WithParameter("reason_code", reasonCode ?? string.Empty)
            .ExecuteAsync(cancellationToken);
}
