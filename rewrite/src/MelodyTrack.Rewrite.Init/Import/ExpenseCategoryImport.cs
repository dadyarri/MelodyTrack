using System.Data;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using Npgsql;

namespace MelodyTrack.Rewrite.Init.Import;

public static class ExpenseCategoryImport
{
    private sealed record SourceCategory(byte[] Id, string? Name, bool IsUsed, int RowNumber);
    private sealed record TargetCategory(string Name, bool HasBeenUsed);

    public static async Task<ExpenseCategoryImportReport> RunAsync(NpgsqlConnection source,
        NpgsqlConnection target, CancellationToken cancellationToken)
    {
        await using var snapshot = await source.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellationToken);
        await Execute(source, snapshot, "SET TRANSACTION READ ONLY", cancellationToken);
        await Execute(source, snapshot, "SET LOCAL TIME ZONE 'UTC'", cancellationToken);
        await Execute(source, snapshot, "SET LOCAL DateStyle = 'ISO, YMD'", cancellationToken);
        var categories = await ReadCategories(source, snapshot, cancellationToken);
        var report = new ExpenseCategoryImportReport { SourceRows = categories.Count };

        await using (var guard = new NpgsqlCommand("SELECT to_regclass('public.\"__EFMigrationsHistory\"') IS NOT NULL", target))
            if (await guard.ExecuteScalarAsync(cancellationToken) is true)
                throw new InvalidMigrationException("Импорт требует отдельной целевой базы.");

        await using var transaction = await target.BeginTransactionAsync(cancellationToken);
        await Execute(target, transaction, "SELECT pg_advisory_xact_lock(5572151795415338320)", cancellationToken);
        await Execute(target, transaction, "SET LOCAL TIME ZONE 'UTC'", cancellationToken);
        await Execute(target, transaction, "SET LOCAL DateStyle = 'ISO, YMD'", cancellationToken);

        foreach (var row in categories)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!ValidId(row.Id))
            {
                report.Issues.Add(new("ExpenseCategories", row.RowNumber, "Id", "invalid_identifier"));
                continue;
            }

            if (row.Name is null)
            {
                report.Issues.Add(new("ExpenseCategories", row.RowNumber, "Name", "invalid_name"));
                continue;
            }

            await Execute(target, transaction, "SAVEPOINT import_expense_category", cancellationToken);
            var previousIssueCount = report.Issues.Count;
            var (id, mappingExisted) = await MapId(target, transaction, row.Id, cancellationToken);
            var category = ExpenseCategoryRules.Create(new ExpenseCategoryId(id), row.Name);
            if (category.IsFailure || !string.Equals(category.Value.Name, row.Name, StringComparison.Ordinal))
            {
                report.Issues.Add(new("ExpenseCategories", row.RowNumber, "Name", "name_requires_manual_resolution"));
            }
            else
            {
                var existing = await ReadTargetCategory(target, transaction, id, cancellationToken);
                if (existing is null)
                {
                    if (mappingExisted)
                    {
                        report.Issues.Add(new("ExpenseCategories", row.RowNumber, null, "mapped_target_category_missing"));
                    }
                    else
                    {
                        await Execute(target, transaction, """
                            INSERT INTO public.expense_categories(id, name, has_been_used)
                            VALUES ($1, $2, $3)
                            """, cancellationToken, id, row.Name, row.IsUsed);
                        var inserted = await ReadTargetCategory(target, transaction, id, cancellationToken);
                        if (inserted is null || !string.Equals(inserted.Name, row.Name, StringComparison.Ordinal)
                            || inserted.HasBeenUsed != row.IsUsed)
                            report.Issues.Add(new("ExpenseCategories", row.RowNumber, null, "target_category_differs"));
                        else
                            report.CategoriesInserted++;
                    }
                }
                else if (!string.Equals(existing.Name, row.Name, StringComparison.Ordinal)
                    || (row.IsUsed && !existing.HasBeenUsed))
                {
                    report.Issues.Add(new("ExpenseCategories", row.RowNumber, null, "target_category_differs"));
                }
                else
                {
                    // A target may have gained usage after the source snapshot; never clear sticky usage.
                    report.CategoriesMatched++;
                }
            }

            if (report.Issues.Count != previousIssueCount)
                await Execute(target, transaction, "ROLLBACK TO SAVEPOINT import_expense_category", cancellationToken);
            await Execute(target, transaction, "RELEASE SAVEPOINT import_expense_category", cancellationToken);
        }

        await transaction.CommitAsync(cancellationToken);
        await snapshot.RollbackAsync(cancellationToken);
        return report;
    }

    private static bool ValidId(byte[] id) => id.Length == 16 && id.Any(value => value != 0);

    private static async Task<List<SourceCategory>> ReadCategories(NpgsqlConnection connection,
        NpgsqlTransaction transaction, CancellationToken cancellationToken)
    {
        await using var command = Command(connection, transaction, """
            SELECT category."Id", category."Name",
                EXISTS (SELECT 1 FROM public."Expenses" expense WHERE expense."CategoryId" = category."Id")
            FROM public."ExpenseCategories" category
            ORDER BY category."Id"
            """);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        var rows = new List<SourceCategory>();
        while (await reader.ReadAsync(cancellationToken))
            rows.Add(new(reader.GetFieldValue<byte[]>(0), reader.IsDBNull(1) ? null : reader.GetString(1),
                reader.GetBoolean(2), rows.Count + 1));
        return rows;
    }

    private static async Task<(Guid Id, bool MappingExisted)> MapId(NpgsqlConnection connection,
        NpgsqlTransaction transaction, byte[] oldId, CancellationToken cancellationToken)
    {
        var existing = await Scalar<Guid?>(connection, transaction,
            "SELECT target_id FROM public.import_id_map WHERE source_table='ExpenseCategories' AND source_id=$1 AND part=''",
            cancellationToken, oldId);
        if (existing is { } id) return (id, true);

        var created = Guid.CreateVersion7();
        await Execute(connection, transaction, """
            INSERT INTO public.import_id_map(source_table, source_id, part, target_id)
            VALUES ('ExpenseCategories', $1, '', $2)
            """, cancellationToken, oldId, created);
        return (created, false);
    }

    private static async Task<TargetCategory?> ReadTargetCategory(NpgsqlConnection connection,
        NpgsqlTransaction transaction, Guid id, CancellationToken cancellationToken)
    {
        await using var command = Command(connection, transaction,
            "SELECT name, has_been_used FROM public.expense_categories WHERE id=$1", id);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken)
            ? new(reader.GetString(0), reader.GetBoolean(1))
            : null;
    }

    private static async Task<T?> Scalar<T>(NpgsqlConnection connection, NpgsqlTransaction transaction,
        string sql, CancellationToken cancellationToken, params object[] parameters)
    {
        await using var command = Command(connection, transaction, sql, parameters);
        var value = await command.ExecuteScalarAsync(cancellationToken);
        return value is null or DBNull ? default : (T)value;
    }

    private static async Task Execute(NpgsqlConnection connection, NpgsqlTransaction transaction,
        string sql, CancellationToken cancellationToken, params object[] parameters)
    {
        await using var command = Command(connection, transaction, sql, parameters);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private static NpgsqlCommand Command(NpgsqlConnection connection, NpgsqlTransaction transaction,
        string sql, params object[] parameters)
    {
        var command = new NpgsqlCommand(sql, connection, transaction);
        foreach (var parameter in parameters) command.Parameters.AddWithValue(parameter);
        return command;
    }
}
