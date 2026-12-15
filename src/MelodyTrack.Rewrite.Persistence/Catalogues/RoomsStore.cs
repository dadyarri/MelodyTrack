using System.Security.Cryptography;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using Npgsql;

namespace MelodyTrack.Rewrite.Persistence.Catalogues;

/// <summary>Persists rooms, idempotent command receipts, and trigger-backed audit entries.</summary>
public sealed class RoomsStore(Database database) : IRoomsStore
{
    /// <summary>Reads active and archived rooms with their usage state.</summary>
    public async Task<IReadOnlyList<RoomEntry>> ReadAsync(CancellationToken cancellationToken) =>
        await database.Query("""
            SELECT id AS "Id", name AS "Name", comment AS "Comment",
                has_been_used AS "IsUsed", is_archived AS "IsArchived"
            FROM public.rooms ORDER BY is_archived, name, id
            """).GetAllAsync<RoomEntry>(cancellationToken);

    /// <summary>Creates a room with its command receipt and trigger audit in one transaction.</summary>
    public async Task<UnitResult<ErrorList>> CreateAsync(RoomCommand command, string? name, string? comment,
        CancellationToken cancellationToken)
    {
        var room = RoomRules.Create(new RoomId(command.TargetId), name, comment);
        if (room.IsFailure) return room.Error;
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();
        await SchedulingLocks.AcquireAsync(tx, [("room", command.TargetId)], cancellationToken);
        await LockTargetAsync(tx, command.TargetId, cancellationToken);
        var exists = await tx.Query("SELECT EXISTS(SELECT 1 FROM public.rooms WHERE id=@id)")
            .WithParameter("id", command.TargetId).GetSingleAsync<bool>(cancellationToken);
        if (exists) return Conflict();
        await SaveCommandAsync(tx, command, cancellationToken);
        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        try
        {
            await tx.Query("INSERT INTO public.rooms(id,name,comment) VALUES (@id,@name,@comment)")
                .WithParameter("id", command.TargetId).WithParameter("name", room.Value.Name)
                .WithParameter("comment", room.Value.Comment).ExecuteAsync(cancellationToken);
        }
        catch (PostgresException exception) when (exception.SqlState == PostgresErrorCodes.UniqueViolation
            && exception.ConstraintName == "rooms_active_name_unique")
        {
            return DuplicateName();
        }
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <summary>Updates metadata if the expected state still matches.</summary>
    public async Task<UnitResult<ErrorList>> UpdateAsync(RoomCommand command, RoomExpectedState expected,
        string? name, string? comment, CancellationToken cancellationToken)
    {
        var changed = RoomRules.Create(new RoomId(command.TargetId), name, comment);
        if (changed.IsFailure) return changed.Error;
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();
        await SchedulingLocks.AcquireAsync(tx, [("room", command.TargetId)], cancellationToken);
        var current = await ReadStateAsync(tx, command.TargetId, cancellationToken);
        if (current is null) return NotFound();
        if (!Matches(current, expected)) return Conflict();
        var domain = RoomRules.Create(new RoomId(command.TargetId), current.Name, current.Comment).Value;
        if (current.IsArchived) domain = domain.Archive();
        var updated = domain.UpdateMetadata(name, comment);
        if (updated.IsFailure) return updated.Error;
        await SaveCommandAsync(tx, command, cancellationToken);
        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        try
        {
            await UpdateRowAsync(tx, command.TargetId, updated.Value.Name, updated.Value.Comment,
                current.IsArchived, cancellationToken);
        }
        catch (PostgresException exception) when (IsDuplicateName(exception)) { return DuplicateName(); }
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <summary>Deletes a never-used room while retaining its audit history.</summary>
    public async Task<UnitResult<ErrorList>> DeleteAsync(RoomCommand command, RoomExpectedState expected,
        CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();
        await SchedulingLocks.AcquireAsync(tx, [("room", command.TargetId)], cancellationToken);
        var current = await ReadStateAsync(tx, command.TargetId, cancellationToken);
        if (current is null) return NotFound();
        if (!Matches(current, expected)) return Conflict();
        if (current.IsUsed) return UnitResult.Failure(ErrorList.Single(new ModelError.InvalidState(), "isUsed"));
        await SaveCommandAsync(tx, command, cancellationToken);
        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        try
        {
            await tx.Query("DELETE FROM public.rooms WHERE id=@id")
                .WithParameter("id", command.TargetId).ExecuteAsync(cancellationToken);
        }
        catch (PostgresException exception) when (exception.SqlState == PostgresErrorCodes.ForeignKeyViolation)
        {
            return UnitResult.Failure(ErrorList.Single(new ModelError.InvalidState(), "isUsed"));
        }
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <summary>Archives a room if the expected active state still matches.</summary>
    public Task<UnitResult<ErrorList>> ArchiveAsync(RoomCommand command, RoomExpectedState expected,
        CancellationToken cancellationToken) => SetArchivedAsync(command, expected, true, cancellationToken);

    /// <summary>Restores a room and optionally changes its metadata atomically.</summary>
    public Task<UnitResult<ErrorList>> RestoreAsync(RoomCommand command, RoomExpectedState expected,
        string? name, string? comment, CancellationToken cancellationToken) =>
        SetArchivedAsync(command, expected, false, cancellationToken, name, comment);

    private async Task<UnitResult<ErrorList>> SetArchivedAsync(RoomCommand command, RoomExpectedState expected,
        bool archived, CancellationToken cancellationToken, string? name = null, string? comment = null)
    {
        var changed = RoomRules.Create(new RoomId(command.TargetId), archived ? expected.Name : name,
            archived ? expected.Comment : comment);
        if (changed.IsFailure) return changed.Error;
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();
        await SchedulingLocks.AcquireAsync(tx, [("room", command.TargetId)], cancellationToken);
        var current = await ReadStateAsync(tx, command.TargetId, cancellationToken);
        if (current is null) return NotFound();
        if (!Matches(current, expected) || current.IsArchived == archived) return Conflict();
        await SaveCommandAsync(tx, command, cancellationToken);
        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        if (archived)
        {
            var futureMeetings = await tx.Query("""
                SELECT m.id FROM public.calendar_visible_meetings m
                WHERE m.room_id=@room AND m.starts_at >= clock_timestamp()
                  AND EXISTS (SELECT 1 FROM public.calendar_meeting_participants p
                    WHERE p.meeting_id=m.id AND p.status IN ('scheduled','completed'))
                ORDER BY m.id FOR UPDATE
                """).WithParameter("room", command.TargetId).GetAllAsync<Guid>(cancellationToken);
            if (futureMeetings.Count > 0)
            {
                await tx.Query("""
                    SELECT set_config('melodytrack.calendar.author_id', @author, true),
                           set_config('melodytrack.calendar.command_id', @command, true)
                    """).WithParameter("author", command.AuthorId.Value.ToString("D"))
                    .WithParameter("command", command.Id.ToString("D")).ExecuteAsync(cancellationToken);
                await tx.Query("UPDATE public.calendar_meetings SET room_id=NULL WHERE room_id=@room AND id=ANY(@ids)")
                    .WithParameter("room", command.TargetId).WithParameter("ids", futureMeetings).ExecuteAsync(cancellationToken);
            }
        }
        try
        {
            await UpdateRowAsync(tx, command.TargetId, changed.Value.Name, changed.Value.Comment,
                archived, cancellationToken);
        }
        catch (PostgresException exception) when (IsDuplicateName(exception)) { return DuplicateName(); }
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private static async Task<RoomState?> ReadStateAsync(DatabaseTransaction tx, Guid id,
        CancellationToken cancellationToken) => await tx.Query("""
            SELECT name AS "Name", comment AS "Comment", is_archived AS "IsArchived",
                has_been_used AS "IsUsed"
            FROM public.rooms WHERE id=@id FOR UPDATE
            """).WithParameter("id", id).GetSingleOrDefaultAsync<RoomState>(cancellationToken);

    private static bool Matches(RoomState current, RoomExpectedState expected) =>
        string.Equals(current.Name, expected.Name, StringComparison.Ordinal)
        && string.Equals(current.Comment, expected.Comment, StringComparison.Ordinal)
        && current.IsArchived == expected.IsArchived;

    private static Task UpdateRowAsync(DatabaseTransaction tx, Guid id, string name, string? comment,
        bool archived, CancellationToken cancellationToken) => tx.Query("""
            UPDATE public.rooms SET name=@name, comment=@comment, is_archived=@archived WHERE id=@id
            """).WithParameter("id", id).WithParameter("name", name).WithParameter("comment", comment)
            .WithParameter("archived", archived).ExecuteAsync(cancellationToken);

    private static async Task<Result<bool, ErrorList>> ReplayAsync(DatabaseTransaction tx, RoomCommand command,
        CancellationToken cancellationToken)
    {
        await tx.Query("SELECT pg_advisory_xact_lock(hashtextextended(@key, 0))")
            .WithParameter("key", "catalogue-command:" + command.Id.ToString("N"))
            .ExecuteAsync(cancellationToken);
        var prior = await tx.Query("""
            SELECT author_staff_id AS "AuthorId", operation AS "Operation", target_id AS "TargetId",
                request_fingerprint AS "Fingerprint"
            FROM public.catalogue_commands WHERE command_id=@id
            """).WithParameter("id", command.Id).GetSingleOrDefaultAsync<CommandReceipt>(cancellationToken);
        if (prior is null) return Result.Success<bool, ErrorList>(false);
        if (prior.AuthorId != command.AuthorId.Value || prior.Operation != command.Operation
            || prior.TargetId != command.TargetId
            || !CryptographicOperations.FixedTimeEquals(prior.Fingerprint, command.Fingerprint))
            return ErrorList.Single(new ModelError.InvalidState(), "commandId");
        return Result.Success<bool, ErrorList>(true);
    }

    private static Task SaveCommandAsync(DatabaseTransaction tx, RoomCommand command, CancellationToken cancellationToken) =>
        tx.Query("""
            INSERT INTO public.catalogue_commands(command_id,author_staff_id,operation,target_id,request_fingerprint)
            VALUES (@command,@author,@operation,@target,@fingerprint)
            """).WithParameter("command", command.Id).WithParameter("author", command.AuthorId.Value)
            .WithParameter("operation", command.Operation).WithParameter("target", command.TargetId)
            .WithParameter("fingerprint", command.Fingerprint).ExecuteAsync(cancellationToken);

    private static Task LockTargetAsync(DatabaseTransaction tx, Guid id, CancellationToken cancellationToken) =>
        tx.Query("SELECT pg_advisory_xact_lock(hashtextextended(@key, 0))")
            .WithParameter("key", "catalogue-target:room:" + id.ToString("N"))
            .ExecuteAsync(cancellationToken);

    private static bool IsDuplicateName(PostgresException exception) =>
        exception.SqlState == PostgresErrorCodes.UniqueViolation && exception.ConstraintName == "rooms_active_name_unique";

    private static UnitResult<ErrorList> NotFound() => UnitResult.Failure(ErrorList.Single(new ModelError.NotFound()));
    private static UnitResult<ErrorList> Conflict() => UnitResult.Failure(ErrorList.Single(new ModelError.InvalidState()));
    private static UnitResult<ErrorList> DuplicateName() => UnitResult.Failure(ErrorList.Single(new CatalogueError.DuplicateRoomName(), "name"));
    private sealed record RoomState(string Name, string? Comment, bool IsArchived, bool IsUsed);
    private sealed record CommandReceipt(Guid AuthorId, string Operation, Guid TargetId, byte[] Fingerprint);
}
