using MelodyTrack.Rewrite.Init.Import;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class ExpenseCategoryImportTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public Task Run_DistinctOldIdsWithSameName_ReplaysStableUuidv7AndPreservesUsedState() => WithDatabases(async (source, target) =>
    {
        await Execute(source, """
            INSERT INTO public."ExpenseCategories" ("Id", "Name") VALUES
                (decode(repeat('11', 16), 'hex'), 'Other'),
                (decode(repeat('12', 16), 'hex'), 'Other');
            INSERT INTO public."Expenses" ("Id", "CategoryId", "IsDeleted")
                VALUES (decode(repeat('31', 16), 'hex'), decode(repeat('11', 16), 'hex'), true)
            """);
        const string snapshotSql = """
            SELECT jsonb_build_object(
                'categories', (SELECT jsonb_agg(row_to_json(category) ORDER BY "Id") FROM public."ExpenseCategories" category),
                'expenses', (SELECT jsonb_agg(row_to_json(expense) ORDER BY "Id") FROM public."Expenses" expense))::text
            """;
        var sourceBefore = await Scalar<string>(source, snapshotSql);
        await Execute(source, "SET default_transaction_read_only=on");

        var first = await ExpenseCategoryImport.RunAsync(source, target, Token);
        var firstIds = await Scalar<Guid[]>(target, "SELECT ARRAY(SELECT target_id FROM public.import_id_map ORDER BY source_id)");
        var second = await ExpenseCategoryImport.RunAsync(source, target, Token);
        var secondIds = await Scalar<Guid[]>(target, "SELECT ARRAY(SELECT target_id FROM public.import_id_map ORDER BY source_id)");

        Assert.True(first.Complete);
        Assert.Equal(2, first.CategoriesInserted);
        Assert.True(second.Complete);
        Assert.Equal(2, second.CategoriesMatched);
        Assert.Equal(firstIds, secondIds);
        Assert.NotEqual(firstIds[0], firstIds[1]);
        Assert.All(firstIds, id => Assert.Equal('7', id.ToString("N")[12]));
        Assert.Equal(2L, await Scalar<long>(target, "SELECT count(*) FROM public.expense_categories"));
        Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.expenses"));
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.expense_categories WHERE has_been_used"));
        Assert.Equal(sourceBefore, await Scalar<string>(source, snapshotSql));
        Assert.Equal("on", await Scalar<string>(source, "SHOW default_transaction_read_only"));
        var writeError = await Assert.ThrowsAsync<PostgresException>(() => Execute(source, "DELETE FROM public.\"ExpenseCategories\""));
        Assert.Equal(PostgresErrorCodes.ReadOnlySqlTransaction, writeError.SqlState);
    });

    [Fact]
    public Task Run_ChangedTargetName_ReportsDifferenceWithoutOverwritingIt() => WithDatabases(async (source, target) =>
    {
        await AddCategory(source, "21", "Original");
        var first = await ExpenseCategoryImport.RunAsync(source, target, Token);
        Assert.True(first.Complete);
        var id = await Scalar<Guid>(target, "SELECT target_id FROM public.import_id_map WHERE source_table='ExpenseCategories'");
        await Execute(target, "UPDATE public.expense_categories SET name='Edited' WHERE id=$1", id);

        var replay = await ExpenseCategoryImport.RunAsync(source, target, Token);

        Assert.False(replay.Complete);
        Assert.Equal("target_category_differs", Assert.Single(replay.Issues).Code);
        Assert.Equal("Edited", await Scalar<string>(target, "SELECT name FROM public.expense_categories WHERE id=$1", id));
        Assert.Equal(id, await Scalar<Guid>(target, "SELECT target_id FROM public.import_id_map WHERE source_table='ExpenseCategories'"));
    });

    [Fact]
    public Task Run_MappedTargetRowMissing_DoesNotRecreateCategoryOrMapping() => WithDatabases(async (source, target) =>
    {
        await AddCategory(source, "22", "Unused");
        var first = await ExpenseCategoryImport.RunAsync(source, target, Token);
        Assert.True(first.Complete);
        var id = await Scalar<Guid>(target, "SELECT target_id FROM public.import_id_map WHERE source_table='ExpenseCategories'");
        await Execute(target, "DELETE FROM public.expense_categories WHERE id=$1", id);

        var replay = await ExpenseCategoryImport.RunAsync(source, target, Token);

        Assert.False(replay.Complete);
        Assert.Equal("mapped_target_category_missing", Assert.Single(replay.Issues).Code);
        Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.expense_categories WHERE id=$1", id));
        Assert.Equal(id, await Scalar<Guid>(target, "SELECT target_id FROM public.import_id_map WHERE source_table='ExpenseCategories'"));
    });

    [Fact]
    public Task Run_InvalidIdentifierOrLossyName_DoesNotLeaveMappings() => WithDatabases(async (source, target) =>
    {
        await Execute(source, """
            INSERT INTO public."ExpenseCategories" ("Id", "Name") VALUES
                (decode(repeat('31', 15), 'hex'), 'Invalid id'),
                (decode(repeat('32', 16), 'hex'), ' Padded name ')
            """);

        var report = await ExpenseCategoryImport.RunAsync(source, target, Token);

        Assert.False(report.Complete);
        Assert.Equal(2, report.Issues.Count);
        Assert.Contains(report.Issues, issue => issue.Code == "invalid_identifier");
        Assert.Contains(report.Issues, issue => issue.Code == "name_requires_manual_resolution");
        Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.import_id_map WHERE source_table='ExpenseCategories'"));
        Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.expense_categories"));
    });

    [Fact]
    public Task Run_TargetUsageAlreadySet_SourceDoesNotClearStickyFlag() => WithDatabases(async (source, target) =>
    {
        await AddCategory(source, "41", "Office");
        var first = await ExpenseCategoryImport.RunAsync(source, target, Token);
        Assert.True(first.Complete);
        var id = await Scalar<Guid>(target, "SELECT target_id FROM public.import_id_map WHERE source_table='ExpenseCategories'");
        await Execute(target, "UPDATE public.expense_categories SET has_been_used=true WHERE id=$1", id);

        var replay = await ExpenseCategoryImport.RunAsync(source, target, Token);

        Assert.True(replay.Complete);
        Assert.Equal(1, replay.CategoriesMatched);
        Assert.True(await Scalar<bool>(target, "SELECT has_been_used FROM public.expense_categories WHERE id=$1", id));
    });

    private async Task WithDatabases(Func<NpgsqlConnection, NpgsqlConnection, Task> scenario)
    {
        await using var source = new NpgsqlConnection(await fixture.CreateDatabaseAsync(Token));
        await source.OpenAsync(Token);
        await Execute(source, """
            CREATE TABLE public."ExpenseCategories" ("Id" bytea PRIMARY KEY, "Name" text);
            CREATE TABLE public."Expenses" ("Id" bytea PRIMARY KEY, "CategoryId" bytea, "IsDeleted" boolean NOT NULL DEFAULT false)
            """);

        await using var target = new NpgsqlConnection(await fixture.CreateDatabaseAsync(Token));
        await target.OpenAsync(Token);
        foreach (var migration in new[]
        {
            "0001_CreateClients.sql", "0002_CreateImportMappings.sql", "0006_CreateExpenses.sql",
            "0021_EnableExpenseCategoryImport.sql"
        })
            await Execute(target, await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token));

        await scenario(source, target);
    }

    private static Task AddCategory(NpgsqlConnection source, string hexId, string name) =>
        Execute(source, "INSERT INTO public.\"ExpenseCategories\" (\"Id\", \"Name\") VALUES (decode(repeat($1, 16), 'hex'), $2)", hexId, name);

    private static async Task Execute(NpgsqlConnection connection, string sql, params object[] parameters)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var parameter in parameters) command.Parameters.AddWithValue(parameter);
        await command.ExecuteNonQueryAsync(Token);
    }

    private static async Task<T> Scalar<T>(NpgsqlConnection connection, string sql, params object[] parameters)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var parameter in parameters) command.Parameters.AddWithValue(parameter);
        return (T)(await command.ExecuteScalarAsync(Token))!;
    }
}
