using MelodyTrack.Rewrite.Init.Import;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class ServiceImportTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public Task Run_ReplayPreservesDescriptionAndMapsEachHistoricalPrice() => WithDatabases(async (source, target) =>
    {
        await AddService(source, "11", "Piano", "Piano", "Legacy description", false);
        await AddPrice(source, "21", "11", "2024-01-01T00:00:00Z", "100.25");
        await AddPrice(source, "22", "11", "2025-01-01T00:00:00Z", "125.50");
        await Execute(source, "SET default_transaction_read_only=on");

        var first = await ServiceImport.RunAsync(source, target, Token);
        var serviceId = await Scalar<Guid>(target, "SELECT target_id FROM public.import_id_map WHERE source_table='Services'");
        var serviceMapIds = await Scalar<Guid[]>(target, "SELECT ARRAY(SELECT target_id FROM public.import_id_map WHERE source_table='ServicePriceHistory' ORDER BY source_id)");
        var replay = await ServiceImport.RunAsync(source, target, Token);

        Assert.True(first.Complete);
        Assert.Equal(1, first.ServicesInserted);
        Assert.Equal(2, first.PricesInserted);
        Assert.True(replay.Complete);
        Assert.Equal(1, replay.ServicesMatched);
        Assert.Equal(serviceId, await Scalar<Guid>(target, "SELECT id FROM public.services"));
        Assert.Equal(serviceMapIds, await Scalar<Guid[]>(target, "SELECT ARRAY(SELECT target_id FROM public.import_id_map WHERE source_table='ServicePriceHistory' ORDER BY source_id)"));
        Assert.Equal("Piano", await Scalar<string>(target, "SELECT public_name FROM public.services WHERE id=$1", serviceId));
        Assert.Equal("Legacy description", await Scalar<string>(target, "SELECT description FROM public.service_import_provenance WHERE service_id=$1", serviceId));
        Assert.Equal(2L, await Scalar<long>(target, "SELECT count(*) FROM public.service_prices WHERE service_id=$1", serviceId));
        Assert.Equal(2L, await Scalar<long>(target, "SELECT count(*) FROM public.service_price_import_provenance"));
        Assert.Equal("on", await Scalar<string>(source, "SHOW default_transaction_read_only"));
    });

    [Fact]
    public Task Run_DuplicateDatesRemainManualWhileConsultationIsResolvedIndependently() => WithDatabases(async (source, target) =>
    {
        await AddService(source, "31", "Piano", null, null, false);
        await AddPrice(source, "41", "31", "2025-01-01T00:00:00Z", "100");
        await AddPrice(source, "42", "31", "2025-01-01T00:00:00Z", "100");
        await AddService(source, "32", "Consultation", null, null, true);
        await AddPrice(source, "43", "32", "2025-01-01T00:00:00Z", "10");

        var report = await ServiceImport.RunAsync(source, target, Token);

        Assert.False(report.Complete);
        Assert.Contains(report.Issues, issue => issue.Code == "duplicate_effective_date");
        Assert.Equal(1, report.ConsultationZeroPricesAdded);
        Assert.Equal("Consultation", await Scalar<string>(target, "SELECT name FROM public.services"));
        Assert.Equal(2L, await Scalar<long>(target, "SELECT count(*) FROM public.import_id_map WHERE source_table IN ('Services','ServicePriceHistory')"));
        Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.import_id_map WHERE source_table='Services' AND source_id=decode(repeat('31',16),'hex')"));
    });

    [Fact]
    public Task Run_PaidConsultationPreservesHistoryAndAddsOneStableZeroPrice() => WithDatabases(async (source, target) =>
    {
        await AddService(source, "33", "Consultation", null, null, true);
        await AddPrice(source, "44", "33", "2025-01-01T00:00:00Z", "10");
        await AddPrice(source, "45", "33", "2099-01-01T00:00:00Z", "20");
        var before = await Scalar<DateTime>(target, "SELECT clock_timestamp()");

        var first = await ServiceImport.RunAsync(source, target, Token);
        var resolution = await Scalar<DateTime>(target, "SELECT consultation_zero_effective_from FROM public.service_import_provenance");
        var replay = await ServiceImport.RunAsync(source, target, Token);

        Assert.True(first.Complete);
        Assert.True(replay.Complete);
        Assert.Equal(3, first.PricesInserted);
        Assert.Equal(1, first.ConsultationZeroPricesAdded);
        Assert.Equal(0, replay.ConsultationZeroPricesAdded);
        Assert.Equal(1, replay.ServicesMatched);
        Assert.InRange(resolution, before, await Scalar<DateTime>(target, "SELECT clock_timestamp()"));
        Assert.Equal(resolution, await Scalar<DateTime>(target, "SELECT consultation_zero_effective_from FROM public.service_import_provenance"));
        Assert.Equal(3L, await Scalar<long>(target, "SELECT count(*) FROM public.service_prices"));
        Assert.Equal(2L, await Scalar<long>(target, "SELECT count(*) FROM public.service_price_import_provenance"));
        Assert.Equal(0m, await Scalar<decimal>(target, "SELECT amount FROM public.service_prices WHERE effective_from<=clock_timestamp() ORDER BY effective_from DESC LIMIT 1"));
        Assert.Equal(10m, await Scalar<decimal>(target, "SELECT amount FROM public.service_prices WHERE effective_from='2025-01-01T00:00:00Z'"));
        Assert.Equal(20m, await Scalar<decimal>(target, "SELECT amount FROM public.service_prices WHERE effective_from='2099-01-01T00:00:00Z'"));
        Assert.Equal(2L, await Scalar<long>(source, "SELECT count(*) FROM public.\"ServicePriceHistory\""));

        await Execute(target, "UPDATE public.service_import_provenance SET consultation_zero_effective_from=NULL");
        var changed = await ServiceImport.RunAsync(source, target, Token);
        Assert.Contains(changed.Issues, issue => issue.Code == "target_service_differs");
        Assert.Equal(3L, await Scalar<long>(target, "SELECT count(*) FROM public.service_prices"));
        Assert.Equal(0m, await Scalar<decimal>(target, "SELECT amount FROM public.service_prices WHERE effective_from=$1", resolution));
        Assert.True(await Scalar<bool>(target, "SELECT consultation_zero_effective_from IS NULL FROM public.service_import_provenance"));
    });

    [Fact]
    public Task Run_FreeConsultationDoesNotAddSyntheticPrice() => WithDatabases(async (source, target) =>
    {
        await AddService(source, "34", "Consultation", null, null, true);
        await AddPrice(source, "46", "34", "2025-01-01T00:00:00Z", "0");

        var report = await ServiceImport.RunAsync(source, target, Token);

        Assert.True(report.Complete);
        Assert.Equal(0, report.ConsultationZeroPricesAdded);
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.service_prices"));
        Assert.True(await Scalar<bool>(target, "SELECT consultation_zero_effective_from IS NULL FROM public.service_import_provenance"));
    });

    [Fact]
    public Task Run_InvalidPriceDateDoesNotCreatePartialService() => WithDatabases(async (source, target) =>
    {
        await AddService(source, "51", "Piano", null, "description", false);
        await AddPrice(source, "61", "51", "infinity", "100");
        await AddService(source, "52", "Cello", null, null, false);
        await AddPrice(source, "62", "52", "2025-01-01T00:00:00Z", "0.00000000000000000000000000001");
        await AddService(source, "53", "Violin", null, null, false);
        await AddPrice(source, "63", "53", "2025-01-01T00:00:00Z", "79228162514264337593543950334.99");

        var report = await ServiceImport.RunAsync(source, target, Token);

        Assert.False(report.Complete);
        Assert.Contains(report.Issues, issue => issue.Code == "invalid_effective_date");
        Assert.Equal(2, report.Issues.Count(issue => issue.Code == "invalid_price"));
        Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.services"));
        Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.service_import_provenance"));
    });

    [Fact]
    public Task Run_LatePriceMappingConflictRollsBackOnlyThatService() => WithDatabases(async (source, target) =>
    {
        await AddService(source, "91", "Piano", null, "description", false);
        await AddPrice(source, "a1", "91", "2025-01-01T00:00:00Z", "100");
        await AddService(source, "92", "Cello", null, null, false);
        await AddPrice(source, "a2", "92", "2025-01-01T00:00:00Z", "200");
        var reservedMappingId = Guid.CreateVersion7();
        await Execute(target, "INSERT INTO public.import_id_map(source_table,source_id,part,target_id) VALUES ('ServicePriceHistory',decode(repeat('a1',16),'hex'),'',$1)", reservedMappingId);

        var report = await ServiceImport.RunAsync(source, target, Token);

        Assert.False(report.Complete);
        Assert.Contains(report.Issues, issue => issue.Code == "mapped_target_price_conflict");
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.services"));
        Assert.Equal("Cello", await Scalar<string>(target, "SELECT name FROM public.services"));
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.service_prices"));
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.service_import_provenance"));
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.service_price_import_provenance"));
        Assert.Equal(reservedMappingId, await Scalar<Guid>(target,
            "SELECT target_id FROM public.import_id_map WHERE source_table='ServicePriceHistory' AND source_id=decode(repeat('a1',16),'hex')"));
        Assert.Equal(0L, await Scalar<long>(target,
            "SELECT count(*) FROM public.import_id_map WHERE source_table='Services' AND source_id=decode(repeat('91',16),'hex')"));
    });

    [Fact]
    public Task Run_ReplayWithEditedTargetReportsConflictWithoutOverwriting() => WithDatabases(async (source, target) =>
    {
        await AddService(source, "71", "Piano", null, "source description", false);
        await AddPrice(source, "81", "71", "2025-01-01T00:00:00Z", "100");
        Assert.True((await ServiceImport.RunAsync(source, target, Token)).Complete);
        await Execute(target, "UPDATE public.services SET name='Edited' WHERE id=(SELECT target_id FROM public.import_id_map WHERE source_table='Services')");

        var replay = await ServiceImport.RunAsync(source, target, Token);

        Assert.False(replay.Complete);
        Assert.Contains(replay.Issues, issue => issue.Code == "target_service_differs");
        Assert.Equal("Edited", await Scalar<string>(target, "SELECT name FROM public.services"));
        Assert.Equal("source description", await Scalar<string>(target, "SELECT description FROM public.service_import_provenance"));
    });

    private async Task WithDatabases(Func<NpgsqlConnection, NpgsqlConnection, Task> scenario)
    {
        await using var source = new NpgsqlConnection(await fixture.CreateDatabaseAsync(Token));
        await source.OpenAsync(Token);
        await Execute(source, """
            CREATE TABLE public."Services" ("Id" bytea PRIMARY KEY, "Name" text NOT NULL,
                "PublicName" text, "Description" text, "IsConsultation" boolean NOT NULL);
            CREATE TABLE public."ServicePriceHistory" ("Id" bytea PRIMARY KEY,
                "ServiceId" bytea NOT NULL, "EffectiveDate" timestamptz NOT NULL, "Price" numeric NOT NULL)
            """);

        await using var target = new NpgsqlConnection(await fixture.CreateDatabaseAsync(Token));
        await target.OpenAsync(Token);
        foreach (var migration in new[]
        {
            "0001_CreateClients.sql", "0002_CreateImportMappings.sql", "0003_CreateClientNotesHistory.sql", "0006_CreateExpenses.sql",
            "0008_CreateStaffPermissions.sql", "0014_UnifyClientWorkState.sql", "0019_TrackContactKindUse.sql",
            "0020_TrackExpenseCategoryUse.sql", "0021_EnableExpenseCategoryImport.sql", "0023_CreateServicesCatalogue.sql",
            "0024_AddContactKindIcons.sql", "0025_AddContactKindConversions.sql", "0026_AddServiceCatalogueCommands.sql",
            "0027_EnableServiceImport.sql", "0032_TrackConsultationImportResolution.sql"
        })
            await Execute(target, await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token));

        await scenario(source, target);
    }

    private static Task AddService(NpgsqlConnection source, string id, string name, string? publicName, string? description, bool consultation) =>
        Execute(source, "INSERT INTO public.\"Services\" VALUES (decode(repeat($1,16),'hex'),$2,$3,$4,$5)", id, name, Db(publicName), Db(description), consultation);

    private static Task AddPrice(NpgsqlConnection source, string id, string serviceId, string effectiveDate, string amount) =>
        Execute(source, "INSERT INTO public.\"ServicePriceHistory\" VALUES (decode(repeat($1,16),'hex'),decode(repeat($2,16),'hex'),$3::timestamptz,$4::numeric)", id, serviceId, effectiveDate, amount);

    private static object Db(string? value) => value is null ? DBNull.Value : value;

    private static async Task Execute(NpgsqlConnection connection, string sql, params object[] parameters)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var parameter in parameters)
        {
            if (parameter is DBNull) command.Parameters.Add(new NpgsqlParameter { Value = DBNull.Value, NpgsqlDbType = NpgsqlTypes.NpgsqlDbType.Unknown });
            else command.Parameters.AddWithValue(parameter);
        }
        await command.ExecuteNonQueryAsync(Token);
    }

    private static async Task<T> Scalar<T>(NpgsqlConnection connection, string sql, params object[] parameters)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var parameter in parameters) command.Parameters.AddWithValue(parameter);
        return (T)(await command.ExecuteScalarAsync(Token))!;
    }
}
