using System.Security.Cryptography;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Finance;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class ExpenseCategoriesStoreTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly StaffId Author = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000150"));
    private static readonly Guid Category = Guid.Parse("019a2c63-8c00-7000-8000-000000000151");
    private static readonly Guid Expense = Guid.Parse("019a2c63-8c00-7000-8000-000000000152");
    private static readonly Guid OtherCategory = Guid.Parse("019a2c63-8c00-7000-8000-000000000153");

    [Fact]
    public Task CreateRenameDelete_ReplaysOnlyTheOriginalCommand() => WithStore(async (store, database) =>
    {
        var create = Command("expense-category.create", OtherCategory);
        Assert.True((await store.CreateAsync(create, "Transport", Token)).IsSuccess);
        Assert.True((await store.CreateAsync(create, "Transport", Token)).IsSuccess);

        var changedReplay = create with { Fingerprint = SHA256.HashData("different request"u8) };
        var rejectedReplay = await store.CreateAsync(changedReplay, "Different", Token);
        Assert.True(rejectedReplay.IsFailure);
        Assert.Contains(rejectedReplay.Error.Issues, issue => issue.Error is ModelError.InvalidState);

        var rename = Command("expense-category.rename", OtherCategory);
        Assert.True((await store.RenameAsync(rename, "Transport", "Travel", Token)).IsSuccess);

        var delete = Command("expense-category.delete", OtherCategory);
        Assert.True((await store.DeleteAsync(delete, "Travel", Token)).IsSuccess);
        Assert.True((await store.DeleteAsync(delete, "Travel", Token)).IsSuccess);

        var reusedCommand = Command("expense-category.create", OtherCategory, delete.Id);
        var rejectedOperationReplay = await store.CreateAsync(reusedCommand, "Transport", Token);

        Assert.True(rejectedOperationReplay.IsFailure);
        Assert.Contains(rejectedOperationReplay.Error.Issues, issue => issue.Error is ModelError.InvalidState);
        Assert.Equal(0, await database.Query("SELECT count(*) FROM public.expense_categories WHERE id=@id")
            .WithParameter("id", OtherCategory).GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task Delete_ImportedUseWithoutExpenses_RemainsProtected() => WithStore(async (store, database) =>
    {
        await database.Query("UPDATE public.expense_categories SET has_been_used=true WHERE id=@id")
            .WithParameter("id", Category).ExecuteAsync(Token);

        var entry = Assert.Single(await store.ReadAsync(Token));
        var result = await store.DeleteAsync(Command("expense-category.delete"), "Rent", Token);

        Assert.True(entry.IsUsed);
        Assert.True(result.IsFailure);
        Assert.Contains(result.Error.Issues, issue => issue.Error is ModelError.InvalidState);
        Assert.Single(await store.ReadAsync(Token));
    });

    [Fact]
    public Task Read_DeletedExpenseStillCountsAsCurrentUse() => WithStore(async (store, database) =>
    {
        await database.Query("""
            INSERT INTO public.expenses(id,description,amount,date,category_id,is_deleted)
            VALUES (@expense,'Rent',100,'2026-11-01',@category,true)
            """).WithParameter("expense", Expense).WithParameter("category", Category).ExecuteAsync(Token);

        var entry = Assert.Single(await store.ReadAsync(Token));

        Assert.True(entry.IsUsed);
    });

    [Fact]
    public Task ReadAndDelete_HistoricalUseInCorrection_RemainsProtected() => WithStore(async (store, database) =>
    {
        await database.Query("""
            INSERT INTO public.expenses(id,description,amount,date,category_id)
            VALUES (@expense,'Rent',100,'2026-11-01',@category);
            UPDATE public.expenses SET category_id=NULL WHERE id=@expense;
            INSERT INTO public.expense_changes(command_id,expense_id,author_staff_id,occurred_at,
                before_description,before_amount,before_date,before_category_id,
                after_description,after_amount,after_date)
            VALUES (@change,@expense,@author,CURRENT_TIMESTAMP,
                'Rent',100,'2026-11-01',@category,
                'Rent',100,'2026-11-01')
            """).WithParameter("expense", Expense).WithParameter("category", Category)
            .WithParameter("change", Guid.NewGuid()).WithParameter("author", Author.Value)
            .ExecuteAsync(Token);

        var entry = Assert.Single(await store.ReadAsync(Token));
        var deletion = await store.DeleteAsync(Command("expense-category.delete"), "Rent", Token);

        Assert.True(entry.IsUsed);
        Assert.True(deletion.IsFailure);
        Assert.Contains(deletion.Error.Issues, issue => issue.Error is ModelError.InvalidState);
        Assert.Equal(1, await database.Query("SELECT count(*) FROM public.expense_categories WHERE id=@id")
            .WithParameter("id", Category).GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task Rename_StaleExpectedName_DoesNotOverwriteConcurrentChange() => WithStore(async (store, database) =>
    {
        await database.Query("UPDATE public.expense_categories SET name='Housing' WHERE id=@id")
            .WithParameter("id", Category).ExecuteAsync(Token);

        var result = await store.RenameAsync(Command("expense-category.rename"), "Rent", "Home", Token);

        Assert.True(result.IsFailure);
        Assert.Contains(result.Error.Issues, issue => issue.Error is ModelError.InvalidState);
        Assert.Equal("Housing", await database.Query("SELECT name FROM public.expense_categories WHERE id=@id")
            .WithParameter("id", Category).GetSingleAsync<string>(Token));
    });

    [Fact]
    public Task ArchiveUsedCategory_PreventsNewAssignmentsAndPreservesExistingExpenses() => WithStore(async (store, database) =>
    {
        var stale = await store.SetArchivedAsync(Command("expense-category.archive"), "Rent", true, true, Token);
        Assert.True(stale.IsFailure);

        await database.Query("""
            INSERT INTO public.expenses(id,description,amount,date,category_id)
            VALUES (@expense,'Rent',100,'2026-11-01',@category)
            """).WithParameter("expense", Expense).WithParameter("category", Category).ExecuteAsync(Token);

        var archiveCommand = Command("expense-category.archive");
        var archived = await store.SetArchivedAsync(archiveCommand, "Rent", false, true, Token);
        Assert.True(archived.IsSuccess);
        Assert.True((await store.SetArchivedAsync(archiveCommand, "Rent", false, true, Token)).IsSuccess);
        var entry = Assert.Single(await store.ReadAsync(Token));
        Assert.True(entry.IsArchived);
        Assert.True(entry.IsUsed);

        var rejected = await Assert.ThrowsAsync<PostgresException>(() => database.Query("""
            INSERT INTO public.expenses(id,description,amount,date,category_id)
            VALUES (@id,'New expense',10,'2026-11-02',@category)
            """).WithParameter("id", Guid.NewGuid()).WithParameter("category", Category).ExecuteAsync(Token));
        Assert.Equal("ck_expenses_active_category", rejected.ConstraintName);

        await database.Query("UPDATE public.expenses SET description='Corrected rent' WHERE id=@id")
            .WithParameter("id", Expense).ExecuteAsync(Token);
        Assert.Equal(Category, await database.Query("SELECT category_id FROM public.expenses WHERE id=@id")
            .WithParameter("id", Expense).GetSingleAsync<Guid>(Token));

        var restored = await store.SetArchivedAsync(Command("expense-category.restore"), "Rent", true, false, Token);
        Assert.True(restored.IsSuccess);
        Assert.False(Assert.Single(await store.ReadAsync(Token)).IsArchived);
    });

    private async Task WithStore(Func<ExpenseCategoriesStore, Database, Task> scenario)
    {
        await using var dataSource = NpgsqlDataSource.Create(await fixture.CreateDatabaseAsync(Token));
        var database = new Database(dataSource);
        foreach (var migration in new[]
        {
            "0001_CreateClients.sql", "0003_CreateClientNotesHistory.sql", "0006_CreateExpenses.sql",
            "0008_CreateStaffPermissions.sql", "0009_CreateExpenseAuditMarkers.sql",
            "0019_TrackContactKindUse.sql", "0020_TrackExpenseCategoryUse.sql",
            "0002_CreateImportMappings.sql", "0021_EnableExpenseCategoryImport.sql",
            "0042_ArchiveExpenseCategories.sql"
        })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await database.Query(sql).ExecuteAsync(Token);
        }

        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role) VALUES (@author,'superuser');
            INSERT INTO public.expense_categories(id,name) VALUES (@category,'Rent')
            """).WithParameter("author", Author.Value).WithParameter("category", Category)
            .ExecuteAsync(Token);
        await scenario(new ExpenseCategoriesStore(database), database);
    }

    private static ExpenseCategoryCommand Command(string operation, Guid? target = null, Guid? id = null) =>
        new(id ?? Guid.NewGuid(), Author, operation, target ?? Category,
            SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(operation + (target ?? Category))));
}
