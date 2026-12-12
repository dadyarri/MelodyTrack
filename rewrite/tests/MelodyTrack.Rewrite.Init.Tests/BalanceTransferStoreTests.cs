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
        await setup.AddPayment(10000m, unitPrice: 1000m, quantity: 10);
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
        var directory = await setup.Directory.ReadAsync(new(Archive: "all"), new(Reader), Token, false);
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
        var sourceAllocation = await setup.Database.Query("""
            SELECT allocation.source_kind AS "Kind",allocation.amount AS "Amount",allocation.unit_price AS "UnitPrice"
            FROM public.balance_transfer_source_allocations allocation WHERE allocation.transfer_id=@id
            """).WithParameter("id", commandId).GetSingleAsync<SourceAllocationRow>(Token);
        Assert.Equal("payment", sourceAllocation.Kind);
        Assert.Equal(3000m, sourceAllocation.Amount);
        Assert.Equal(1000m, sourceAllocation.UnitPrice);
        Assert.Equal(0m, await setup.Database.Query("SELECT unattributed_amount FROM public.balance_transfer_source_snapshots WHERE transfer_id=@id")
            .WithParameter("id", commandId).GetSingleAsync<decimal>(Token));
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
    public Task TransferFundingSnapshot_DoesNotMoveWhenItsOriginalPaymentIsDeleted() => WithStore(async setup =>
    {
        var actor = await setup.Actor();
        var firstPayment = await setup.AddPayment(1500m);
        var secondPayment = await setup.AddPayment(2000m);
        await setup.Database.Query("UPDATE public.payments SET paid_at=@at WHERE id=@id")
            .WithParameter("at", new DateTimeOffset(2026, 1, 1, 0, 0, 0, TimeSpan.Zero))
            .WithParameter("id", firstPayment).ExecuteAsync(Token);
        await setup.Database.Query("UPDATE public.payments SET paid_at=@at WHERE id=@id")
            .WithParameter("at", new DateTimeOffset(2026, 1, 2, 0, 0, 0, TimeSpan.Zero))
            .WithParameter("id", secondPayment).ExecuteAsync(Token);
        var commandId = Guid.NewGuid();

        var transferred = await setup.Service.CreateAsync(Client, commandId, Source, Target, null, null,
            "Снимок источников", actor, Token, customAmount: 2000m);
        await setup.Database.Query("UPDATE public.payments SET is_deleted=true WHERE id=@id")
            .WithParameter("id", firstPayment).ExecuteAsync(Token);
        await setup.AddPayment(1000m);
        var allocations = await setup.Database.Query("""
            SELECT allocation.source_id AS "SourceId",allocation.amount AS "Amount",allocation.unit_price AS "UnitPrice"
            FROM public.balance_transfer_source_allocations allocation
            WHERE allocation.transfer_id=@id ORDER BY allocation.ordinal
            """).WithParameter("id", commandId).GetAllAsync<TransferSourceRow>(Token);
        var options = await setup.Service.ReadOptionsAsync(Client, actor, Token);

        Assert.True(transferred.IsSuccess);
        Assert.Equal(2, allocations.Count);
        Assert.Equal(new TransferSourceRow(firstPayment, 1500m, 1500m), allocations[0]);
        Assert.Equal(new TransferSourceRow(secondPayment, 500m, 2000m), allocations[1]);
        Assert.Equal(1000m, Assert.Single(options.Value.Sources, item => item.ServiceId == Source).Amount);
    });

    [Fact]
    public Task TransferFundingSnapshot_ReversingResultRestoresOriginalPaymentAtItsOriginalPrice() => WithStore(async setup =>
    {
        var actor = await setup.Actor();
        var firstPayment = await setup.AddPayment(1500m);
        var secondPayment = await setup.AddPayment(2000m);
        await setup.Database.Query("UPDATE public.payments SET paid_at=@at WHERE id=@id")
            .WithParameter("at", new DateTimeOffset(2026, 1, 1, 0, 0, 0, TimeSpan.Zero))
            .WithParameter("id", firstPayment).ExecuteAsync(Token);
        await setup.Database.Query("UPDATE public.payments SET paid_at=@at WHERE id=@id")
            .WithParameter("at", new DateTimeOffset(2026, 1, 2, 0, 0, 0, TimeSpan.Zero))
            .WithParameter("id", secondPayment).ExecuteAsync(Token);
        var meetingId = Guid.NewGuid();
        var resultId = Guid.NewGuid();
        await setup.Database.Query("""
            INSERT INTO public.calendar_meetings(id,service_id) VALUES (@meeting,@service);
            INSERT INTO public.calendar_results(id,meeting_id,client_id,amount) VALUES (@result,@meeting,@client,1500);
            INSERT INTO public.calendar_result_allocations(result_id,source_kind,source_id,amount)
                VALUES (@result,'payment',@source,1500)
            """).WithParameter("meeting", meetingId).WithParameter("service", Source).WithParameter("result", resultId)
            .WithParameter("client", Client).WithParameter("source", firstPayment).ExecuteAsync(Token);

        var outgoingId = Guid.NewGuid();
        var firstTransfer = await setup.Service.CreateAsync(Client, outgoingId, Source, Target, null, null,
            "Исходящий перенос", actor, Token, customAmount: 2000m);
        await setup.Database.Query("INSERT INTO public.calendar_result_reversals(result_id) VALUES (@id)")
            .WithParameter("id", resultId).ExecuteAsync(Token);
        var restoredId = Guid.NewGuid();
        var restoredTransfer = await setup.Service.CreateAsync(Client, restoredId, Source, Target, null, null,
            "Проверка восстановленного остатка", actor, Token, customAmount: 1500m);
        var restoredSource = await setup.Database.Query("""
            SELECT source_id AS "SourceId",amount AS "Amount",unit_price AS "UnitPrice"
            FROM public.balance_transfer_source_allocations WHERE transfer_id=@id
            """).WithParameter("id", restoredId).GetSingleAsync<TransferSourceRow>(Token);
        var originalSources = await setup.Database.Query("""
            SELECT source_id AS "SourceId",amount AS "Amount",unit_price AS "UnitPrice"
            FROM public.balance_transfer_source_allocations WHERE transfer_id=@id ORDER BY ordinal
            """).WithParameter("id", outgoingId).GetAllAsync<TransferSourceRow>(Token);

        Assert.True(firstTransfer.IsSuccess);
        Assert.True(restoredTransfer.IsSuccess);
        Assert.Equal(new TransferSourceRow(secondPayment, 2000m, 2000m), Assert.Single(originalSources));
        Assert.Equal(new TransferSourceRow(firstPayment, 1500m, 1500m), restoredSource);
    });

    [Fact]
    public Task MovedPayment_IsNotReducedByResultForItsPreviousService() => WithStore(async setup =>
    {
        var actor = await setup.Actor();
        var payment = await setup.AddPayment(3000m, Target, 1500m, 2);
        var meetingId = Guid.NewGuid();
        var resultId = Guid.NewGuid();
        await setup.Database.Query("""
            INSERT INTO public.calendar_meetings(id,service_id) VALUES (@meeting,@service);
            INSERT INTO public.calendar_results(id,meeting_id,client_id,amount) VALUES (@result,@meeting,@client,1500);
            INSERT INTO public.calendar_result_allocations(result_id,source_kind,source_id,amount)
                VALUES (@result,'payment',@payment,1500)
            """).WithParameter("meeting", meetingId).WithParameter("service", Source).WithParameter("result", resultId)
            .WithParameter("client", Client).WithParameter("payment", payment).ExecuteAsync(Token);

        var transferred = await setup.Service.CreateAsync(Client, Guid.NewGuid(), Target, Source, null, null,
            "Проверка перенесённой оплаты", actor, Token, customAmount: 3000m);
        Assert.True(transferred.IsSuccess);
        var allocation = await setup.Database.Query("""
            SELECT source_id AS "SourceId",amount AS "Amount",unit_price AS "UnitPrice"
            FROM public.balance_transfer_source_allocations WHERE transfer_id=@id
            """).WithParameter("id", transferred.Value.Id).GetSingleAsync<TransferSourceRow>(Token);

        Assert.Equal(new TransferSourceRow(payment, 3000m, 1500m), allocation);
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
        var clients = await setup.Directory.ReadAsync(new(Archive: "all"), new(Reader), Token, false);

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
    public Task Migration_BackfillsExistingTransfersAndPreservesUnfundedAmount() => WithStore(async setup =>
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
        Assert.Equal(1000m, await setup.Database.Query("SELECT unattributed_amount FROM public.balance_transfer_source_snapshots WHERE transfer_id=@id")
            .WithParameter("id", Guid.Parse("019a2c63-8c00-7000-8000-000000009949"))
            .GetSingleAsync<decimal>(Token));
        Assert.Empty(await setup.Database.Query("SELECT transfer_id FROM public.balance_transfer_source_allocations WHERE transfer_id=@id")
            .WithParameter("id", Guid.Parse("019a2c63-8c00-7000-8000-000000009949"))
            .GetAllAsync<Guid>(Token));
    }, async setup =>
    {
        var paymentId = await setup.AddPayment(1000m);
        await setup.Database.Query("UPDATE public.payments SET is_deleted=true WHERE id=@id")
            .WithParameter("id", paymentId).ExecuteAsync(Token);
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
            CREATE TABLE public.calendar_meetings(id uuid PRIMARY KEY, service_id uuid NOT NULL);
            CREATE TABLE public.calendar_results(id uuid PRIMARY KEY, meeting_id uuid NOT NULL, client_id uuid NOT NULL, amount numeric NOT NULL);
            CREATE TABLE public.calendar_result_allocations(result_id uuid NOT NULL, source_kind text NOT NULL, source_id uuid NOT NULL, amount numeric NOT NULL);
            CREATE TABLE public.calendar_result_reversals(result_id uuid PRIMARY KEY);
            CREATE VIEW public.calendar_active_results AS SELECT result.* FROM public.calendar_results result
                WHERE NOT EXISTS (SELECT 1 FROM public.calendar_result_reversals reversal WHERE reversal.result_id=result.id);
            """).ExecuteAsync(Token);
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
        await database.Query("ALTER TABLE public.balance_transfers ADD COLUMN target_unit_price_snapshot numeric(12,2)")
            .ExecuteAsync(Token);
        var sourceSnapshot = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", "0063_SnapshotBalanceTransferSources.sql"), Token);
        await database.Query(sourceSnapshot).ExecuteAsync(Token);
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

        public Task<Guid> AddPayment(decimal amount, Guid? serviceId = null, decimal? unitPrice = null, int quantity = 1)
        {
            var id = Guid.NewGuid();
            return Add();

            async Task<Guid> Add()
            {
                await Database.Query("""
                INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,recorded_at,
                    protected_comment,protected_request_fingerprint)
                VALUES (@id,@client,@service,@reader,@quantity,@unitPrice,@amount,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,NULL,'opaque')
                """).WithParameter("id", id).WithParameter("client", Client).WithParameter("service", serviceId ?? Source)
                .WithParameter("reader", Reader)
                .WithParameter("quantity", quantity).WithParameter("unitPrice", unitPrice ?? amount)
                .WithParameter("amount", amount).ExecuteAsync(Token);
                return id;
            }
        }
    }

    private sealed record TransferBackfillRow(Guid TargetClientId, int? Quantity, decimal? UnitPrice, decimal? CustomAmount);
    private sealed record SourceAllocationRow(string Kind, decimal Amount, decimal? UnitPrice);
    private sealed record TransferSourceRow(Guid SourceId, decimal Amount, decimal? UnitPrice);
}
