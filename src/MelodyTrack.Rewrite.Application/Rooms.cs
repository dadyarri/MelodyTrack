using System.Security.Cryptography;
using System.Text.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Application;

/// <summary>A room catalogue item and its usage/archive state.</summary>
public sealed record RoomEntry(Guid Id, string Name, string? Comment, bool IsUsed, bool IsArchived)
{
    /// <summary>Prevents free-form comments from appearing in diagnostics.</summary>
    public override string ToString() => nameof(RoomEntry);
}

/// <summary>Command receipt data for an idempotent room catalogue mutation.</summary>
public sealed record RoomCommand(Guid Id, StaffId AuthorId, string Operation, Guid TargetId, byte[] Fingerprint)
{
    /// <summary>Prevents command data from appearing in diagnostics.</summary>
    public override string ToString() => nameof(RoomCommand);
}

/// <summary>Optimistic state supplied for room mutation commands.</summary>
public sealed record RoomExpectedState(string? Name, string? Comment, bool IsArchived)
{
    /// <summary>Prevents free-form comments from appearing in diagnostics.</summary>
    public override string ToString() => nameof(RoomExpectedState);
}

/// <summary>Persistence operations for rooms.</summary>
public interface IRoomsStore
{
    Task<IReadOnlyList<RoomEntry>> ReadAsync(CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> CreateAsync(RoomCommand command, string? name, string? comment, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> UpdateAsync(RoomCommand command, RoomExpectedState expected, string? name, string? comment, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> DeleteAsync(RoomCommand command, RoomExpectedState expected, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> ArchiveAsync(RoomCommand command, RoomExpectedState expected, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> RestoreAsync(RoomCommand command, RoomExpectedState expected, string? name, string? comment, CancellationToken cancellationToken);
}

/// <summary>Authorizes and coordinates room catalogue operations.</summary>
public sealed class RoomsService(IRoomsStore store)
{
    public async Task<Result<IReadOnlyList<RoomEntry>, OperationError>> ReadAsync(Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!CanManage(actor)) return new OperationError.Forbidden();
        return Result.Success<IReadOnlyList<RoomEntry>, OperationError>(await store.ReadAsync(cancellationToken));
    }

    public Task<UnitResult<OperationError>> CreateAsync(Guid commandId, Guid id, string? name, string? comment,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "room.create", new { name, comment }, actor,
            command => store.CreateAsync(command, name, comment, cancellationToken), cancellationToken);

    public Task<UnitResult<OperationError>> UpdateAsync(Guid commandId, Guid id, RoomExpectedState? expected,
        string? name, string? comment, Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "room.update", new { expected, name, comment }, actor, async command =>
        {
            if (expected is null) return UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidValue(), "expected"));
            return await store.UpdateAsync(command, expected, name, comment, cancellationToken);
        }, cancellationToken);

    public Task<UnitResult<OperationError>> DeleteAsync(Guid commandId, Guid id, RoomExpectedState? expected,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "room.delete", new { expected }, actor, async command =>
        {
            if (expected is null) return UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidValue(), "expected"));
            return await store.DeleteAsync(command, expected, cancellationToken);
        }, cancellationToken);

    public Task<UnitResult<OperationError>> ArchiveAsync(Guid commandId, Guid id, RoomExpectedState? expected,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "room.archive", new { expected }, actor, async command =>
        {
            if (expected is null || expected.IsArchived)
                return UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidValue(), "expectedIsArchived"));
            return await store.ArchiveAsync(command, expected, cancellationToken);
        }, cancellationToken);

    public Task<UnitResult<OperationError>> RestoreAsync(Guid commandId, Guid id, RoomExpectedState? expected,
        string? name, string? comment, Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "room.restore", new { expected, name, comment }, actor, async command =>
        {
            if (expected is null || !expected.IsArchived)
                return UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidValue(), "expectedIsArchived"));
            return await store.RestoreAsync(command, expected, name, comment, cancellationToken);
        }, cancellationToken);

    private async Task<UnitResult<OperationError>> MutateAsync<TRequest>(Guid commandId, Guid id, string operation,
        TRequest request, Actor actor, Func<RoomCommand, Task<UnitResult<ErrorList>>> mutation,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!CanManage(actor)) return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (commandId == Guid.Empty || id == Guid.Empty)
            return UnitResult.Failure<OperationError>(new OperationError.Validation(ErrorList.Single(new IdentifierError.Empty())));
        var staff = (Actor.Staff)actor;
        var fingerprint = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new { operation, id, request }));
        var result = await mutation(new RoomCommand(commandId, staff.Id, operation, id, fingerprint));
        if (result.IsSuccess) return UnitResult.Success<OperationError>();
        if (result.Error.Issues.Any(issue => issue.Error is ModelError.Forbidden))
            return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (result.Error.Issues.Any(issue => issue.Error is ModelError.NotFound))
            return UnitResult.Failure<OperationError>(new OperationError.NotFound());
        if (result.Error.Issues.Any(issue => issue.Error is ModelError.InvalidState or ModelError.Duplicate
            or CatalogueError.DuplicateRoomName))
            return UnitResult.Failure<OperationError>(new OperationError.Conflict(result.Error));
        return UnitResult.Failure<OperationError>(new OperationError.Validation(result.Error));
    }

    private static bool CanManage(Actor actor) => actor.Validate().IsSuccess
        && actor.HasPermission(StaffPermission.CataloguesManage);
}
