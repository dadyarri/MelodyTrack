using MelodyTrack.Rewrite.Init.Import;
using MelodyTrack.Rewrite.Persistence.Security;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class PaymentImportTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public Task Run_ImportsPaymentIntoSharedTableWithoutInventingConditions() => WithDatabases(async (source, target) =>
    {
        var mapping = await SeedMappings(target, withService: true);
        await AddPrice(source, "71", "22", "2024-01-01T00:00:00Z", "5.05");
        await AddPayment(source, "11", "21", "22", "15.15", "2025-01-02T03:04:05Z", "old plaintext comment");
        await Execute(source, "SET default_transaction_read_only=on");
        using var protector = Protector();

        var first = await PaymentImport.RunAsync(source, target, protector, Token);
        var targetId = await Scalar<Guid>(target, "SELECT target_id FROM public.import_id_map WHERE source_table='Payments'");
        var protectedComment = await Scalar<string>(target, "SELECT protected_comment FROM public.payments WHERE id=$1", targetId);
        var replay = await PaymentImport.RunAsync(source, target, protector, Token);

        Assert.True(first.Complete);
        Assert.Equal(1, first.PaymentsInserted);
        Assert.Equal(15.15m, await Scalar<decimal>(target, "SELECT amount FROM public.payments WHERE id=$1", targetId));
        Assert.Equal(mapping.Service!.Value, await Scalar<Guid>(target, "SELECT service_id FROM public.payments WHERE id=$1", targetId));
        Assert.Equal(3, await Scalar<int>(target, "SELECT quantity FROM public.payments WHERE id=$1", targetId));
        Assert.Equal(5.05m, await Scalar<decimal>(target, "SELECT unit_price FROM public.payments WHERE id=$1", targetId));
        Assert.True(await Scalar<bool>(target, "SELECT protected_request_fingerprint IS NULL FROM public.payments WHERE id=$1", targetId));
        Assert.True(await Scalar<bool>(target, "SELECT recorded_at>=paid_at FROM public.payments WHERE id=$1", targetId));
        Assert.True(await Scalar<bool>(target, "SELECT EXISTS (SELECT 1 FROM public.staff_access_state WHERE staff_id=(SELECT author_staff_id FROM public.payments WHERE id=$1) AND role='superuser')", targetId));
        Assert.NotEqual("old plaintext comment", protectedComment);
        Assert.Equal("old plaintext comment", protector.Unprotect(protectedComment, $"payments/{targetId:N}/comment"));
        Assert.True(replay.Complete);
        Assert.Equal(1, replay.PaymentsMatched);
        Assert.Equal("on", await Scalar<string>(source, "SHOW default_transaction_read_only"));
        Assert.Equal(mapping.Client, await Scalar<Guid>(target, "SELECT client_id FROM public.payments WHERE id=$1", targetId));
        Assert.False(await Scalar<bool>(target, "SELECT to_regclass('public.imported_payments') IS NOT NULL"));
    });

    [Fact]
    public Task Run_ChangedTargetIsNotOverwritten() => WithDatabases(async (source, target) =>
    {
        await SeedMappings(target, withService: true);
        await AddPrice(source, "72", "22", "2024-01-01T00:00:00Z", "5.05");
        await AddPayment(source, "31", "21", "22", "15.15", "2025-01-02T03:04:05Z", "comment");
        using var protector = Protector();
        Assert.True((await PaymentImport.RunAsync(source, target, protector, Token)).Complete);
        await Execute(target, "UPDATE public.payments SET quantity=1,unit_price=15.15 WHERE id=(SELECT target_id FROM public.import_id_map WHERE source_table='Payments')");

        var report = await PaymentImport.RunAsync(source, target, protector, Token);

        Assert.Contains(report.Issues, issue => issue.Code == "target_payment_differs");
        Assert.Equal(1, await Scalar<int>(target, "SELECT quantity FROM public.payments"));
    });

    [Fact]
    public Task Run_InvalidRowsAndPrecisionDoNotCreateMappingsAndOtherRowsContinue() => WithDatabases(async (source, target) =>
    {
        await SeedMappings(target, withService: true);
        await AddPrice(source, "73", "22", "2024-01-01T00:00:00Z", "10");
        await AddPayment(source, "41", "21", "22", "1.234", "2025-01-02T03:04:05Z", "precision");
        await AddPayment(source, "42", "99", "22", "-1", "2025-01-02T03:04:05Z", "negative and unmapped");
        await AddPayment(source, "43", "21", "22", "0", "infinity", "invalid date");
        await AddPayment(source, "45", "99", "22", "10", "2025-01-02T03:04:05Z", "unmapped client");
        await AddPayment(source, "44", "21", "22", "10", "2025-01-02T03:04:05Z", "valid");
        await AddPayment(source, "46", "99", null, "-1", "infinity", "silently skipped");
        using var protector = Protector();

        var report = await PaymentImport.RunAsync(source, target, protector, Token);

        Assert.Contains(report.Issues, issue => issue.Code == "invalid_amount");
        Assert.Contains(report.Issues, issue => issue.Code == "negative_amount");
        Assert.Contains(report.Issues, issue => issue.Code == "unmapped_client");
        Assert.Contains(report.Issues, issue => issue.Code == "invalid_date");
        Assert.Equal(1, report.PaymentsInserted);
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.payments"));
        Assert.DoesNotContain(report.Issues, issue => issue.RowNumber == 6);
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.import_id_map WHERE source_table='Payments'"));
    });

    [Fact]
    public Task Run_UsesLatestPriceEffectiveAtPaymentDateIncludingExactBoundary() => WithDatabases(async (source, target) =>
    {
        await SeedMappings(target, withService: true);
        await AddPrice(source, "74", "22", "2024-01-01T00:00:00Z", "5");
        await AddPrice(source, "75", "22", "2025-01-02T03:04:05Z", "7.5");
        await AddPrice(source, "76", "22", "2025-01-03T00:00:00Z", "100");
        await AddPayment(source, "47", "21", "22", "15", "2025-01-02T03:04:05Z", "exact boundary");
        using var protector = Protector();

        var report = await PaymentImport.RunAsync(source, target, protector, Token);
        var targetId = await Scalar<Guid>(target, "SELECT target_id FROM public.import_id_map WHERE source_table='Payments'");

        Assert.True(report.Complete);
        Assert.Equal(2, await Scalar<int>(target, "SELECT quantity FROM public.payments WHERE id=$1", targetId));
        Assert.Equal(7.5m, await Scalar<decimal>(target, "SELECT unit_price FROM public.payments WHERE id=$1", targetId));
        Assert.Equal(15m, await Scalar<decimal>(target, "SELECT amount FROM public.payments WHERE id=$1", targetId));
    });

    [Fact]
    public Task Run_PaymentBetweenPricesUsesLastEffectivePriceAndDoesNotUseFuturePrice() =>
        WithDatabases(async (source, target) =>
        {
            await SeedMappings(target, withService: true);
            await AddPrice(source, "77", "22", "2024-01-01T00:00:00Z", "5");
            await AddPrice(source, "78", "22", "2025-01-03T00:00:00Z", "10");
            await AddPayment(source, "48", "21", "22", "15", "2025-01-02T03:04:05Z", "between prices");
            using var protector = Protector();

            var report = await PaymentImport.RunAsync(source, target, protector, Token);
            var targetId = await Scalar<Guid>(target, "SELECT target_id FROM public.import_id_map WHERE source_table='Payments'");

            Assert.True(report.Complete);
            Assert.Equal(3, await Scalar<int>(target, "SELECT quantity FROM public.payments WHERE id=$1", targetId));
            Assert.Equal(5m, await Scalar<decimal>(target, "SELECT unit_price FROM public.payments WHERE id=$1", targetId));
        });

    [Theory]
    [InlineData("1500", "1000", "quantity_requires_manual_resolution")]
    [InlineData("0", "1000", "quantity_requires_manual_resolution")]
    [InlineData("2147483648", "1", "quantity_requires_manual_resolution")]
    [InlineData("10", "0", "zero_historical_price")]
    public Task Run_UnrecoverableConditionsRequireManualResolution(string amount, string price, string expectedIssue) =>
        WithDatabases(async (source, target) =>
        {
            await SeedMappings(target, withService: true);
            await AddPrice(source, "79", "22", "2024-01-01T00:00:00Z", price);
            await AddPayment(source, "49", "21", "22", amount, "2025-01-02T03:04:05Z", "unresolved conditions");
            using var protector = Protector();

            var report = await PaymentImport.RunAsync(source, target, protector, Token);

            Assert.Contains(report.Issues, issue => issue.Code == expectedIssue
                && issue.Field == (expectedIssue == "zero_historical_price" ? "UnitPrice" : "Quantity"));
            Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.payments"));
            Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.import_id_map WHERE source_table='Payments'"));
        });

    [Fact]
    public Task Run_MissingPriceAtPaymentDateDoesNotUseFuturePrice() => WithDatabases(async (source, target) =>
    {
        await SeedMappings(target, withService: true);
        await AddPrice(source, "80", "22", "2025-01-03T00:00:00Z", "10");
        await AddPayment(source, "50", "21", "22", "20", "2025-01-02T03:04:05Z", "no price yet");
        using var protector = Protector();

        var report = await PaymentImport.RunAsync(source, target, protector, Token);

        Assert.Contains(report.Issues, issue => issue.Code == "missing_price_at_payment_date");
        Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.payments"));
    });

    [Theory]
    [InlineData("-1", "invalid_historical_price")]
    [InlineData("1.234", "invalid_historical_price")]
    public Task Run_InvalidHistoricalPriceRequiresManualResolution(string price, string expectedIssue) =>
        WithDatabases(async (source, target) =>
        {
            await SeedMappings(target, withService: true);
            await AddPrice(source, "83", "22", "2024-01-01T00:00:00Z", price);
            await AddPayment(source, "52", "21", "22", "10", "2025-01-02T03:04:05Z", "invalid tariff");
            using var protector = Protector();

            var report = await PaymentImport.RunAsync(source, target, protector, Token);

            Assert.Contains(report.Issues, issue => issue.Code == expectedIssue && issue.Field == "UnitPrice");
            Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.payments"));
        });

    [Fact]
    public Task Run_AmbiguousPriceAtLatestEffectiveDateRequiresManualResolution() => WithDatabases(async (source, target) =>
    {
        await SeedMappings(target, withService: true);
        await AddPrice(source, "84", "22", "2024-01-01T00:00:00Z", "5");
        await AddPrice(source, "85", "22", "2024-01-01T00:00:00Z", "10");
        await AddPayment(source, "53", "21", "22", "10", "2025-01-02T03:04:05Z", "ambiguous tariff");
        using var protector = Protector();

        var report = await PaymentImport.RunAsync(source, target, protector, Token);

        Assert.Contains(report.Issues, issue => issue.Code == "ambiguous_historical_price" && issue.Field == "UnitPrice");
        Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.payments"));
        Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.import_id_map WHERE source_table='Payments'"));
    });

    [Fact]
    public Task Run_BackfillsUnknownConditionsAndReplayPreservesThem() => WithDatabases(async (source, target) =>
    {
        var mapping = await SeedMappings(target, withService: true);
        await AddPrice(source, "81", "22", "2024-01-01T00:00:00Z", "5");
        await AddPayment(source, "51", "21", "22", "15", "2025-01-02T03:04:05Z", "backfill");
        var id = Guid.CreateVersion7();
        var author = Guid.CreateVersion7();
        var recordedAt = new DateTimeOffset(2025, 1, 4, 0, 0, 0, TimeSpan.Zero);
        await Execute(target, "INSERT INTO public.staff_access_state(staff_id,role) VALUES ($1,'superuser')", author);
        await Execute(target, "INSERT INTO public.import_id_map(source_table,source_id,part,target_id) VALUES ('Payments',decode(repeat('51',16),'hex'),'',$1)", id);
        using var protector = Protector();
        var protectedComment = protector.Protect("backfill", $"payments/{id:N}/comment")!;
        await Execute(target, "INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,recorded_at,protected_comment,protected_request_fingerprint) VALUES ($1,$2,$3,$4,NULL,NULL,15,'2025-01-02T03:04:05Z',$5,$6,NULL)",
            id, mapping.Client, mapping.Service!.Value, author, recordedAt, protectedComment);

        var backfill = await PaymentImport.RunAsync(source, target, protector, Token);
        var replay = await PaymentImport.RunAsync(source, target, protector, Token);

        Assert.True(backfill.Complete);
        Assert.Equal(1, backfill.PaymentsMatched);
        Assert.True(replay.Complete);
        Assert.Equal(1, replay.PaymentsMatched);
        Assert.Equal(3, await Scalar<int>(target, "SELECT quantity FROM public.payments WHERE id=$1", id));
        Assert.Equal(5m, await Scalar<decimal>(target, "SELECT unit_price FROM public.payments WHERE id=$1", id));
        Assert.Equal(author, await Scalar<Guid>(target, "SELECT author_staff_id FROM public.payments WHERE id=$1", id));
        Assert.Equal(recordedAt.UtcDateTime, await Scalar<DateTime>(target, "SELECT recorded_at FROM public.payments WHERE id=$1", id));
    });

    [Fact]
    public Task Run_NullServiceIsSkippedWithoutMappingIssueOrSuperuserLookup() => WithDatabases(async (source, target) =>
    {
        await SeedMappings(target, withService: false, withSuperuser: false);
        await AddPayment(source, "61", "99", null, "-1", "infinity", "skip");
        using var protector = Protector();

        var report = await PaymentImport.RunAsync(source, target, protector, Token);

        Assert.True(report.Complete);
        Assert.Equal(0, report.PaymentsInserted);
        Assert.Empty(report.Issues);
        Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.payments"));
        Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.import_id_map WHERE source_table='Payments'"));
    });

    [Fact]
    public async Task Migration_UnifiesPaymentsAndPreservesOnlyNativeRows()
    {
        await using var target = new NpgsqlConnection(await fixture.CreateDatabaseAsync(Token));
        await target.OpenAsync(Token);
        await Execute(target, """
            CREATE TABLE public.clients(id uuid PRIMARY KEY);
            CREATE TABLE public.services(id uuid PRIMARY KEY);
            CREATE TYPE public.staff_access_role AS ENUM ('superuser','administrator','teacher');
            CREATE TABLE public.staff_access_state(staff_id uuid PRIMARY KEY, role public.staff_access_role NOT NULL);
            CREATE TABLE public.import_id_map(source_table text NOT NULL CHECK (source_table IN ('Clients','Payments')),
                source_id bytea NOT NULL, part text NOT NULL, target_id uuid PRIMARY KEY, UNIQUE(source_table,source_id,part));
            """);
        await Execute(target, await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", "0029_CreatePayments.sql"), Token));
        await Execute(target, await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", "0030_EnablePaymentImport.sql"), Token));

        var clientId = Guid.CreateVersion7();
        var serviceId = Guid.CreateVersion7();
        var authorId = Guid.CreateVersion7();
        var importedId = Guid.CreateVersion7();
        var nativeId = Guid.CreateVersion7();
        await Execute(target, "INSERT INTO public.clients(id) VALUES ($1)", clientId);
        await Execute(target, "INSERT INTO public.services(id) VALUES ($1)", serviceId);
        await Execute(target, "INSERT INTO public.staff_access_state(staff_id,role) VALUES ($1,'superuser')", authorId);
        await Execute(target, "INSERT INTO public.import_id_map(source_table,source_id,part,target_id) VALUES ('Payments',decode(repeat('11',16),'hex'),'',$1),('Clients',decode(repeat('22',16),'hex'),'',$2)", importedId, clientId);
        await Execute(target, "INSERT INTO public.imported_payments(id,client_id,service_id,author_staff_id,amount,paid_at,protected_comment) VALUES ($1,$2,$3,$4,12.50,'2025-01-01T00:00:00Z','old')",
            importedId, clientId, serviceId, authorId);
        await Execute(target, "INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,recorded_at,protected_comment,protected_request_fingerprint) VALUES ($1,$2,$3,$4,1,10,10,'2025-01-02T00:00:00Z','2025-01-02T00:00:00Z',NULL,'opaque')",
            nativeId, clientId, serviceId, authorId);

        await Execute(target, await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", "0033_UnifyPayments.sql"), Token));

        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.payments"));
        Assert.Equal(nativeId, await Scalar<Guid>(target, "SELECT id FROM public.payments"));
        Assert.False(await Scalar<bool>(target, "SELECT to_regclass('public.imported_payments') IS NOT NULL"));
        Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.import_id_map WHERE source_table='Payments'"));
        Assert.Equal(1L, await Scalar<long>(target, "SELECT count(*) FROM public.import_id_map WHERE source_table='Clients'"));

        var missingService = await Record.ExceptionAsync(() => Execute(target,
            "INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,recorded_at,protected_request_fingerprint) VALUES ($1,$2,NULL,$3,NULL,NULL,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,NULL)",
            Guid.CreateVersion7(), clientId, authorId));
        Assert.Equal(PostgresErrorCodes.NotNullViolation, Assert.IsType<PostgresException>(missingService).SqlState);
        var mismatchedConditions = await Record.ExceptionAsync(() => Execute(target,
            "INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,recorded_at,protected_request_fingerprint) VALUES ($1,$2,$3,$4,1,NULL,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,NULL)",
            Guid.CreateVersion7(), clientId, serviceId, authorId));
        var constraint = Assert.IsType<PostgresException>(mismatchedConditions);
        Assert.Equal(PostgresErrorCodes.CheckViolation, constraint.SqlState);
        Assert.Equal("payments_conditions_pair", constraint.ConstraintName);
    }

    [Fact]
    public Task Run_RequiresExactlyOneActiveSuperuserForNewPayments() => WithDatabases(async (source, target) =>
    {
        await SeedMappings(target, withService: true, withSuperuser: false);
        await AddPrice(source, "82", "22", "2024-01-01T00:00:00Z", "1");
        await AddPayment(source, "51", "21", "22", "1", "2025-01-02T03:04:05Z", "comment");
        using var protector = Protector();
        var missing = await PaymentImport.RunAsync(source, target, protector, Token);
        Assert.Contains(missing.Issues, issue => issue.Code == "active_superuser_count_invalid" && issue.RowNumber == 0);
        Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.import_id_map WHERE source_table='Payments'"));

        await Execute(target, "INSERT INTO public.staff_access_state(staff_id,role) VALUES ($1,'superuser'),($2,'superuser')", Guid.CreateVersion7(), Guid.CreateVersion7());
        var multiple = await PaymentImport.RunAsync(source, target, protector, Token);
        Assert.Contains(multiple.Issues, issue => issue.Code == "active_superuser_count_invalid" && issue.RowNumber == 0);
        Assert.Equal(0L, await Scalar<long>(target, "SELECT count(*) FROM public.payments"));
    });

    [Fact]
    public async Task Run_HonorsCancellationBeforeReading()
    {
        await using var source = new NpgsqlConnection(await fixture.CreateDatabaseAsync(Token));
        await source.OpenAsync(Token);
        await using var target = new NpgsqlConnection(await fixture.CreateDatabaseAsync(Token));
        await target.OpenAsync(Token);
        using var protector = Protector();
        using var cancelled = new CancellationTokenSource();
        cancelled.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => PaymentImport.RunAsync(source, target, protector, cancelled.Token));
    }

    private async Task WithDatabases(Func<NpgsqlConnection, NpgsqlConnection, Task> action)
    {
        await using var source = new NpgsqlConnection(await fixture.CreateDatabaseAsync(Token));
        await source.OpenAsync(Token);
        await Execute(source, "CREATE TABLE public.\"Payments\" (\"Id\" bytea PRIMARY KEY, \"ClientId\" bytea NOT NULL, \"ServiceId\" bytea, \"Amount\" numeric NOT NULL, \"Date\" timestamptz NOT NULL, \"Description\" varchar(200) NOT NULL)");
        await Execute(source, "CREATE TABLE public.\"ServicePriceHistory\" (\"Id\" bytea PRIMARY KEY, \"ServiceId\" bytea NOT NULL, \"EffectiveDate\" timestamptz NOT NULL, \"Price\" numeric NOT NULL)");
        await using var target = new NpgsqlConnection(await fixture.CreateDatabaseAsync(Token));
        await target.OpenAsync(Token);
        await Execute(target, """
            CREATE TABLE public.import_id_map(source_table text NOT NULL CHECK (source_table IN ('ClientSources','Clients','ClientContacts','ExpenseCategories','Services','ServicePriceHistory','Payments')), source_id bytea NOT NULL, part text NOT NULL, target_id uuid PRIMARY KEY, UNIQUE(source_table,source_id,part));
            CREATE TABLE public.clients(id uuid PRIMARY KEY);
            CREATE TABLE public.services(id uuid PRIMARY KEY);
            CREATE TYPE public.staff_access_role AS ENUM ('superuser','administrator','teacher');
            CREATE TABLE public.staff_access_state(staff_id uuid PRIMARY KEY, role public.staff_access_role NOT NULL, is_blocked boolean NOT NULL DEFAULT false, is_archived boolean NOT NULL DEFAULT false);
            """);
        foreach (var migration in new[] { "0029_CreatePayments.sql", "0030_EnablePaymentImport.sql", "0033_UnifyPayments.sql" })
            await Execute(target, await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token));
        await action(source, target);
    }

    private static async Task<(Guid Client, Guid? Service)> SeedMappings(NpgsqlConnection target, bool withService, bool withSuperuser = true)
    {
        var client = Guid.CreateVersion7();
        var service = withService ? Guid.CreateVersion7() : (Guid?)null;
        await Execute(target, "INSERT INTO public.clients(id) VALUES ($1)", client);
        await Execute(target, "INSERT INTO public.import_id_map(source_table,source_id,part,target_id) VALUES ('Clients',decode(repeat('21',16),'hex'),'',$1)", client);
        if (service is Guid sid)
        {
            await Execute(target, "INSERT INTO public.services(id) VALUES ($1)", sid);
            await Execute(target, "INSERT INTO public.import_id_map(source_table,source_id,part,target_id) VALUES ('Services',decode(repeat('22',16),'hex'),'',$1)", sid);
        }
        if (withSuperuser)
            await Execute(target, "INSERT INTO public.staff_access_state(staff_id,role) VALUES ($1,'superuser')", Guid.CreateVersion7());
        return (client, service);
    }

    private static Task AddPayment(NpgsqlConnection source, string id, string clientId, string? serviceId, string amount, string date, string description) =>
        Execute(source, "INSERT INTO public.\"Payments\" VALUES (decode(repeat($1,16),'hex'),decode(repeat($2,16),'hex'),CASE WHEN $3::text IS NULL THEN NULL ELSE decode(repeat($3::text,16),'hex') END,$4::numeric,$5::timestamptz,$6)", id, clientId, (object?)serviceId ?? DBNull.Value, amount, date, description);

    private static Task AddPrice(NpgsqlConnection source, string id, string serviceId, string effectiveDate, string price) =>
        Execute(source, "INSERT INTO public.\"ServicePriceHistory\" VALUES (decode(repeat($1,16),'hex'),decode(repeat($2,16),'hex'),$3::timestamptz,$4::numeric)",
            id, serviceId, effectiveDate, price);

    private static PersonalDataProtector Protector() => new("test", new Dictionary<string, string> { ["test"] = Convert.ToBase64String(new byte[32]) });
    private static async Task Execute(NpgsqlConnection connection, string sql, params object[] parameters)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var parameter in parameters)
            if (parameter is DBNull) command.Parameters.Add(new NpgsqlParameter { Value = DBNull.Value, NpgsqlDbType = NpgsqlTypes.NpgsqlDbType.Unknown });
            else command.Parameters.AddWithValue(parameter);
        await command.ExecuteNonQueryAsync(Token);
    }
    private static async Task<T> Scalar<T>(NpgsqlConnection connection, string sql, params object[] parameters)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var parameter in parameters) command.Parameters.AddWithValue(parameter);
        return (T)(await command.ExecuteScalarAsync(Token))!;
    }
    private static async Task<T?> ScalarNullable<T>(NpgsqlConnection connection, string sql, params object[] parameters) where T : struct
    {
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var parameter in parameters) command.Parameters.AddWithValue(parameter);
        var result = await command.ExecuteScalarAsync(Token);
        return result is null or DBNull ? null : (T)result;
    }
}
