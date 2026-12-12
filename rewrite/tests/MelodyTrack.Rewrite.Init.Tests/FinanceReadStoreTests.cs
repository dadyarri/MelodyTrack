using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Clients;
using MelodyTrack.Rewrite.Persistence.Finance;
using MelodyTrack.Rewrite.Persistence.Security;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class FinanceReadStoreTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly Guid Reader = Guid.Parse("019a2c63-8c00-7000-8000-000000009921");
    private static readonly Guid Client = Guid.Parse("019a2c63-8c00-7000-8000-000000009922");
    private static readonly Guid Service = Guid.Parse("019a2c63-8c00-7000-8000-000000009923");

    [Fact]
    public Task History_FiltersByClientNameAndMoscowDatesThenPaginates_AndDirectoryIncludesBalance() => WithStore(async setup =>
    {
        var first = Guid.Parse("019a2c63-8c00-7000-8000-000000009924");
        var second = Guid.Parse("019a2c63-8c00-7000-8000-000000009925");
        await setup.AddPayment(first, new DateTime(2026, 1, 1, 20, 59, 59, DateTimeKind.Utc), "needle comment");
        await setup.AddPayment(second, new DateTime(2026, 1, 1, 21, 0, 0, DateTimeKind.Utc), "other");
        var actor = (await setup.Policies.ResolveAsync(new StaffId(Reader), Token)).Value;

        var page = await setup.Service.ReadPaymentsAsync(new("Test Client", null, null, new DateOnly(2026, 1, 1),
            new DateOnly(2026, 1, 1), [new(PaymentSortField.PaidAt, PaymentSortDirection.Ascending)], 1, 1), actor, Token);
        var clients = await setup.Directory.ReadAsync(new(), new(Reader), Token, false);

        Assert.True(page.IsSuccess);
        Assert.Equal(1, page.Value.TotalCount);
        Assert.Equal(first, Assert.Single(page.Value.Items).Id);
        Assert.Equal("Test Client", page.Value.Items[0].ClientName);
        var balance = Assert.Single(clients.Items).Balance!;
        Assert.Equal(20m, balance.Amount);
        Assert.Equal(20m, Assert.Single(balance.Services).Amount);
    });

    [Fact]
    public Task ImportedClientBalanceIncludesPaymentsAndArchivedService() => WithStore(async setup =>
    {
        await setup.AddPayment(Guid.Parse("019a2c63-8c00-7000-8000-000000009926"), DateTime.UtcNow, "legacy");
        await setup.Database.Query("INSERT INTO public.import_id_map(source_table,source_id,target_id) VALUES ('Clients',@source,@id)")
            .WithParameter("source", new byte[16]).WithParameter("id", Client).ExecuteAsync(Token);
        await setup.Database.Query("UPDATE public.services SET is_archived=true WHERE id=@id")
            .WithParameter("id", Service).ExecuteAsync(Token);
        var actor = (await setup.Policies.ResolveAsync(new StaffId(Reader), Token)).Value;
        var options = await setup.Service.ReadOptionsAsync(actor, Token);
        var imported = await setup.Directory.ReadAsync(new(), new(Reader), Token, false);
        Assert.True(options.IsSuccess);
        Assert.Equal(Service, Assert.Single(options.Value.Services).Id);
        var balance = Assert.Single(imported.Items).Balance!;
        Assert.Equal(10m, balance.Amount);
        Assert.Equal(Service, Assert.Single(balance.Services).ServiceId);
    });

    [Fact]
    public Task FinanceRead_DeniesMissingAndTimeLimitedGrants() => WithStore(async setup =>
    {
        await setup.Database.Query("UPDATE public.staff_access_state SET role='teacher' WHERE staff_id=@id")
            .WithParameter("id", Reader).ExecuteAsync(Token);
        var teacher = (await setup.Policies.ResolveAsync(new StaffId(Reader), Token)).Value;
        var denied = await setup.Service.ReadOptionsAsync(teacher, Token);
        Assert.True(denied.IsFailure);
        Assert.IsType<OperationError.Forbidden>(denied.Error);

        await setup.Database.Query("""
            UPDATE public.staff_access_state SET role='administrator' WHERE staff_id=@id;
            UPDATE public.role_permission_policy SET time_scope='today'
            WHERE role='administrator' AND permission='finance_read'
            """).WithParameter("id", Reader).ExecuteAsync(Token);
        var limited = (await setup.Policies.ResolveAsync(new StaffId(Reader), Token)).Value;
        var forbidden = await setup.Service.ReadOptionsAsync(limited, Token);
        Assert.True(forbidden.IsFailure);
        Assert.IsType<OperationError.Forbidden>(forbidden.Error);
        var clients = await setup.Directory.ReadAsync(new(), new(Reader), Token, false);
        Assert.Null(Assert.Single(clients.Items).Balance);
    });

    [Fact]
    public Task ClientWithoutPaymentsHasZeroBalance()
    {
        return WithStore(async setup =>
        {
            var result = await setup.Directory.ReadAsync(new(), new(Reader), Token, false);
            var balance = Assert.Single(result.Items).Balance!;
            Assert.Equal(0m, balance.Amount);
            Assert.Empty(balance.Services);
        });
    }

    [Fact]
    public Task FinanceRead_StoreRechecksGrantAfterActorWasResolved()
    {
        return WithStore(async setup =>
        {
            var staleActor = (await setup.Policies.ResolveAsync(new StaffId(Reader), Token)).Value;
            await setup.Database.Query("UPDATE public.staff_access_state SET role='teacher' WHERE staff_id=@id")
                .WithParameter("id", Reader).ExecuteAsync(Token);
            var result = await setup.Service.ReadOptionsAsync(staleActor, Token);
            Assert.True(result.IsFailure);
            Assert.IsType<OperationError.Forbidden>(result.Error);
            var clients = await setup.Directory.ReadAsync(new(), new(Reader), Token, false);
            Assert.Null(Assert.Single(clients.Items).Balance);
        });
    }

    [Fact]
    public Task PaymentFiltersAndClientNameSortUseCurrentNames()
    {
        return WithStore(async setup =>
        {
            var secondClient = Guid.Parse("019a2c63-8c00-7000-8000-000000009927");
            var secondService = Guid.Parse("019a2c63-8c00-7000-8000-000000009928");
            await setup.Database.Query("""
                INSERT INTO public.clients(id,first_name,last_name,created_at) VALUES (@client,'Aaron','Apple',CURRENT_TIMESTAMP);
                INSERT INTO public.services(id,name,duration_minutes,is_consultation) VALUES (@service,'Beta',60,false);
                """).WithParameter("client", secondClient).WithParameter("service", secondService).ExecuteAsync(Token);
            await setup.AddPayment(Guid.Parse("019a2c63-8c00-7000-8000-000000009929"), DateTime.UtcNow, "one");
            await setup.AddPayment(Guid.Parse("019a2c63-8c00-7000-8000-000000009930"), DateTime.UtcNow.AddSeconds(1), "two", secondClient, secondService);
            var actor = (await setup.Policies.ResolveAsync(new StaffId(Reader), Token)).Value;
            var clientFilter = await setup.Service.ReadPaymentsAsync(new(null, Client, null, null, null, [], 1, 10), actor, Token);
            var serviceFilter = await setup.Service.ReadPaymentsAsync(new(null, null, secondService, null, null, [], 1, 10), actor, Token);
            var sorted = await setup.Service.ReadPaymentsAsync(new(null, null, null, null, null,
                [new(PaymentSortField.ClientName, PaymentSortDirection.Ascending)], 1, 10), actor, Token);
            Assert.Equal(Client, Assert.Single(clientFilter.Value.Items).ClientId);
            Assert.Equal(secondService, Assert.Single(serviceFilter.Value.Items).ServiceId);
            Assert.Equal("Apple Aaron", sorted.Value.Items[0].ClientName);
        });
    }

    [Fact]
    public Task UnknownPaymentConditionsDoNotHideRecordedBalance()
    {
        return WithStore(async setup =>
        {
            await setup.AddUnknownPayment(Guid.Parse("019a2c63-8c00-7000-8000-000000009931"));
            await setup.Database.Query("DELETE FROM public.client_card_commands WHERE client_id=@id")
                .WithParameter("id", Client).ExecuteAsync(Token);
            var result = await setup.Directory.ReadAsync(new(), new(Reader), Token, false);
            var balance = Assert.Single(result.Items).Balance!;
            Assert.Equal(15m, balance.Amount);
            Assert.Equal(15m, Assert.Single(balance.Services).Amount);
        });
    }

    private async Task WithStore(Func<Setup, Task> action)
    {
        await using var dataSource = NpgsqlDataSource.Create(await fixture.CreateDatabaseAsync(Token));
        var database = new Database(dataSource);
        foreach (var migration in new[] { "0001_CreateClients.sql", "0002_CreateImportMappings.sql", "0003_CreateClientNotesHistory.sql", "0008_CreateStaffPermissions.sql",
                     "0016_CreateClientCardCommands.sql", "0023_CreateServicesCatalogue.sql", "0024_AddContactKindIcons.sql", "0025_AddContactKindConversions.sql",
                     "0029_CreatePayments.sql", "0030_EnablePaymentImport.sql", "0033_UnifyPayments.sql",
                     "0036_AddPaymentDeletePermission.sql", "0037_AddPaymentRevisionsAndReceipts.sql",
                     "0048_AddBalanceTransferPermission.sql", "0049_CreateBalanceTransfers.sql", "0056_ExtendBalanceTransfers.sql" })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await database.Query(sql).ExecuteAsync(Token);
        }
        await database.Query("""
            ALTER TABLE public.balance_transfers ADD COLUMN target_unit_price_snapshot numeric(12,2);
            CREATE TABLE public.calendar_meetings(id uuid PRIMARY KEY, service_id uuid NOT NULL);
            CREATE TABLE public.calendar_results(id uuid PRIMARY KEY, meeting_id uuid NOT NULL, client_id uuid NOT NULL, amount numeric NOT NULL);
            CREATE TABLE public.calendar_result_allocations(result_id uuid NOT NULL, source_kind text NOT NULL, source_id uuid NOT NULL, amount numeric NOT NULL);
            CREATE VIEW public.calendar_active_results AS SELECT * FROM public.calendar_results;
            """).ExecuteAsync(Token);
        var snapshots = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema",
            "0063_SnapshotBalanceTransferSources.sql"), Token);
        await database.Query(snapshots).ExecuteAsync(Token);
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role) VALUES (@reader,'superuser');
            INSERT INTO public.clients(id,first_name,last_name,created_at) VALUES (@client,'Client','Test',CURRENT_TIMESTAMP);
            INSERT INTO public.client_card_commands(command_id,author_staff_id,client_id,operation,protected_request_fingerprint,applied_at)
                VALUES (@command,@reader,@client,'create','opaque',CURRENT_TIMESTAMP);
            INSERT INTO public.services(id,name,duration_minutes,is_consultation) VALUES (@service,'Lesson',60,false);
            INSERT INTO public.service_prices(service_id,effective_from,amount) VALUES (@service,CURRENT_TIMESTAMP,10);
            """).WithParameter("reader", Reader).WithParameter("client", Client).WithParameter("command", Guid.NewGuid())
            .WithParameter("service", Service).ExecuteAsync(Token);
        using var protection = new PersonalDataProtector("test", new Dictionary<string, string> { ["test"] = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" });
        await action(new(database, new FinanceReadStore(database, protection), new StaffPolicyStore(database), protection));
    }

    private sealed record Setup(Database Database, FinanceReadStore Store, StaffPolicyStore Policies, PersonalDataProtector Protection)
    {
        public FinanceReadService Service => new(Store);
        public ClientDirectoryStore Directory => new(Database, new ClientDataProtection(Protection));
        public Task AddPayment(Guid id, DateTime paidAt, string comment, Guid? clientId = null, Guid? serviceId = null) => Database.Query("""
            INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,recorded_at,protected_comment,protected_request_fingerprint)
            VALUES (@id,@client,@service,@reader,1,10,10,@paidAt,CURRENT_TIMESTAMP,@comment,'opaque')
            """).WithParameter("id", id).WithParameter("client", clientId ?? Client).WithParameter("service", serviceId ?? FinanceReadStoreTests.Service)
            .WithParameter("reader", Reader).WithParameter("paidAt", paidAt)
            .WithParameter("comment", Protection.Protect(comment, $"payments/{id:N}/comment")).ExecuteAsync(Token);

        public Task AddUnknownPayment(Guid id) => Database.Query("""
            INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,recorded_at,protected_comment,protected_request_fingerprint)
            VALUES (@id,@client,@service,@reader,NULL,NULL,15,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,NULL,NULL)
            """).WithParameter("id", id).WithParameter("client", Client).WithParameter("service", FinanceReadStoreTests.Service)
            .WithParameter("reader", Reader).ExecuteAsync(Token);
    }
}
