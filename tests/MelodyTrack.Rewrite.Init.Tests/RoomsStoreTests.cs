using System.Security.Cryptography;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Catalogues;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class RoomsStoreTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly StaffId Author = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000160"));

    [Fact]
    public Task Create_AuditsWhitelistedFieldsAndReplaysIdempotently() => WithStore(async (store, database) =>
    {
        var roomId = Guid.NewGuid();
        var create = Command("room.create", roomId);

        Assert.True((await store.CreateAsync(create, "Studio A", "private comment 9C0E", Token)).IsSuccess);
        Assert.True((await store.CreateAsync(create, "Studio A", "private comment 9C0E", Token)).IsSuccess);

        var fields = await database.Query("SELECT changed_fields::text FROM public.change_audit_entries WHERE entity_id=@id")
            .WithParameter("id", roomId).GetSingleAsync<string>(Token);
        Assert.Contains("Studio A", fields, StringComparison.Ordinal);
        Assert.Contains("commentChanged", fields, StringComparison.Ordinal);
        Assert.DoesNotContain("private comment 9C0E", fields, StringComparison.Ordinal);
        Assert.Equal(1, await database.Query("SELECT count(*) FROM public.change_audit_entries WHERE entity_id=@id")
            .WithParameter("id", roomId).GetSingleAsync<long>(Token));
        Assert.Equal(1, await database.Query("SELECT count(*) FROM public.catalogue_commands WHERE command_id=@id")
            .WithParameter("id", create.Id).GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task Trigger_RejectsWritesWithoutTransactionLocalContext() => WithStore(async (_, database) =>
    {
        var error = await Assert.ThrowsAsync<PostgresException>(() => database.Query(
            "INSERT INTO public.rooms(id,name) VALUES (@id,'No context')")
            .WithParameter("id", Guid.NewGuid()).ExecuteAsync(Token));

        Assert.Equal("rooms_audit_context_required", error.ConstraintName);
    });

    [Fact]
    public Task TriggerContext_DoesNotLeakAcrossPooledConnections() => WithStore(async (store, database) =>
    {
        var roomId = Guid.NewGuid();
        Assert.True((await store.CreateAsync(Command("room.create", roomId), "Studio A", null, Token)).IsSuccess);

        var error = await Assert.ThrowsAsync<PostgresException>(() => database.Query(
            "UPDATE public.rooms SET name='Renamed without context' WHERE id=@id")
            .WithParameter("id", roomId).ExecuteAsync(Token));

        Assert.Equal("rooms_audit_context_required", error.ConstraintName);
        Assert.Equal("Studio A", await database.Query("SELECT name FROM public.rooms WHERE id=@id")
            .WithParameter("id", roomId).GetSingleAsync<string>(Token));
    });

    [Fact]
    public Task TransactionRollback_RemovesRoomReceiptAndAuditTogether() => WithStore(async (_, database) =>
    {
        var roomId = Guid.NewGuid();
        var commandId = Guid.NewGuid();
        await using var transaction = await database.BeginTransactionAsync(Token);
        await transaction.Query("""
            INSERT INTO public.catalogue_commands(command_id,author_staff_id,operation,target_id,request_fingerprint)
            VALUES (@command,@author,'room.create',@room,@fingerprint)
            """).WithParameter("command", commandId).WithParameter("author", Author.Value)
            .WithParameter("room", roomId).WithParameter("fingerprint", SHA256.HashData("create"u8))
            .ExecuteAsync(Token);
        await transaction.Query("""
            SELECT set_config('melodytrack.audit.actor_type','staff',true),
                   set_config('melodytrack.audit.author_id',@author,true),
                   set_config('melodytrack.audit.system_actor','',true),
                   set_config('melodytrack.audit.command_id',@command,true),
                   set_config('melodytrack.audit.operation','room.create',true),
                   set_config('melodytrack.audit.reason_code','',true)
            """).WithParameter("author", Author.Value.ToString()).WithParameter("command", commandId.ToString())
            .ExecuteAsync(Token);
        await transaction.Query("INSERT INTO public.rooms(id,name) VALUES (@room,'Rolled back')")
            .WithParameter("room", roomId).ExecuteAsync(Token);
        await transaction.RollbackAsync(Token);

        Assert.Equal(0, await database.Query("SELECT count(*) FROM public.rooms WHERE id=@id")
            .WithParameter("id", roomId).GetSingleAsync<long>(Token));
        Assert.Equal(0, await database.Query("SELECT count(*) FROM public.change_audit_entries WHERE entity_id=@id")
            .WithParameter("id", roomId).GetSingleAsync<long>(Token));
        Assert.Equal(0, await database.Query("SELECT count(*) FROM public.catalogue_commands WHERE command_id=@id")
            .WithParameter("id", commandId).GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task NoOpUpdate_StoresReceiptWithoutAuditDiff() => WithStore(async (store, database) =>
    {
        var roomId = Guid.NewGuid();
        Assert.True((await store.CreateAsync(Command("room.create", roomId), "Studio A", null, Token)).IsSuccess);
        var expected = new RoomExpectedState("Studio A", null, false);

        var noOp = await store.UpdateAsync(Command("room.update", roomId), expected, "Studio A", null, Token);

        Assert.True(noOp.IsSuccess);
        Assert.Equal(1, await database.Query("SELECT count(*) FROM public.change_audit_entries WHERE entity_id=@id")
            .WithParameter("id", roomId).GetSingleAsync<long>(Token));
        Assert.Equal(2, await database.Query("SELECT count(*) FROM public.catalogue_commands WHERE target_id=@id")
            .WithParameter("id", roomId).GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task SystemAuditContext_UsesExplicitActorAndWhitelistedReasonWithoutStaffIdentity()
        => WithStore(async (store, database) =>
        {
            var roomId = Guid.NewGuid();
            Assert.True((await store.CreateAsync(Command("room.create", roomId), "Studio A", null, Token)).IsSuccess);
            var commandId = Guid.NewGuid();
            var fingerprint = SHA256.HashData("system update"u8);
            await using var transaction = await database.BeginTransactionAsync(Token);
            await transaction.Query("""
                INSERT INTO public.catalogue_commands(command_id,actor_type,system_actor,reason_code,
                    operation,target_id,request_fingerprint)
                VALUES (@command,'system','background','scheduled_maintenance','room.update',@room,@fingerprint)
                """).WithParameter("command", commandId).WithParameter("room", roomId)
                .WithParameter("fingerprint", fingerprint).ExecuteAsync(Token);
            await AuditContext.SetSystemAsync(transaction, "background", commandId, "room.update",
                "scheduled_maintenance", Token);
            await transaction.Query("UPDATE public.rooms SET comment='not stored in audit' WHERE id=@room")
                .WithParameter("room", roomId).ExecuteAsync(Token);
            await transaction.CommitAsync(Token);

            var audit = await database.Query("""
                SELECT actor_type AS "ActorType", system_actor AS "SystemActor", author_staff_id AS "AuthorId",
                    reason_code AS "ReasonCode", changed_fields::text AS "Fields"
                FROM public.change_audit_entries WHERE command_id=@command
                """).WithParameter("command", commandId).GetSingleAsync<SystemAuditRow>(Token);
            Assert.Equal("system", audit.ActorType);
            Assert.Equal("background", audit.SystemActor);
            Assert.Null(audit.AuthorId);
            Assert.Equal("scheduled_maintenance", audit.ReasonCode);
            Assert.Contains("commentChanged", audit.Fields, StringComparison.Ordinal);
            Assert.DoesNotContain("not stored in audit", audit.Fields, StringComparison.Ordinal);
        });

    [Fact]
    public Task ActiveNames_AreTrimmedAndCaseInsensitive_ArchivedNameCanBeReusedAndRestoredWithRename()
        => WithStore(async (store, database) =>
        {
            var firstId = Guid.NewGuid();
            var secondId = Guid.NewGuid();
            Assert.True((await store.CreateAsync(Command("room.create", firstId), "Studio A", null, Token)).IsSuccess);
            var duplicate = await store.CreateAsync(Command("room.create", secondId), " studio a ", null, Token);
            Assert.True(duplicate.IsFailure);
            Assert.Contains(duplicate.Error.Issues, issue => issue.Error is CatalogueError.DuplicateRoomName);

            var firstState = new RoomExpectedState("Studio A", null, false);
            Assert.True((await store.ArchiveAsync(Command("room.archive", firstId), firstState, Token)).IsSuccess);
            Assert.True((await store.CreateAsync(Command("room.create", secondId), "studio a", null, Token)).IsSuccess);
            var archived = new RoomExpectedState("Studio A", null, true);
            var collision = await store.RestoreAsync(Command("room.restore", firstId), archived, "STUDIO A", null, Token);
            Assert.True(collision.IsFailure);
            Assert.Contains(collision.Error.Issues, issue => issue.Error is CatalogueError.DuplicateRoomName);
            Assert.True(await database.Query("SELECT is_archived FROM public.rooms WHERE id=@id")
                .WithParameter("id", firstId).GetSingleAsync<bool>(Token));

            Assert.True((await store.RestoreAsync(Command("room.restore", firstId), archived, "Studio A 2", null, Token)).IsSuccess);
            Assert.False(await database.Query("SELECT is_archived FROM public.rooms WHERE id=@id")
                .WithParameter("id", firstId).GetSingleAsync<bool>(Token));
        });

    [Fact]
    public Task Delete_UsedRoomConflicts_AndUsageAndIdentityCannotBeRewritten() => WithStore(async (store, database) =>
    {
        var roomId = Guid.NewGuid();
        Assert.True((await store.CreateAsync(Command("room.create", roomId), "Studio A", null, Token)).IsSuccess);
        await database.Query("UPDATE public.rooms SET has_been_used=true WHERE id=@id")
            .WithParameter("id", roomId).ExecuteAsync(Token);
        var delete = await store.DeleteAsync(Command("room.delete", roomId),
            new RoomExpectedState("Studio A", null, false), Token);

        Assert.True(delete.IsFailure);
        Assert.Contains(delete.Error.Issues, issue => issue.Error is ModelError.InvalidState);
        var clearUse = await Assert.ThrowsAsync<PostgresException>(() => database.Query(
            "UPDATE public.rooms SET has_been_used=false WHERE id=@id").WithParameter("id", roomId).ExecuteAsync(Token));
        var changeId = await Assert.ThrowsAsync<PostgresException>(() => database.Query(
            "UPDATE public.rooms SET id=@new WHERE id=@id").WithParameter("new", Guid.NewGuid())
            .WithParameter("id", roomId).ExecuteAsync(Token));
        Assert.Equal("rooms_usage_is_sticky", clearUse.ConstraintName);
        Assert.Equal("rooms_id_immutable", changeId.ConstraintName);
    });

    private async Task WithStore(Func<RoomsStore, Database, Task> scenario)
    {
        var connectionString = await fixture.CreateDatabaseAsync(Token);
        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        var database = new Database(dataSource);
        foreach (var migration in new[]
        {
            "0001_CreateClients.sql", "0003_CreateClientNotesHistory.sql", "0008_CreateStaffPermissions.sql",
            "0019_TrackContactKindUse.sql", "0023_CreateServicesCatalogue.sql", "0026_AddServiceCatalogueCommands.sql",
            "0031_EnableStaffParticipation.sql", "0050_CreateRoomsAndAudit.sql", "0051_CreateNotifications.sql",
            "0052_CreateVacations.sql", "0053_AddVacationNotifications.sql", "0054_CreateWorkingSchedules.sql",
            "0055_AddWorkingScheduleNotifications.sql", "0057_CreateCalendarMeetings.sql",
            "0058_FixCalendarParticipantValidation.sql", "0065_RecordCalendarDeletions.sql"
        })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await database.Query(sql).ExecuteAsync(Token);
        }
        await database.Query("INSERT INTO public.staff_access_state(staff_id,role) VALUES (@author,'superuser')")
            .WithParameter("author", Author.Value).ExecuteAsync(Token);
        await scenario(new RoomsStore(database), database);
    }

    private static RoomCommand Command(string operation, Guid target, Guid? id = null) =>
        new(id ?? Guid.NewGuid(), Author, operation, target,
            SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(operation + target.ToString("N"))));

    private sealed record SystemAuditRow(string ActorType, string SystemActor, Guid? AuthorId,
        string? ReasonCode, string Fields);
}
