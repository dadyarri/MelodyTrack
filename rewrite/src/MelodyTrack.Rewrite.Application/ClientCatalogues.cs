using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace MelodyTrack.Rewrite.Application;

public sealed record ClientSourceEntry(Guid Id, string Name, bool IsUsed);
public sealed record ContactKindEntry(Guid Id, string Name, string Format, bool IsArchived, bool HasBeenUsed);
public sealed record ContactKindExpectedState(string Name, string Format, bool IsArchived);
public sealed record CatalogueCommand(Guid Id, StaffId AuthorId, string Operation, Guid TargetId, byte[] Fingerprint)
{
    public override string ToString() => nameof(CatalogueCommand);
}

public interface IClientCataloguesStore
{
    Task<IReadOnlyList<ClientSourceEntry>> ReadSourcesAsync(CancellationToken cancellationToken);
    Task<IReadOnlyList<ContactKindEntry>> ReadContactKindsAsync(CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> CreateSourceAsync(CatalogueCommand command, string? name, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> RenameSourceAsync(CatalogueCommand command, string? expectedName, string? name, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> DeleteSourceAsync(CatalogueCommand command, string? expectedName, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> CreateContactKindAsync(CatalogueCommand command, string? name, ContactFormat format, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> UpdateContactKindAsync(CatalogueCommand command, ContactKindExpectedState expectedState, string? name, ContactFormat format, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> SetContactKindArchivedAsync(CatalogueCommand command, bool expectedArchived, bool archived, CancellationToken cancellationToken);
    Task<UnitResult<ErrorList>> DeleteContactKindAsync(CatalogueCommand command, ContactKindExpectedState expectedState, CancellationToken cancellationToken);
}

public sealed class ClientCataloguesService(IClientCataloguesStore store)
{
    public Task<Result<IReadOnlyList<ClientSourceEntry>, OperationError>> ReadSourcesAsync(Actor actor, CancellationToken cancellationToken) =>
        ReadAsync(store.ReadSourcesAsync, actor, cancellationToken);

    public Task<Result<IReadOnlyList<ContactKindEntry>, OperationError>> ReadContactKindsAsync(Actor actor, CancellationToken cancellationToken) =>
        ReadAsync(store.ReadContactKindsAsync, actor, cancellationToken);

    public Task<UnitResult<OperationError>> CreateSourceAsync(Guid commandId, Guid id, string? name,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "client-source.create", new { name }, actor,
            command => store.CreateSourceAsync(command, name, cancellationToken), cancellationToken);

    public Task<UnitResult<OperationError>> RenameSourceAsync(Guid commandId, Guid id, string? expectedName, string? name,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "client-source.rename", new { expectedName, name }, actor,
            command => store.RenameSourceAsync(command, expectedName, name, cancellationToken), cancellationToken);

    public Task<UnitResult<OperationError>> DeleteSourceAsync(Guid commandId, Guid id, string? expectedName,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "client-source.delete", new { expectedName }, actor,
            command => store.DeleteSourceAsync(command, expectedName, cancellationToken), cancellationToken);

    public Task<UnitResult<OperationError>> CreateContactKindAsync(Guid commandId, Guid id, string? name, string? format,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "contact-kind.create", new { name, format }, actor, async command =>
        {
            if (!TryFormat(format, out var parsed)) return UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidValue(), "format"));
            return await store.CreateContactKindAsync(command, name, parsed, cancellationToken);
        }, cancellationToken);

    public Task<UnitResult<OperationError>> UpdateContactKindAsync(Guid commandId, Guid id, ContactKindExpectedState? expectedState, string? name, string? format,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "contact-kind.update", new { expectedState, name, format }, actor, async command =>
        {
            if (!ValidExpected(expectedState)) return await InvalidState("expectedState");
            if (!TryFormat(format, out var parsed)) return UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidValue(), "format"));
            return await store.UpdateContactKindAsync(command, expectedState!, name, parsed, cancellationToken);
        }, cancellationToken);

    public Task<UnitResult<OperationError>> SetContactKindArchivedAsync(Guid commandId, Guid id, bool expectedArchived, bool archived,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, archived ? "contact-kind.archive" : "contact-kind.restore", new { expectedArchived, archived }, actor,
            command => store.SetContactKindArchivedAsync(command, expectedArchived, archived, cancellationToken), cancellationToken);

    public Task<UnitResult<OperationError>> DeleteContactKindAsync(Guid commandId, Guid id, ContactKindExpectedState? expectedState,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "contact-kind.delete", new { expectedState }, actor, command =>
        {
            if (!ValidExpected(expectedState)) return Task.FromResult(UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidValue(), "expectedState")));
            return store.DeleteContactKindAsync(command, expectedState!, cancellationToken);
        }, cancellationToken);

    private static async Task<Result<IReadOnlyList<T>, OperationError>> ReadAsync<T>(Func<CancellationToken, Task<IReadOnlyList<T>>> read,
        Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!CanManage(actor)) return new OperationError.Forbidden();
        return Result.Success<IReadOnlyList<T>, OperationError>(await read(cancellationToken));
    }

    private static async Task<UnitResult<OperationError>> MutateAsync<TRequest>(Guid commandId, Guid id, string operation,
        TRequest request, Actor actor, Func<CatalogueCommand, Task<UnitResult<ErrorList>>> mutation,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!CanManage(actor)) return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (commandId == Guid.Empty || id == Guid.Empty)
            return UnitResult.Failure<OperationError>(new OperationError.Validation(ErrorList.Single(new IdentifierError.Empty())));
        var staff = (Actor.Staff)actor;
        var payload = JsonSerializer.SerializeToUtf8Bytes(new { operation, id, request });
        var command = new CatalogueCommand(commandId, staff.Id, operation, id, SHA256.HashData(payload));
        var result = await mutation(command);
        return result.IsSuccess ? UnitResult.Success<OperationError>() : UnitResult.Failure<OperationError>(ToOperationError(result.Error));
    }

    private static bool CanManage(Actor actor) => actor.Validate().IsSuccess && actor.IsSuperuser()
        && actor.HasPermission(StaffPermission.CataloguesManage);

    private static bool TryFormat(string? value, out ContactFormat format)
    {
        format = value switch
        {
            "phone" => ContactFormat.Phone,
            "email" => ContactFormat.Email,
            "link" => ContactFormat.Link,
            _ => (ContactFormat)(-1)
        };
        return Enum.IsDefined(format);
    }

    private static bool ValidExpected(ContactKindExpectedState? expected) => expected is not null
        && !string.IsNullOrWhiteSpace(expected.Name) && TryFormat(expected.Format, out _);

    private static Task<UnitResult<ErrorList>> InvalidState(string field) =>
        Task.FromResult(UnitResult.Failure<ErrorList>(ErrorList.Single(new ModelError.InvalidValue(), field)));

    private static OperationError ToOperationError(ErrorList errors)
    {
        if (errors.Issues.Any(issue => issue.Error is ModelError.Forbidden)) return new OperationError.Forbidden();
        if (errors.Issues.Any(issue => issue.Error is ModelError.NotFound)) return new OperationError.NotFound();
        if (errors.Issues.Any(issue => issue.Error is ModelError.InvalidState or CatalogueError.SourceInUse
            or CatalogueError.ContactKindInUse or ClientError.UsedContactFormat)) return new OperationError.Conflict(errors);
        return new OperationError.Validation(errors);
    }
}
