using System.Security.Cryptography;
using System.Text.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Application;

/// <summary>A category and whether current or historical expenses refer to it.</summary>
public sealed record ExpenseCategoryEntry(Guid Id, string Name, bool IsUsed, bool IsArchived);

/// <summary>Command receipt data used to make category mutations replay-safe.</summary>
public sealed record ExpenseCategoryCommand(
    Guid Id,
    StaffId AuthorId,
    string Operation,
    Guid TargetId,
    byte[] Fingerprint)
{
    /// <summary>Prevents command details from appearing in diagnostic output.</summary>
    public override string ToString() => nameof(ExpenseCategoryCommand);
}

/// <summary>Persistence operations for expense categories.</summary>
public interface IExpenseCategoriesStore
{
    /// <summary>Reads categories with their current or historical usage state.</summary>
    Task<IReadOnlyList<ExpenseCategoryEntry>> ReadAsync(CancellationToken cancellationToken);

    /// <summary>Creates a category and stores its command receipt atomically.</summary>
    Task<UnitResult<ErrorList>> CreateAsync(ExpenseCategoryCommand command, string? name, CancellationToken cancellationToken);

    /// <summary>Renames a category when its current name matches the expected name.</summary>
    Task<UnitResult<ErrorList>> RenameAsync(ExpenseCategoryCommand command, string? expectedName, string? name, CancellationToken cancellationToken);

    /// <summary>Deletes a category only when it has never been used.</summary>
    Task<UnitResult<ErrorList>> DeleteAsync(ExpenseCategoryCommand command, string? expectedName, CancellationToken cancellationToken);

    /// <summary>Changes the archived state when the supplied name and state are current.</summary>
    Task<UnitResult<ErrorList>> SetArchivedAsync(ExpenseCategoryCommand command, string? expectedName,
        bool expectedIsArchived, bool isArchived, CancellationToken cancellationToken);
}

/// <summary>Authorizes and coordinates expense category catalogue operations.</summary>
public sealed class ExpenseCategoriesService(IExpenseCategoriesStore store)
{
    /// <summary>Reads categories for an authorized catalogue manager.</summary>
    public async Task<Result<IReadOnlyList<ExpenseCategoryEntry>, OperationError>> ReadAsync(
        Actor actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!CanManage(actor)) return new OperationError.Forbidden();
        return Result.Success<IReadOnlyList<ExpenseCategoryEntry>, OperationError>(
            await store.ReadAsync(cancellationToken));
    }

    /// <summary>Creates a category.</summary>
    public Task<UnitResult<OperationError>> CreateAsync(Guid commandId, Guid id, string? name,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "expense-category.create", new { name }, actor,
            command => store.CreateAsync(command, name, cancellationToken), cancellationToken);

    /// <summary>Renames a category if the supplied expected name is current.</summary>
    public Task<UnitResult<OperationError>> RenameAsync(Guid commandId, Guid id, string? expectedName, string? name,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "expense-category.rename", new { expectedName, name }, actor,
            command => store.RenameAsync(command, expectedName, name, cancellationToken), cancellationToken);

    /// <summary>Deletes a category that has never been used by an expense.</summary>
    public Task<UnitResult<OperationError>> DeleteAsync(Guid commandId, Guid id, string? expectedName,
        Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, "expense-category.delete", new { expectedName }, actor,
            command => store.DeleteAsync(command, expectedName, cancellationToken), cancellationToken);

    /// <summary>Archives or restores a category if the supplied name and state are current.</summary>
    public Task<UnitResult<OperationError>> SetArchivedAsync(Guid commandId, Guid id, string? expectedName,
        bool expectedIsArchived, bool isArchived, Actor actor, CancellationToken cancellationToken) =>
        MutateAsync(commandId, id, isArchived ? "expense-category.archive" : "expense-category.restore",
            new { expectedName, expectedIsArchived }, actor,
            command => store.SetArchivedAsync(command, expectedName, expectedIsArchived, isArchived, cancellationToken),
            cancellationToken);

    private async Task<UnitResult<OperationError>> MutateAsync<TRequest>(
        Guid commandId, Guid id, string operation, TRequest request, Actor actor,
        Func<ExpenseCategoryCommand, Task<UnitResult<ErrorList>>> mutation,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!CanManage(actor)) return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (commandId == Guid.Empty || id == Guid.Empty)
            return UnitResult.Failure<OperationError>(
                new OperationError.Validation(ErrorList.Single(new IdentifierError.Empty())));

        var author = (Actor.Staff)actor;
        var payload = JsonSerializer.SerializeToUtf8Bytes(new { operation, id, request });
        var command = new ExpenseCategoryCommand(commandId, author.Id, operation, id, SHA256.HashData(payload));
        var result = await mutation(command);
        if (result.IsSuccess) return UnitResult.Success<OperationError>();

        var errors = result.Error;
        if (errors.Issues.Any(issue => issue.Error is ModelError.Forbidden))
            return UnitResult.Failure<OperationError>(new OperationError.Forbidden());
        if (errors.Issues.Any(issue => issue.Error is ModelError.NotFound))
            return UnitResult.Failure<OperationError>(new OperationError.NotFound());
        if (errors.Issues.Any(issue => issue.Error is ModelError.InvalidState or ModelError.Duplicate))
            return UnitResult.Failure<OperationError>(new OperationError.Conflict(errors));
        return UnitResult.Failure<OperationError>(new OperationError.Validation(errors));
    }

    private static bool CanManage(Actor actor) => actor.Validate().IsSuccess
        && actor.IsSuperuser()
        && actor.HasPermission(StaffPermission.CataloguesManage);
}
