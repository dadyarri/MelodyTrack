using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class MaxContactKindMigrationTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Migration_AddsMaxOnce_AndPreservesExistingConfiguration(bool hasExistingKind)
    {
        await using var connection = new NpgsqlConnection(await fixture.CreateDatabaseAsync(Token));
        await connection.OpenAsync(Token);
        await Apply(connection, "0001_CreateClients.sql");
        await Apply(connection, "0002_CreateImportMappings.sql");
        await Apply(connection, "0024_AddContactKindIcons.sql");
        await Apply(connection, "0025_AddContactKindConversions.sql");
        var existingId = Guid.CreateVersion7();
        if (hasExistingKind)
        {
            await using var insert = new NpgsqlCommand("""
                INSERT INTO public.contact_kinds(id,name,format,icon,conversion,is_archived)
                VALUES ($1,'  Max  ','phone','phone','phone',true)
                """, connection);
            insert.Parameters.AddWithValue(existingId);
            await insert.ExecuteNonQueryAsync(Token);
        }

        await Apply(connection, "0038_AddMaxContactKind.sql");
        await Apply(connection, "0038_AddMaxContactKind.sql");
        await Apply(connection, "0039_AddMessageContactIcon.sql");
        await Apply(connection, "0039_AddMessageContactIcon.sql");
        await Apply(connection, "0040_AddMaxContactConversion.sql");
        await Apply(connection, "0040_AddMaxContactConversion.sql");
        await Apply(connection, "0041_AddMaxContactIcon.sql");
        await Apply(connection, "0041_AddMaxContactIcon.sql");

        await using var query = new NpgsqlCommand("""
            SELECT id,name,format::text,icon,conversion,is_archived
            FROM public.contact_kinds WHERE lower(btrim(name))='max'
            """, connection);
        await using var reader = await query.ExecuteReaderAsync(Token);
        Assert.True(await reader.ReadAsync(Token));
        Assert.Equal(hasExistingKind ? existingId : Guid.Parse("00000000-0000-7000-8000-000000000033"), reader.GetGuid(0));
        Assert.Equal(hasExistingKind ? "  Max  " : "MAX", reader.GetString(1));
        Assert.Equal(hasExistingKind ? "phone" : "link", reader.GetString(2));
        Assert.Equal(hasExistingKind ? "phone" : "max", reader.GetString(3));
        Assert.Equal(hasExistingKind ? "phone" : "max", reader.GetString(4));
        Assert.Equal(hasExistingKind, reader.GetBoolean(5));
        Assert.False(await reader.ReadAsync(Token));
    }

    private static async Task Apply(NpgsqlConnection connection, string name)
    {
        var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", name), Token);
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync(Token);
    }
}
