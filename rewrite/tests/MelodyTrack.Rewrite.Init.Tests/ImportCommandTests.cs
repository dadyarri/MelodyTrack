using System.Security.Cryptography;
using MelodyTrack.Rewrite.Init.Import;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class ImportCommandTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public Task Run_AllImplementedBlocks_ReplaysWithoutDuplicateEntities() => WithDatabases(async (configuration, target) =>
    {
        var first = await ImportCommand.RunAsync(configuration, target, NullLogger.Instance, Token);
        var ids = await Scalar<Guid[]>(target, "SELECT ARRAY(SELECT target_id FROM public.import_id_map ORDER BY source_table,source_id,part)");

        var replay = await ImportCommand.RunAsync(configuration, target, NullLogger.Instance, Token);

        Assert.Equal(0, first);
        Assert.Equal(0, replay);
        Assert.Equal(11, ids.Length);
        Assert.Equal(ids, await Scalar<Guid[]>(target, "SELECT ARRAY(SELECT target_id FROM public.import_id_map ORDER BY source_table,source_id,part)"));
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.client_sources"));
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.clients"));
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.client_contacts"));
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.expense_categories WHERE name='Office' AND has_been_used"));
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.services WHERE name='Piano' AND duration_minutes=60 AND NOT is_archived"));
        Assert.Equal(1250.50m, await Scalar<decimal>(target, "SELECT amount FROM public.service_prices"));
        Assert.Equal(2501m, await Scalar<decimal>(target, "SELECT amount FROM public.payments"));
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.payments WHERE quantity=2 AND unit_price=1250.50"));
    });

    [Fact]
    public Task Run_PaidConsultation_ResolvesServiceAndImportsLinkedPaymentIdempotently() =>
        WithDatabases(async (configuration, target) =>
        {
            await using var source = new NpgsqlConnection(configuration.GetConnectionString("OldDatabase"));
            await source.OpenAsync(Token);
            await Execute(source, "UPDATE public.\"Services\" SET \"IsConsultation\"=true");

            var first = await ImportCommand.RunAsync(configuration, target, NullLogger.Instance, Token);
            var replay = await ImportCommand.RunAsync(configuration, target, NullLogger.Instance, Token);

            Assert.Equal(0, first);
            Assert.Equal(0, replay);
            Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.payments"));
            Assert.Equal(2501m, await Scalar<decimal>(target, "SELECT amount FROM public.payments"));
            Assert.Equal(2L, await Scalar<long>(target, "SELECT count(*) FROM public.service_prices"));
            Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.service_import_provenance WHERE consultation_zero_effective_from IS NOT NULL"));
        });

    [Fact]
    public Task Run_ClientBlockRequiresManualResolution_ImportsIndependentCategoriesAndReturnsPartial() =>
        WithDatabases(async (configuration, target) =>
        {
            await using var source = new NpgsqlConnection(configuration.GetConnectionString("OldDatabase"));
            await source.OpenAsync(Token);
            await Execute(source, "UPDATE public.\"ClientSources\" SET \"Name\"=' '");

            var result = await ImportCommand.RunAsync(configuration, target, NullLogger.Instance, Token);

            Assert.Equal(2, result);
            Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.clients"));
            Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.expense_categories"));
            Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.import_id_map WHERE source_table='ExpenseCategories'"));
            Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.services"));
        });

    [Fact]
    public Task Run_ServiceHistoryRequiresManualResolution_PreservesCompletedBlocksAndReturnsPartial() =>
        WithDatabases(async (configuration, target) =>
        {
            await using var source = new NpgsqlConnection(configuration.GetConnectionString("OldDatabase"));
            await source.OpenAsync(Token);
            await Execute(source, "UPDATE public.\"ServicePriceHistory\" SET \"Price\"=1.001");

            var result = await ImportCommand.RunAsync(configuration, target, NullLogger.Instance, Token);

            Assert.Equal(2, result);
            Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.clients"));
            Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.expense_categories"));
            Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.services"));
            Assert.Equal(0L, await Scalar<long>(target,
                "SELECT count(*) FROM public.import_id_map WHERE source_table IN ('Services','ServicePriceHistory')"));
        });

    private async Task WithDatabases(Func<IConfiguration, NpgsqlConnection, Task> scenario)
    {
        var sourceConnectionString = await fixture.CreateDatabaseAsync(Token);
        await using var source = new NpgsqlConnection(sourceConnectionString);
        await source.OpenAsync(Token);
        await Execute(source, """
            CREATE TABLE public."ClientSources" ("Id" bytea PRIMARY KEY, "Name" text NOT NULL);
            CREATE TABLE public."ClientContacts" ("Id" bytea PRIMARY KEY, "Phone" text, "Email" text, "Telegram" text, "Vk" text);
            CREATE TABLE public."Clients" ("Id" bytea PRIMARY KEY, "FirstName" text NOT NULL, "LastName" text NOT NULL,
                "Patronymic" text, "ContactsId" bytea NOT NULL, "SourceId" bytea, "DateOfBirth" date,
                "CreatedAtUtc" timestamptz NOT NULL, "IsLeadClosed" boolean NOT NULL);
            CREATE TABLE public."ExpenseCategories" ("Id" bytea PRIMARY KEY, "Name" text NOT NULL);
            CREATE TABLE public."Expenses" ("Id" bytea PRIMARY KEY, "CategoryId" bytea);
            CREATE TABLE public."Services" ("Id" bytea PRIMARY KEY, "Name" text NOT NULL,
                "PublicName" text, "Description" text, "IsConsultation" boolean NOT NULL);
            CREATE TABLE public."ServicePriceHistory" ("Id" bytea PRIMARY KEY,
                "ServiceId" bytea NOT NULL, "EffectiveDate" timestamptz NOT NULL, "Price" numeric NOT NULL);
            CREATE TABLE public."Payments" ("Id" bytea PRIMARY KEY, "ClientId" bytea NOT NULL,
                "ServiceId" bytea, "Amount" numeric NOT NULL, "Date" timestamptz NOT NULL,
                "Description" varchar(200) NOT NULL);
            INSERT INTO public."ClientSources" VALUES (decode(repeat('11',16),'hex'),'Referral');
            INSERT INTO public."ClientContacts" ("Id","Email") VALUES (decode(repeat('21',16),'hex'),'person@example.test');
            INSERT INTO public."Clients" VALUES
                (decode(repeat('31',16),'hex'),'First','Last',null,decode(repeat('21',16),'hex'),
                 decode(repeat('11',16),'hex'),null,'2026-01-01T12:00:00Z',false);
            INSERT INTO public."ExpenseCategories" VALUES (decode(repeat('41',16),'hex'),'Office');
            INSERT INTO public."Expenses" VALUES (decode(repeat('51',16),'hex'),decode(repeat('41',16),'hex'));
            INSERT INTO public."Services" VALUES (decode(repeat('61',16),'hex'),'Piano',null,'Legacy description',false);
            INSERT INTO public."ServicePriceHistory" VALUES
                (decode(repeat('71',16),'hex'),decode(repeat('61',16),'hex'),'2025-01-01T12:00:00Z',1250.50);
            INSERT INTO public."Payments" VALUES
                (decode(repeat('81',16),'hex'),decode(repeat('31',16),'hex'),decode(repeat('61',16),'hex'),
                 2501,'2026-01-02T12:00:00Z','Historical payment');
            """);
        await using var target = new NpgsqlConnection(await fixture.CreateDatabaseAsync(Token));
        await target.OpenAsync(Token);
        foreach (var migration in new[]
        {
            "0001_CreateClients.sql", "0002_CreateImportMappings.sql", "0003_CreateClientNotesHistory.sql", "0006_CreateExpenses.sql",
            "0008_CreateStaffPermissions.sql", "0014_UnifyClientWorkState.sql",
            "0019_TrackContactKindUse.sql", "0020_TrackExpenseCategoryUse.sql", "0021_EnableExpenseCategoryImport.sql",
            "0023_CreateServicesCatalogue.sql", "0024_AddContactKindIcons.sql", "0025_AddContactKindConversions.sql",
            "0026_AddServiceCatalogueCommands.sql", "0027_EnableServiceImport.sql", "0029_CreatePayments.sql",
            "0030_EnablePaymentImport.sql", "0032_TrackConsultationImportResolution.sql", "0033_UnifyPayments.sql",
            "0034_UnifyContactKindImportMappings.sql", "0035_ClearOrphanPaymentImportMappings.sql",
            "0036_AddPaymentDeletePermission.sql", "0037_AddPaymentRevisionsAndReceipts.sql"
        })
            await Execute(target, await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token));
        await Execute(target, "INSERT INTO public.staff_access_state(staff_id,role) VALUES ('11111111-1111-4111-8111-111111111111','superuser')");
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["ConnectionStrings:OldDatabase"] = sourceConnectionString,
            ["Import:LegacyKeys:test"] = "synthetic-legacy-key-at-least-32-characters",
            ["PersonalData:CurrentKeyVersion"] = "test",
            ["PersonalData:Keys:test"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))
        }).Build();

        await scenario(configuration, target);
    }

    private static async Task Execute(NpgsqlConnection connection, string sql)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync(Token);
    }

    private static async Task<T> Scalar<T>(NpgsqlConnection connection, string sql)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        return (T)(await command.ExecuteScalarAsync(Token))!;
    }
}
