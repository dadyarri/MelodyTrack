using System.Text.Json;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Init;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Clients;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class CatalogueAuditTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    [Fact]
    public async Task Read_CatalogueMutationAndRolledBackWrite_ReturnsOnlyCommittedFieldChanges()
    {
        var token = TestContext.Current.CancellationToken;
        var connectionString = await fixture.CreateDatabaseAsync(token);
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(token);
        await MigrationRunner.PrepareAsync(connection, token);
        foreach (var step in GeneratedMigrations.All)
            await MigrationRunner.ApplyAsync(connection, step, NullLogger.Instance, token);
        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        var database = new Database(dataSource);
        var author = new StaffId(Guid.NewGuid());
        var source = Guid.NewGuid();
        await database.Query("INSERT INTO public.staff_access_state(staff_id,role) VALUES (@author,'superuser')")
            .WithParameter("author", author.Value).ExecuteAsync(token);
        var store = new ClientCataloguesStore(database);
        var create = new CatalogueCommand(Guid.NewGuid(), author, "client-source.create", source, new byte[32]);
        var rename = new CatalogueCommand(Guid.NewGuid(), author, "client-source.rename", source, new byte[32]);
        Assert.True((await store.CreateSourceAsync(create, "Initial", token)).IsSuccess);
        Assert.True((await store.RenameSourceAsync(rename, "Initial", "Updated", token)).IsSuccess);
        Assert.True((await store.RenameSourceAsync(rename, "Initial", "Updated", token)).IsSuccess);

        await using (var transaction = await database.BeginTransactionAsync(token))
        {
            await AuditContext.SetStaffAsync(transaction, author, Guid.NewGuid(), "client-source.rename", token);
            await transaction.Query("UPDATE public.client_sources SET name='Rolled back' WHERE id=@id")
                .WithParameter("id", source).ExecuteAsync(token);
        }

        var page = await new AuditReadStore(database).ReadAsync(author,
            new(null, null, "catalogue", "client-source.rename", 1, 10), token);

        Assert.NotNull(page);
        Assert.Equal(1L, page.Total);
        using var changes = JsonDocument.Parse(Assert.Single(page.Entries).Changes);
        var field = Assert.Single(changes.RootElement.EnumerateObject());
        Assert.Equal("catalogueName", field.Name);
        Assert.Equal("Initial", field.Value.GetProperty("before").GetString());
        Assert.Equal("Updated", field.Value.GetProperty("after").GetString());
    }
}
