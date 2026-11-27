using MelodyTrack.Rewrite.Init.Import;
using MelodyTrack.Rewrite.Persistence.Security;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class PaymentImportMappingRepairTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Migration_ClearsOnlyOrphanPaymentMappingsAndAllowsReimport()
    {
        await using var source = new NpgsqlConnection(await fixture.CreateDatabaseAsync(Token));
        await source.OpenAsync(Token);
        await Execute(source, """
            CREATE TABLE public."Payments" (
                "Id" bytea PRIMARY KEY, "ClientId" bytea NOT NULL, "ServiceId" bytea,
                "Amount" numeric NOT NULL, "Date" timestamptz NOT NULL, "Description" varchar(200) NOT NULL
            );
            CREATE TABLE public."ServicePriceHistory" (
                "Id" bytea PRIMARY KEY, "ServiceId" bytea NOT NULL,
                "EffectiveDate" timestamptz NOT NULL, "Price" numeric NOT NULL
            );
            """);

        await using var target = new NpgsqlConnection(await fixture.CreateDatabaseAsync(Token));
        await target.OpenAsync(Token);
        await Execute(target, """
            CREATE TABLE public.import_id_map (
                source_table text NOT NULL CHECK (source_table IN ('ClientSources','Clients','ClientContacts',
                    'ExpenseCategories','Services','ServicePriceHistory','Payments')),
                source_id bytea NOT NULL,
                part text NOT NULL,
                target_id uuid PRIMARY KEY,
                UNIQUE(source_table,source_id,part)
            );
            CREATE TABLE public.clients(id uuid PRIMARY KEY);
            CREATE TABLE public.services(id uuid PRIMARY KEY);
            CREATE TYPE public.staff_access_role AS ENUM ('superuser','administrator','teacher');
            CREATE TABLE public.staff_access_state(
                staff_id uuid PRIMARY KEY, role public.staff_access_role NOT NULL,
                is_blocked boolean NOT NULL DEFAULT false, is_archived boolean NOT NULL DEFAULT false
            );
            """);
        foreach (var migration in new[]
                 {
                     "0029_CreatePayments.sql", "0030_EnablePaymentImport.sql", "0033_UnifyPayments.sql"
                 })
            await ApplyMigrationFile(target, migration);

        var clientId = Guid.CreateVersion7();
        var serviceId = Guid.CreateVersion7();
        var authorId = Guid.CreateVersion7();
        var orphanTargetId = Guid.CreateVersion7();
        var existingPaymentId = Guid.CreateVersion7();
        var otherMappingTargetId = Guid.CreateVersion7();
        var paymentSourceId = Id("31");
        var existingPaymentSourceId = Id("32");
        await Execute(target, "INSERT INTO public.clients(id) VALUES ($1)", clientId);
        await Execute(target, "INSERT INTO public.services(id) VALUES ($1)", serviceId);
        await Execute(target, "INSERT INTO public.staff_access_state(staff_id,role) VALUES ($1,'superuser')", authorId);
        await Execute(target, """
            INSERT INTO public.import_id_map(source_table,source_id,part,target_id)
            VALUES ('Clients',decode(repeat('21',16),'hex'),'',$1),
                ('Services',decode(repeat('22',16),'hex'),'',$2),
                ('Payments',$3,'',$4),
                ('Payments',$5,'',$6),
                ('ClientSources',decode(repeat('23',16),'hex'),'',$7)
            """, clientId, serviceId, paymentSourceId, orphanTargetId,
            existingPaymentSourceId, existingPaymentId, otherMappingTargetId);
        await Execute(target, """
            INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,
                paid_at,recorded_at,protected_request_fingerprint)
            VALUES ($1,$2,$3,$4,1,12.5,12.5,'2025-01-01T00:00:00Z','2025-01-01T00:00:00Z','existing')
            """, existingPaymentId, clientId, serviceId, authorId);
        await Execute(source, """
            INSERT INTO public."ServicePriceHistory" VALUES
                (decode(repeat('71',16),'hex'),decode(repeat('22',16),'hex'),'2024-01-01T00:00:00Z',5)
            """);
        await Execute(source, """
            INSERT INTO public."Payments" VALUES
                ($1,decode(repeat('21',16),'hex'),decode(repeat('22',16),'hex'),10,
                    '2025-01-02T03:04:05Z','payment after mapping cleanup')
            """, paymentSourceId);

        using var protector = Protector();
        var beforeRepair = await PaymentImport.RunAsync(source, target, protector, Token);

        Assert.False(beforeRepair.Complete);
        Assert.Equal("mapped_target_payment_missing", Assert.Single(beforeRepair.Issues).Code);
        Assert.Equal(0, beforeRepair.PaymentsInserted);

        await ApplyMigrationFile(target, "0035_ClearOrphanPaymentImportMappings.sql");

        Assert.Equal(0L, await Scalar<long>(target,
            "SELECT count(*) FROM public.import_id_map WHERE source_table='Payments' AND source_id=$1", paymentSourceId));
        Assert.Equal(existingPaymentId, await Scalar<Guid>(target,
            "SELECT target_id FROM public.import_id_map WHERE source_table='Payments' AND source_id=$1", existingPaymentSourceId));
        Assert.Equal(otherMappingTargetId, await Scalar<Guid>(target,
            "SELECT target_id FROM public.import_id_map WHERE source_table='ClientSources'"));
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.payments"));

        var imported = await PaymentImport.RunAsync(source, target, protector, Token);
        var importedId = await Scalar<Guid>(target,
            "SELECT target_id FROM public.import_id_map WHERE source_table='Payments' AND source_id=$1", paymentSourceId);
        var replay = await PaymentImport.RunAsync(source, target, protector, Token);

        Assert.True(imported.Complete);
        Assert.Equal(1, imported.PaymentsInserted);
        Assert.NotEqual(orphanTargetId, importedId);
        Assert.Equal(2L, await Scalar<long>(target, "SELECT count(*) FROM public.payments"));
        Assert.Equal(existingPaymentId, await Scalar<Guid>(target, "SELECT id FROM public.payments WHERE amount=12.5"));
        Assert.True(replay.Complete);
        Assert.Equal(1, replay.PaymentsMatched);
    }

    private static byte[] Id(string pair) => Convert.FromHexString(string.Concat(Enumerable.Repeat(pair, 16)));

    private static PersonalDataProtector Protector() => new("test", new Dictionary<string, string>
    {
        ["test"] = Convert.ToBase64String(new byte[32])
    });

    private static async Task ApplyMigrationFile(NpgsqlConnection connection, string name)
    {
        var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", name), Token);
        await Execute(connection, sql);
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
