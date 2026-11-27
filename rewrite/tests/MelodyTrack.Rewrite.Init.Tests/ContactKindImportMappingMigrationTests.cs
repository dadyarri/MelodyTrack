using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class ContactKindImportMappingMigrationTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Migration_UnifiesContactKindMappings_AndPreservesKindsAndOtherMappings()
    {
        await using var target = new NpgsqlConnection(await fixture.CreateDatabaseAsync(Token));
        await target.OpenAsync(Token);
        await Apply(target, "0001_CreateClients.sql");
        await Apply(target, "0002_CreateImportMappings.sql");

        var kinds = new (string Field, string Id, string Format)[]
        {
            ("Phone", "25", "phone"),
            ("Email", "26", "email"),
            ("Telegram", "27", "link"),
            ("Vk", "28", "link")
        };
        foreach (var kind in kinds)
        {
            await Execute(target,
                "INSERT INTO public.contact_kinds(id,name,format) VALUES (('00000000-0000-7000-8000-0000000000' || $1)::uuid,$2,$3::public.contact_format)",
                kind.Id, $"Original {kind.Field}", kind.Format);
            await Execute(target,
                "INSERT INTO public.import_contact_kinds(source_field,kind_id) VALUES ($1,(('00000000-0000-7000-8000-0000000000' || $2)::uuid))",
                kind.Field, kind.Id);
        }
        await Apply(target, "0024_AddContactKindIcons.sql");
        await Apply(target, "0025_AddContactKindConversions.sql");

        await Execute(target, "UPDATE public.contact_kinds SET name='Renamed Phone',is_archived=true,icon='phone',conversion='phone' WHERE id='00000000-0000-7000-8000-000000000025'");
        await Execute(target, "UPDATE public.contact_kinds SET name='Renamed Email',is_archived=true,icon='mail',conversion='email' WHERE id='00000000-0000-7000-8000-000000000026'");
        await Execute(target, "UPDATE public.contact_kinds SET name='Renamed Telegram',is_archived=true,icon='link',conversion='telegram' WHERE id='00000000-0000-7000-8000-000000000027'");
        await Execute(target, "UPDATE public.contact_kinds SET name='Renamed Vk',is_archived=true,icon='link',conversion='vk' WHERE id='00000000-0000-7000-8000-000000000028'");

        var clientId = Guid.CreateVersion7();
        var clientSourceId = Enumerable.Repeat((byte)0x44, 16).ToArray();
        await Execute(target, "INSERT INTO public.clients(id,first_name,last_name,created_at) VALUES ($1,'First','Client',CURRENT_TIMESTAMP)", clientId);
        await Execute(target,
            "INSERT INTO public.import_id_map(source_table,source_id,part,target_id) VALUES ('Clients',$1,'',$2)",
            clientSourceId, clientId);
        foreach (var kind in kinds)
            await Execute(target,
                "INSERT INTO public.client_contacts(id,client_id,kind_id,protected_value,is_primary) VALUES ($1,$2,(('00000000-0000-7000-8000-0000000000' || $3)::uuid),'protected',true)",
                Guid.CreateVersion7(), clientId, kind.Id);

        await Apply(target, "0034_UnifyContactKindImportMappings.sql");

        Assert.False(await Scalar<bool>(target, "SELECT to_regclass('public.import_contact_kinds') IS NOT NULL"));
        Assert.Equal(4L, await Scalar<long>(target, "SELECT count(*) FROM public.import_id_map WHERE source_table='ContactKinds' AND source_id=decode(repeat('00',16),'hex') AND part IN ('Phone','Email','Telegram','Vk')"));
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.import_id_map WHERE source_table='Clients' AND source_id=$1 AND target_id=$2", clientSourceId, clientId));
        foreach (var kind in kinds)
        {
            var expectedId = Guid.Parse($"00000000-0000-7000-8000-0000000000{kind.Id}");
            Assert.Equal(expectedId, await Scalar<Guid>(target,
                "SELECT target_id FROM public.import_id_map WHERE source_table='ContactKinds' AND source_id=decode(repeat('00',16),'hex') AND part=$1", kind.Field));
            Assert.Equal(1L, await Scalar<long>(target,
                "SELECT count(*) FROM public.contact_kinds WHERE id=$1 AND name=$2 AND is_archived AND format::text=$3 AND icon=$4 AND conversion=$5",
                expectedId, $"Renamed {kind.Field}", kind.Format,
                kind.Field == "Phone" ? "phone" : kind.Field == "Email" ? "mail" : "link",
                kind.Field == "Phone" ? "phone" : kind.Field == "Email" ? "email" : kind.Field == "Telegram" ? "telegram" : "vk"));
            Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.client_contacts WHERE kind_id=$1 AND client_id=$2", expectedId, clientId));
        }

        var invalidSourceId = await Record.ExceptionAsync(() => Execute(target,
            "INSERT INTO public.import_id_map(source_table,source_id,part,target_id) VALUES ('ContactKinds',decode(repeat('01',16),'hex'),'Phone',$1)", Guid.CreateVersion7()));
        Assert.Equal(PostgresErrorCodes.CheckViolation, Assert.IsType<PostgresException>(invalidSourceId).SqlState);
        var invalidPart = await Record.ExceptionAsync(() => Execute(target,
            "INSERT INTO public.import_id_map(source_table,source_id,part,target_id) VALUES ('ContactKinds',decode(repeat('00',16),'hex'),'Other',$1)", Guid.CreateVersion7()));
        Assert.Equal(PostgresErrorCodes.CheckViolation, Assert.IsType<PostgresException>(invalidPart).SqlState);

        await Execute(target, "DELETE FROM public.client_contacts");
        var deleteMappedKind = await Record.ExceptionAsync(() => Execute(target,
            "DELETE FROM public.contact_kinds WHERE id='00000000-0000-7000-8000-000000000025'"));
        Assert.Equal(PostgresErrorCodes.ForeignKeyViolation, Assert.IsType<PostgresException>(deleteMappedKind).SqlState);
    }

    private static async Task Apply(NpgsqlConnection connection, string migration)
    {
        var path = Path.Combine(AppContext.BaseDirectory, "Schema", migration);
        await Execute(connection, await File.ReadAllTextAsync(path, Token));
    }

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
