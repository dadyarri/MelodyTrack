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

public sealed class BalanceTransferStoreTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly Guid Reader = Guid.Parse("019a2c63-8c00-7000-8000-000000009941");
    private static readonly Guid Client = Guid.Parse("019a2c63-8c00-7000-8000-000000009942");
    private static readonly Guid Source = Guid.Parse("019a2c63-8c00-7000-8000-000000009943");
    private static readonly Guid Target = Guid.Parse("019a2c63-8c00-7000-8000-000000009944");
    private static readonly Guid Recipient = Guid.Parse("019a2c63-8c00-7000-8000-000000009948");

    [Fact]
    public Task Options_AdministratorCanReadWithoutTransferComment() => WithStore(async setup =>
    {
        await setup.SetRole("administrator");
        await setup.AddPayment(10000m);

        var options = await setup.Service.ReadOptionsAsync(Client, await setup.Actor(), Token);

        Assert.True(options.IsSuccess);
        Assert.Equal(10000m, Assert.Single(options.Value.Sources).Amount);
        Assert.Equal(1500m, Assert.Single(options.Value.Targets, item => item.ServiceId == Target).UnitPrice);
    });

    [Fact]
    public Task Create_AdministratorMustProvideTransferComment() => WithStore(async setup =>
    {
        await setup.SetRole("administrator");
        var actor = await setup.Actor();

        var result = await setup.Service.CreateAsync(Client, Guid.NewGuid(), Source, Target, 1, 1500m,
            null, actor, Token);

        Assert.IsType<OperationError.Validation>(result.Error);
    });

    [Fact]
    public Task Create_TransfersTargetPriceAndReplaysWithoutChangingPaymentsOrTotalBalance() => WithStore(async setup =>
    {
        var actor = await setup.Actor();
        await setup.AddPayment(10000m);
        await setup.Database.Query("UPDATE public.clients SET is_archived=true WHERE id=@id")
            .WithParameter("id", Client).ExecuteAsync(Token);
        await setup.Database.Query("UPDATE public.services SET is_archived=true WHERE id=@id")
            .WithParameter("id", Source).ExecuteAsync(Token);
        var commandId = Guid.Parse("019a2c63-8c00-7000-8000-000000009945");

        var created = await setup.Service.CreateAsync(Client, commandId, Source, Target, 2, 1500m,
            "Перенос", actor, Token);
        var replay = await setup.Service.CreateAsync(Client, commandId, Source, Target, 2, 1500m,
            "Перенос", actor, Token);
        var mismatchedReplay = await setup.Service.CreateAsync(Client, commandId, Source, Target, 2, 1500m,
            "Другое примечание", actor, Token);
        var directory = await setup.Directory.ReadAsync(new(Archive: "all"), new(Reader), Token);
        var balances = Assert.Single(directory.Items).Balance!;

        Assert.True(created.IsSuccess);
        Assert.True(replay.IsSuccess);
        Assert.IsType<OperationError.Conflict>(mismatchedReplay.Error);
        Assert.Equal(created.Value, replay.Value);
        Assert.Equal(3000m, created.Value.Amount);
        Assert.Equal(10000m, balances.Amount);
        Assert.Equal(7000m, Assert.Single(balances.Services, item => item.ServiceId == Source).Amount);
        Assert.Equal(3000m, Assert.Single(balances.Services, item => item.ServiceId == Target).Amount);
        Assert.Equal(10000m, await setup.Database.Query("SELECT amount FROM public.payments WHERE client_id=@id")
            .WithParameter("id", Client).GetSingleAsync<decimal>(Token));
    });

    [Fact]
    public Task Create_RejectsChangedPrice() => WithStore(async setup =>
    {
        var actor = await setup.Actor();
        await setup.AddPayment(2000m);

        var changedPrice = await setup.Service.CreateAsync(Client, Guid.NewGuid(), Source, Target, 1, 1000m,
            null, actor, Token);

        Assert.IsType<OperationError.Conflict>(changedPrice.Error);
    });

    [Fact]
    public Task Create_RejectsInsufficientSourceBalance() => WithStore(async setup =>
    {
        var actor = await setup.Actor();
        await setup.AddPayment(2000m);

        var insufficient = await setup.Service.CreateAsync(Client, Guid.NewGuid(), Source, Target, 2, 1500m,
            null, actor, Token);

        Assert.IsType<OperationError.Conflict>(insufficient.Error);
    });

    [Fact]
    public Task Create_CustomAmountTransfersMoneyToSameServiceForAnotherClientAndAppearsInBothHistories() => WithStore(async setup =>
    {
        var actor = await setup.Actor();
        await setup.AddPayment(5000m);
        await setup.Database.Query("INSERT INTO public.clients(id,first_name,last_name,created_at) VALUES (@id,'Recipient','Client',CURRENT_TIMESTAMP)")
            .WithParameter("id", Recipient).ExecuteAsync(Token);

        var transferred = await setup.Service.CreateAsync(Client, Guid.NewGuid(), Source, Source, null, null,
            "Часть остатка", actor, Token, Recipient, 2300m);
        var sourceOptions = await setup.Service.ReadOptionsAsync(Client, actor, Token);
        var targetOptions = await setup.Service.ReadOptionsAsync(Recipient, actor, Token);
        var clients = await setup.Directory.ReadAsync(new(Archive: "all"), new(Reader), Token);

        Assert.True(transferred.IsSuccess);
        Assert.Null(transferred.Value.Quantity);
        Assert.Null(transferred.Value.UnitPrice);
        Assert.Equal(2300m, transferred.Value.CustomAmount);
        Assert.Equal("Test Client", transferred.Value.SourceClientName);
        Assert.Equal("Client Recipient", transferred.Value.TargetClientName);
        Assert.Equal(2700m, Assert.Single(sourceOptions.Value.Sources).Amount);
        Assert.Equal(2300m, Assert.Single(targetOptions.Value.Sources).Amount);
        Assert.Equal(transferred.Value.Id, Assert.Single(sourceOptions.Value.Transfers).Id);
        Assert.Equal(transferred.Value.Id, Assert.Single(targetOptions.Value.Transfers).Id);
        Assert.Equal(2300m, Assert.Single(clients.Items, item => item.Id == Recipient).Balance!.Amount);
    });

    [Fact]
    public Task Migration_BackfillsExistingTransfersAsSameClientTransfers() => WithStore(async setup =>
    {
        var transfer = await setup.Database.Query("""
            SELECT target_client_id AS "TargetClientId",quantity AS "Quantity",unit_price AS "UnitPrice",
                   custom_amount AS "CustomAmount"
            FROM public.balance_transfers WHERE id=@id
            """).WithParameter("id", Guid.Parse("019a2c63-8c00-7000-8000-000000009949"))
            .GetSingleAsync<TransferBackfillRow>(Token);

        Assert.Equal(Client, transfer.TargetClientId);
        Assert.Equal(1, transfer.Quantity);
        Assert.Equal(1000m, transfer.UnitPrice);
        Assert.Null(transfer.CustomAmount);
    }, async setup =>
    {
        await setup.Database.Query("""
            INSERT INTO public.balance_transfers(id,client_id,source_service_id,target_service_id,quantity,unit_price,
                amount,transferred_at,author_staff_id,protected_comment,protected_request_fingerprint)
            VALUES (@id,@client,@source,@target,1,1000,1000,CURRENT_TIMESTAMP,@reader,NULL,'legacy-fingerprint')
            """).WithParameter("id", Guid.Parse("019a2c63-8c00-7000-8000-000000009949"))
            .WithParameter("client", Client).WithParameter("source", Source).WithParameter("target", Target)
            .WithParameter("reader", Reader).ExecuteAsync(Token);
    });

    [Fact]
    public Task ConcurrentTransfers_CannotSpendTheSameSourceBalanceTwice() => WithStore(async setup =>
    {
        var actor = await setup.Actor();
        await setup.AddPayment(5000m);
        var firstId = Guid.Parse("019a2c63-8c00-7000-8000-000000009946");
        var secondId = Guid.Parse("019a2c63-8c00-7000-8000-000000009947");

        var attempts = await Task.WhenAll(
            setup.Service.CreateAsync(Client, firstId, Source, Target, 2, 1500m, null, actor, Token),
            setup.Service.CreateAsync(Client, secondId, Source, Target, 2, 1500m, null, actor, Token));

        Assert.Single(attempts, result => result.IsSuccess);
        Assert.Single(attempts, result => result.IsFailure);
    });

    private async Task WithStore(Func<Setup, Task> action, Func<Setup, Task>? beforeExtension = null)
    {
        await using var dataSource = NpgsqlDataSource.Create(await fixture.CreateDatabaseAsync(Token));
        var database = new Database(dataSource);
        foreach (var migration in new[] { "0001_CreateClients.sql", "0002_CreateImportMappings.sql", "0003_CreateClientNotesHistory.sql",
                     "0008_CreateStaffPermissions.sql", "0016_CreateClientCardCommands.sql", "0023_CreateServicesCatalogue.sql",
                     "0024_AddContactKindIcons.sql", "0025_AddContactKindConversions.sql", "0029_CreatePayments.sql",
                     "0030_EnablePaymentImport.sql", "0033_UnifyPayments.sql", "0036_AddPaymentDeletePermission.sql",
                     "0037_AddPaymentRevisionsAndReceipts.sql", "0048_AddBalanceTransferPermission.sql", "0049_CreateBalanceTransfers.sql" })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await database.Query(sql).ExecuteAsync(Token);
        }
        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role) VALUES (@reader,'superuser');
            INSERT INTO public.clients(id,first_name,last_name,created_at) VALUES (@client,'Client','Test',CURRENT_TIMESTAMP);
            INSERT INTO public.client_card_commands(command_id,author_staff_id,client_id,operation,protected_request_fingerprint,applied_at)
                VALUES (@command,@reader,@client,'create','opaque',CURRENT_TIMESTAMP);
            INSERT INTO public.services(id,name,duration_minutes,is_consultation) VALUES
                (@source,'Source',60,false),(@target,'Target',60,false);
            INSERT INTO public.service_prices(service_id,effective_from,amount) VALUES
                (@source,CURRENT_TIMESTAMP - interval '1 day',1000),(@target,CURRENT_TIMESTAMP - interval '1 day',1500);
            """).WithParameter("reader", Reader).WithParameter("client", Client).WithParameter("command", Guid.NewGuid())
            .WithParameter("source", Source).WithParameter("target", Target).ExecuteAsync(Token);
        using var protection = new PersonalDataProtector("test",
            new Dictionary<string, string> { ["test"] = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" });
        var setup = new Setup(database, new BalanceTransferService(new BalanceTransferStore(database, protection)), protection);
        if (beforeExtension is not null) await beforeExtension(setup);
        var extension = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", "0056_ExtendBalanceTransfers.sql"), Token);
        await database.Query(extension).ExecuteAsync(Token);
        await action(setup);
    }

    private sealed record Setup(Database Database, BalanceTransferService Service, PersonalDataProtector Protection)
    {
        public ClientDirectoryStore Directory => new(Database, new ClientDataProtection(Protection));

        public async Task<Actor> Actor()
        {
            var actor = await new StaffPolicyStore(Database).ResolveAsync(new(Reader), Token);
            return actor.IsSuccess ? actor.Value : throw new InvalidOperationException("Test staff identity is unavailable.");
        }

        public Task SetRole(string role) => Database.Query("UPDATE public.staff_access_state SET role=CAST(@role AS public.staff_access_role) WHERE staff_id=@id")
            .WithParameter("role", role).WithParameter("id", Reader).ExecuteAsync(Token);

        public Task AddPayment(decimal amount)
        {
            var id = Guid.NewGuid();
            return Database.Query("""
                INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,recorded_at,
                    protected_comment,protected_request_fingerprint)
                VALUES (@id,@client,@service,@reader,1,@amount,@amount,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,NULL,'opaque')
                """).WithParameter("id", id).WithParameter("client", Client).WithParameter("service", Source)
                .WithParameter("reader", Reader).WithParameter("amount", amount).ExecuteAsync(Token);
        }
    }

    private sealed record TransferBackfillRow(Guid TargetClientId, int? Quantity, decimal? UnitPrice, decimal? CustomAmount);
}
