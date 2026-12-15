using System.Security.Cryptography;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using Npgsql;

namespace MelodyTrack.Rewrite.Persistence.Finance;

/// <summary>Stores expense categories and protects category history references.</summary>
public sealed class ExpenseCategoriesStore(Database database) : IExpenseCategoriesStore
{
    /// <inheritdoc />
    public async Task<IReadOnlyList<ExpenseCategoryEntry>> ReadAsync(CancellationToken cancellationToken) =>
        await database.Query("""
            SELECT category.id AS "Id", category.name AS "Name",
                (category.has_been_used
                    OR EXISTS (SELECT 1 FROM public.expenses expense WHERE expense.category_id = category.id)
                    OR EXISTS (SELECT 1 FROM public.expense_changes change
                        WHERE change.before_category_id = category.id OR change.after_category_id = category.id)) AS "IsUsed",
                category.is_archived AS "IsArchived"
            FROM public.expense_categories category
            ORDER BY category.name, category.id
            """).GetAllAsync<ExpenseCategoryEntry>(cancellationToken);

    /// <inheritdoc />
    public async Task<UnitResult<ErrorList>> CreateAsync(
        ExpenseCategoryCommand command, string? name, CancellationToken cancellationToken)
    {
        var category = ExpenseCategoryRules.Create(new ExpenseCategoryId(command.TargetId), name);
        if (category.IsFailure) return category.Error;

        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();

        await LockTargetAsync(tx, command.TargetId, cancellationToken);
        var exists = await tx.Query("SELECT EXISTS(SELECT 1 FROM public.expense_categories WHERE id=@id)")
            .WithParameter("id", command.TargetId).GetSingleAsync<bool>(cancellationToken);
        if (exists) return Conflict();

        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        await tx.Query("INSERT INTO public.expense_categories(id,name) VALUES (@id,@name)")
            .WithParameter("id", command.TargetId).WithParameter("name", category.Value.Name)
            .ExecuteAsync(cancellationToken);
        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <inheritdoc />
    public async Task<UnitResult<ErrorList>> RenameAsync(
        ExpenseCategoryCommand command, string? expectedName, string? name, CancellationToken cancellationToken)
    {
        var category = ExpenseCategoryRules.Create(new ExpenseCategoryId(command.TargetId), name);
        if (category.IsFailure) return category.Error;

        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();

        var currentName = await tx.Query("SELECT name FROM public.expense_categories WHERE id=@id FOR UPDATE")
            .WithParameter("id", command.TargetId).GetSingleOrDefaultAsync<string>(cancellationToken);
        if (currentName is null) return NotFound();
        if (!string.Equals(currentName, expectedName, StringComparison.Ordinal)) return Conflict();

        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        await tx.Query("UPDATE public.expense_categories SET name=@name WHERE id=@id")
            .WithParameter("id", command.TargetId).WithParameter("name", category.Value.Name)
            .ExecuteAsync(cancellationToken);
        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <inheritdoc />
    public async Task<UnitResult<ErrorList>> DeleteAsync(
        ExpenseCategoryCommand command, string? expectedName, CancellationToken cancellationToken)
    {
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();

        var currentName = await tx.Query("SELECT name FROM public.expense_categories WHERE id=@id FOR UPDATE")
            .WithParameter("id", command.TargetId).GetSingleOrDefaultAsync<string>(cancellationToken);
        if (currentName is null) return NotFound();
        if (!string.Equals(currentName, expectedName, StringComparison.Ordinal)) return Conflict();
        if (await IsUsedAsync(tx, command.TargetId, cancellationToken))
            return UnitResult.Failure(ErrorList.Single(new ModelError.InvalidState(), "isUsed"));

        try
        {
            await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
            await tx.Query("DELETE FROM public.expense_categories WHERE id=@id")
                .WithParameter("id", command.TargetId).ExecuteAsync(cancellationToken);
        }
        catch (Npgsql.PostgresException exception) when (exception.SqlState == Npgsql.PostgresErrorCodes.ForeignKeyViolation)
        {
            return UnitResult.Failure(ErrorList.Single(new ModelError.InvalidState(), "isUsed"));
        }

        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    /// <inheritdoc />
    public async Task<UnitResult<ErrorList>> SetArchivedAsync(
        ExpenseCategoryCommand command, string? expectedName, bool expectedIsArchived, bool isArchived,
        CancellationToken cancellationToken)
    {
        if (expectedIsArchived == isArchived) return Conflict();
        await using var tx = await database.BeginTransactionAsync(cancellationToken);
        var replay = await ReplayAsync(tx, command, cancellationToken);
        if (replay.IsFailure) return replay.Error;
        if (replay.Value) return UnitResult.Success<ErrorList>();

        var current = await tx.Query("""
            SELECT name AS "Name", is_archived AS "IsArchived"
            FROM public.expense_categories WHERE id=@id FOR UPDATE
            """).WithParameter("id", command.TargetId).GetSingleOrDefaultAsync<CategoryStateRow>(cancellationToken);
        if (current is null) return NotFound();
        if (!string.Equals(current.Name, expectedName, StringComparison.Ordinal)
            || current.IsArchived != expectedIsArchived) return Conflict();

        await AuditContext.SetStaffAsync(tx, command.AuthorId, command.Id, command.Operation, cancellationToken);
        await tx.Query("UPDATE public.expense_categories SET is_archived=@archived WHERE id=@id")
            .WithParameter("archived", isArchived).WithParameter("id", command.TargetId).ExecuteAsync(cancellationToken);
        await SaveCommandAsync(tx, command, cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return UnitResult.Success<ErrorList>();
    }

    private static async Task<bool> IsUsedAsync(DatabaseTransaction tx, Guid id, CancellationToken cancellationToken) =>
        await tx.Query("""
            SELECT EXISTS (SELECT 1 FROM public.expense_categories WHERE id=@id AND has_been_used)
                OR EXISTS (SELECT 1 FROM public.expenses WHERE category_id=@id)
                OR EXISTS (SELECT 1 FROM public.expense_changes
                    WHERE before_category_id=@id OR after_category_id=@id)
            """).WithParameter("id", id).GetSingleAsync<bool>(cancellationToken);

    private static async Task<Result<bool, ErrorList>> ReplayAsync(
        DatabaseTransaction tx, ExpenseCategoryCommand command, CancellationToken cancellationToken)
    {
        await tx.Query("SELECT pg_advisory_xact_lock(hashtextextended(@key, 0))")
            .WithParameter("key", "catalogue-command:" + command.Id.ToString("N"))
            .ExecuteAsync(cancellationToken);
        var prior = await tx.Query("""
            SELECT author_staff_id AS "AuthorId", operation AS "Operation", target_id AS "TargetId",
                request_fingerprint AS "Fingerprint"
            FROM public.catalogue_commands WHERE command_id=@id
            """).WithParameter("id", command.Id).GetSingleOrDefaultAsync<CommandRow?>(cancellationToken);
        if (prior is null) return Result.Success<bool, ErrorList>(false);
        if (prior.AuthorId != command.AuthorId.Value || prior.Operation != command.Operation
            || prior.TargetId != command.TargetId
            || !CryptographicOperations.FixedTimeEquals(prior.Fingerprint, command.Fingerprint))
            return ErrorList.Single(new ModelError.InvalidState(), "commandId");
        return Result.Success<bool, ErrorList>(true);
    }

    private static async Task SaveCommandAsync(
        DatabaseTransaction tx, ExpenseCategoryCommand command, CancellationToken cancellationToken) =>
        await tx.Query("""
            INSERT INTO public.catalogue_commands(command_id,author_staff_id,operation,target_id,request_fingerprint)
            VALUES (@command,@author,@operation,@target,@fingerprint)
            """).WithParameter("command", command.Id)
            .WithParameter("author", command.AuthorId.Value)
            .WithParameter("operation", command.Operation)
            .WithParameter("target", command.TargetId)
            .WithParameter("fingerprint", command.Fingerprint)
            .ExecuteAsync(cancellationToken);

    private static Task LockTargetAsync(
        DatabaseTransaction tx, Guid id, CancellationToken cancellationToken) =>
        tx.Query("SELECT pg_advisory_xact_lock(hashtextextended(@key, 0))")
            .WithParameter("key", "catalogue-target:expense-category:" + id.ToString("N"))
            .ExecuteAsync(cancellationToken);

    private static UnitResult<ErrorList> NotFound() =>
        UnitResult.Failure(ErrorList.Single(new ModelError.NotFound()));
    private static UnitResult<ErrorList> Conflict() =>
        UnitResult.Failure(ErrorList.Single(new ModelError.InvalidState()));

    private sealed record CommandRow(Guid AuthorId, string Operation, Guid TargetId, byte[] Fingerprint);
    private sealed record CategoryStateRow(string Name, bool IsArchived);
}
