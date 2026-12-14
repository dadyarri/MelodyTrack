using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Init.Import;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Finance;
using MelodyTrack.Rewrite.Persistence.Security;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class PaymentReadStoreTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly StaffId Reader = new(Guid.Parse("019a2c63-8c00-7000-8000-000000009901"));
    private static readonly ClientId Client = new(Guid.Parse("019a2c63-8c00-7000-8000-000000009902"));
    private static readonly ServiceId Service = new(Guid.Parse("019a2c63-8c00-7000-8000-000000009903"));

    [Theory]
    [InlineData("сем ёг")]
    [InlineData("  ЕГОР   СЕМЕНОВ  ")]
    [InlineData("егар семенов")]
    public Task EditOptions_NameSearch_UsesDirectoryMatchingBeforeLimitingOptions(string query) =>
        WithStore(async setup =>
        {
            var paymentId = Guid.CreateVersion7();
            var matchingClient = Guid.CreateVersion7();
            await setup.AddPaymentAsync(paymentId, DateTime.UtcNow, "description");
            await setup.Database.Query("""
                INSERT INTO public.clients(id,first_name,last_name,created_at)
                    SELECT gen_random_uuid(),'Unrelated','AAAA' || number,CURRENT_TIMESTAMP
                    FROM generate_series(1,26) AS number;
                INSERT INTO public.clients(id,first_name,last_name,created_at)
                    VALUES (@id,'Егор','Семёнов',CURRENT_TIMESTAMP);
                """).WithParameter("id", matchingClient).ExecuteAsync(Token);
            var store = new PaymentMaintenanceStore(setup.Database, setup.Protection);

            var result = await store.ReadEditOptionsAsync(paymentId, Reader, query, null, null, Token);

            Assert.True(result.IsSuccess);
            Assert.False(result.Value.ClientOptionsHasMore);
            Assert.Equal(new[] { Client.Value, matchingClient }, result.Value.ClientOptions.Select(option => option.Id));
        });

    [Fact]
    public Task EditOptions_ExactNameMatch_ExcludesFuzzyAlternatives() => WithStore(async setup =>
    {
        var paymentId = Guid.CreateVersion7();
        var matchingClient = Guid.CreateVersion7();
        await setup.AddPaymentAsync(paymentId, DateTime.UtcNow, "description");
        await setup.Database.Query("""
            INSERT INTO public.clients(id,first_name,last_name,created_at) VALUES
                (@id,'Bogdanov','Name',CURRENT_TIMESTAMP),
                (gen_random_uuid(),'Bogdanox','Name',CURRENT_TIMESTAMP),
                (gen_random_uuid(),'Bogdanxx','Name',CURRENT_TIMESTAMP);
            """).WithParameter("id", matchingClient).ExecuteAsync(Token);
        var store = new PaymentMaintenanceStore(setup.Database, setup.Protection);

        var result = await store.ReadEditOptionsAsync(paymentId, Reader, "Bogdanov", null, null, Token);

        Assert.True(result.IsSuccess);
        Assert.Equal(new[] { Client.Value, matchingClient }, result.Value.ClientOptions.Select(option => option.Id));
    });

    [Theory]
    [InlineData(null)]
    [InlineData("Client")]
    [InlineData("no-match")]
    public Task EditOptions_WithOptionalClientSearch_ReturnsPaymentAndCurrentClient(string? clientQuery) =>
        WithStore(async setup =>
        {
            var paymentId = Guid.CreateVersion7();
            await setup.AddPaymentAsync(paymentId, DateTime.UtcNow, "description");
            var store = new PaymentMaintenanceStore(setup.Database, setup.Protection);

            var result = await store.ReadEditOptionsAsync(paymentId, Reader, clientQuery, null, null, Token);

            Assert.True(result.IsSuccess);
            Assert.Equal(paymentId, result.Value.Payment.Id);
            Assert.Equal("description", result.Value.Payment.Comment);
            Assert.Equal(Client.Value, Assert.Single(result.Value.ClientOptions).Id);
            Assert.Equal(Service.Value, Assert.Single(result.Value.Services).Id);
        });

    [Fact]
    public Task Read_ReturnsProtectedRowsNewestFirst() => WithStore(async setup =>
    {
        await setup.AddPaymentAsync(Guid.Parse("019a2c63-8c00-7000-8000-000000009911"), DateTime.UtcNow.AddDays(-2), "older");
        var newest = Guid.Parse("019a2c63-8c00-7000-8000-000000009912");
        await setup.AddPaymentAsync(newest, DateTime.UtcNow.AddDays(-1), "newer");
        var actor = (await setup.Policies.ResolveAsync(Reader, Token)).Value;

        var result = await setup.ReadService.ReadAsync(Client, new(1, 1), actor, Token);

        Assert.True(result.IsSuccess);
        Assert.Equal(2, result.Value.TotalCount);
        Assert.Equal(2, result.Value.TotalPages);
        var item = Assert.Single(result.Value.Items);
        Assert.Equal(newest, item.Id);
        Assert.Equal("Lesson", item.ServiceName);
        Assert.Equal("newer", item.Comment);
        var storedComment = await setup.Database.Query("SELECT protected_comment FROM public.payments WHERE id=@id")
            .WithParameter("id", newest).GetSingleAsync<string>(Token);
        Assert.StartsWith("mtpii:1:", storedComment);
        Assert.NotEqual("newer", storedComment);
    });

    [Fact]
    public Task Read_ReturnsPaymentsAfterImportCleanup() => WithStore(async setup =>
    {
        var payment = Guid.Parse("019a2c63-8c00-7000-8000-000000009913");
        await setup.AddPaymentAsync(payment, DateTime.UtcNow, "known");
        await setup.Database.Query("INSERT INTO public.import_id_map(source_table,source_id,target_id) VALUES ('Clients',@source,@id)")
            .WithParameter("source", new byte[16]).WithParameter("id", Client.Value).ExecuteAsync(Token);
        await using (var connection = await setup.DataSource.OpenConnectionAsync(Token))
        {
            await ImportCommand.CleanupAsync(connection, Token);
            await ImportCommand.CleanupAsync(connection, Token);
        }
        var actor = (await setup.Policies.ResolveAsync(Reader, Token)).Value;

        var result = await setup.ReadService.ReadAsync(Client, new(), actor, Token);

        Assert.True(result.IsSuccess);
        Assert.Equal(payment, Assert.Single(result.Value.Items).Id);
        Assert.Equal("known", result.Value.Items[0].Comment);
    });

    [Fact]
    public Task Read_CurrentlyRestrictedTimeScopeDoesNotExposeFullHistory() => WithStore(async setup =>
    {
        var actor = (await setup.Policies.ResolveAsync(Reader, Token)).Value;
        await setup.Database.Query("UPDATE public.staff_access_state SET role='administrator' WHERE staff_id=@id; UPDATE public.role_permission_policy SET time_scope='today' WHERE role='administrator' AND permission='finance_read'")
            .WithParameter("id", Reader.Value).ExecuteAsync(Token);

        var result = await setup.ReadService.ReadAsync(Client, new(), actor, Token);

        Assert.True(result.IsFailure);
        Assert.IsType<OperationError.Forbidden>(result.Error);
    });

    [Fact]
    public Task Options_UsesKnownPositivePriceAndRejectsArchivedClient() => WithStore(async setup =>
    {
        var actor = (await setup.Policies.ResolveAsync(Reader, Token)).Value;
        var options = await setup.ReadService.ReadOptionsAsync(Client, null, actor, Token);
        Assert.True(options.IsSuccess);
        var option = Assert.Single(options.Value.Services);
        Assert.Equal(Service.Value, option.Id);
        Assert.Equal(10m, option.UnitPrice);

        await setup.Database.Query("UPDATE public.clients SET is_archived=true WHERE id=@id")
            .WithParameter("id", Client.Value).ExecuteAsync(Token);
        var archived = await setup.ReadService.ReadOptionsAsync(Client, null, actor, Token);
        Assert.True(archived.IsFailure);
        Assert.IsType<OperationError.Conflict>(archived.Error);
    });

    [Fact]
    public Task Read_PaymentsWithAndWithoutConditions_PaginateOneHistory() => WithStore(async setup =>
    {
        var newer = Guid.CreateVersion7();
        var older = Guid.CreateVersion7();
        var now = DateTime.UtcNow;
        await setup.AddPaymentAsync(older, now.AddDays(-1), "new model");
        var comment = setup.Protection.Protect("source comment", $"payments/{newer:N}/comment");
        await setup.Database.Query("""
            INSERT INTO public.import_id_map(source_table,source_id,target_id) VALUES ('Payments',@source,@id);
            INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,recorded_at,
                protected_comment,protected_request_fingerprint)
                VALUES (@id,@client,@service,@author,NULL,NULL,123.45,@paidAt,@paidAt,@comment,NULL);
            INSERT INTO public.import_id_map(source_table,source_id,target_id) VALUES ('Clients',@source,@client);
            """).WithParameter("source", Enumerable.Repeat((byte)21, 16).ToArray())
            .WithParameter("id", newer).WithParameter("client", Client.Value).WithParameter("service", Service.Value)
            .WithParameter("author", Reader.Value).WithParameter("paidAt", now).WithParameter("comment", comment)
            .ExecuteAsync(Token);
        var actor = (await setup.Policies.ResolveAsync(Reader, Token)).Value;

        var first = await setup.ReadService.ReadAsync(Client, new(1, 1), actor, Token);
        var second = await setup.ReadService.ReadAsync(Client, new(2, 1), actor, Token);

        Assert.True(first.IsSuccess);
        Assert.Equal(2, first.Value.TotalCount);
        Assert.Equal(2, first.Value.TotalPages);
        var historical = Assert.Single(first.Value.Items);
        Assert.Equal(newer, historical.Id);
        Assert.Equal(Service.Value, historical.ServiceId);
        Assert.Equal("Lesson", historical.ServiceName);
        Assert.Null(historical.Quantity);
        Assert.Null(historical.UnitPrice);
        Assert.Equal(123.45m, historical.Amount);
        Assert.Equal("source comment", historical.Comment);
        Assert.True(second.IsSuccess);
        var regular = Assert.Single(second.Value.Items);
        Assert.Equal(older, regular.Id);
        Assert.Equal(1, regular.Quantity);
    });

    private async Task WithStore(Func<StoreSetup, Task> scenario)
    {
        await using var dataSource = NpgsqlDataSource.Create(await fixture.CreateDatabaseAsync(Token));
        var database = new Database(dataSource);
        foreach (var migration in new[]
        {
            "0001_CreateClients.sql", "0002_CreateImportMappings.sql", "0003_CreateClientNotesHistory.sql",
            "0008_CreateStaffPermissions.sql",
            "0016_CreateClientCardCommands.sql", "0023_CreateServicesCatalogue.sql",
            "0027_EnableServiceImport.sql", "0029_CreatePayments.sql",
            "0030_EnablePaymentImport.sql", "0033_UnifyPayments.sql",
            "0036_AddPaymentDeletePermission.sql", "0037_AddPaymentRevisionsAndReceipts.sql"
        })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await database.Query(sql).ExecuteAsync(Token);
        }
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role) VALUES (@reader,'superuser');
            INSERT INTO public.clients(id,first_name,last_name,created_at) VALUES (@client,'Test','Client',CURRENT_TIMESTAMP);
            INSERT INTO public.client_card_commands(command_id,author_staff_id,client_id,operation,protected_request_fingerprint,applied_at)
                VALUES (@command,@reader,@client,'create','opaque',CURRENT_TIMESTAMP);
            INSERT INTO public.services(id,name,duration_minutes,is_consultation) VALUES (@service,'Lesson',60,false);
            INSERT INTO public.service_prices(service_id,effective_from,amount) VALUES (@service,@priceAt,10);
            """).WithParameter("reader", Reader.Value).WithParameter("client", Client.Value)
            .WithParameter("command", Guid.NewGuid()).WithParameter("service", Service.Value)
            .WithParameter("priceAt", DateTime.UtcNow.AddDays(-30)).ExecuteAsync(Token);
        using var protector = new PersonalDataProtector("test", new Dictionary<string, string>
        {
            ["test"] = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
        });
        var store = new ClientPaymentsReadStore(database, protector);
        await scenario(new StoreSetup(dataSource, database, store, protector, new StaffPolicyStore(database)));
    }

    private sealed record StoreSetup(NpgsqlDataSource DataSource, Database Database, ClientPaymentsReadStore Store,
        PersonalDataProtector Protection, StaffPolicyStore Policies)
    {
        public ClientPaymentsReadService ReadService => new(Store);

        public Task AddPaymentAsync(Guid id, DateTime paidAt, string comment)
        {
            var protectedComment = Protection.Protect(comment, $"payments/{id:N}/comment");
            return Database.Query("""
                INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,
                    recorded_at,protected_comment,protected_request_fingerprint)
                VALUES (@id,@client,@service,@reader,1,10,10,@paidAt,CURRENT_TIMESTAMP,@comment,'opaque')
                """).WithParameter("id", id).WithParameter("client", Client.Value).WithParameter("service", Service.Value)
                .WithParameter("reader", Reader.Value).WithParameter("paidAt", paidAt).WithParameter("comment", protectedComment)
                .ExecuteAsync(Token);
        }
    }
}
