using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Finance;
using MelodyTrack.Rewrite.Persistence.Security;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class PaymentCreationStoreTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly StaffId Author = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000901"));
    private static readonly StaffId OtherAuthor = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000904"));
    private static readonly ClientId Client = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000902"));
    private static readonly ServiceId Service = new(Guid.Parse("019a2c63-8c00-7000-8000-000000000903"));

    [Fact]
    public Task Create_StoresProtectedReceiptAndReplaysOriginalAfterPriceChange() => WithStore(async setup =>
    {
        var values = Values(comment: "private note", paidAt: DateTimeOffset.UtcNow.AddDays(-1));
        var commandId = Guid.NewGuid();
        var first = await setup.CreateAsync(commandId, values);
        Assert.True(first.IsSuccess);
        Assert.Equal(commandId, first.Value.Id.Value);
        Assert.Equal(10m, first.Value.Amount.Amount);
        Assert.Equal("private note", first.Value.Comment);

        var stored = await setup.Database.Query("""
            SELECT protected_comment AS "Comment", protected_request_fingerprint AS "Fingerprint", author_staff_id AS "AuthorId",
                recorded_at AS "RecordedAt"
            FROM public.payments WHERE id=@id
            """).WithParameter("id", commandId).GetSingleAsync<StoredReceipt>(Token);
        Assert.StartsWith("mtpii:1:", stored.Comment);
        Assert.StartsWith("mtpii:1:", stored.Fingerprint);
        Assert.NotEqual("private note", stored.Comment);
        Assert.Equal(Author.Value, stored.AuthorId);

        await setup.Database.Query("UPDATE public.service_prices SET amount=20 WHERE service_id=@id")
            .WithParameter("id", Service.Value).ExecuteAsync(Token);
        var replay = await setup.CreateAsync(commandId, values);

        Assert.True(replay.IsSuccess);
        Assert.Equal(first.Value, replay.Value);
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.payments WHERE id=@id")
            .WithParameter("id", commandId).GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task Create_ServiceDurationBeyondSmallintRange_IsReadable() => WithStore(async setup =>
    {
        var result = await setup.CreateAsync(Guid.CreateVersion7(), Values());

        Assert.True(result.IsSuccess);
    }, serviceDurationMinutes: 40000);

    [Fact]
    public Task Replay_DifferentAuthorClientOrFingerprint_IsRejected() => WithStore(async setup =>
    {
        var commandId = Guid.NewGuid();
        var values = Values();
        Assert.True((await setup.CreateAsync(commandId, values)).IsSuccess);

        var changedValues = await setup.CreateAsync(commandId, values with { Comment = "changed" });
        var changedClient = await setup.CreateAsync(commandId, values, new ClientId(Guid.NewGuid()));
        var changedAuthor = await setup.CreateAsync(commandId, values, author: OtherAuthor);

        Assert.True(changedValues.IsFailure);
        Assert.True(changedClient.IsFailure);
        Assert.True(changedAuthor.IsFailure);
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.payments WHERE id=@id")
            .WithParameter("id", commandId).GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task Create_ImportedClientWithUnknownPaymentTerms_AllowsNewPayment() => WithStore(async setup =>
    {
        var existingPaymentId = Guid.CreateVersion7();
        var protectedComment = setup.Protection.Protect("source payment", $"payments/{existingPaymentId:N}/comment");
        await setup.Database.Query("""
            INSERT INTO public.import_id_map(source_table,source_id,target_id)
                VALUES ('Payments',@paymentSource,@paymentId),('Clients',@clientSource,@clientId);
            INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,
                recorded_at,protected_comment,protected_request_fingerprint)
                VALUES (@paymentId,@client,@service,@author,NULL,NULL,25.50,@paidAt,@recordedAt,@comment,NULL)
            """).WithParameter("paymentSource", Enumerable.Repeat((byte)18, 16).ToArray())
            .WithParameter("clientSource", Enumerable.Repeat((byte)19, 16).ToArray())
            .WithParameter("paymentId", existingPaymentId).WithParameter("clientId", Client.Value)
            .WithParameter("client", Client.Value).WithParameter("service", Service.Value).WithParameter("author", Author.Value)
            .WithParameter("paidAt", DateTime.UtcNow.AddDays(-1)).WithParameter("recordedAt", DateTime.UtcNow)
            .WithParameter("comment", protectedComment).ExecuteAsync(Token);

        var result = await setup.CreateAsync(Guid.CreateVersion7(), Values());

        Assert.True(result.IsSuccess);
        Assert.Equal(2L, await setup.Database.Query("SELECT count(*) FROM public.payments WHERE client_id=@id")
            .WithParameter("id", Client.Value).GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task Create_ImportedClientWithKnownPaymentTermsAndNoLocalReceipt_AllowsNewPayment() => WithStore(async setup =>
    {
        await setup.Database.Query("DELETE FROM public.client_card_commands WHERE client_id=@id")
            .WithParameter("id", Client.Value).ExecuteAsync(Token);
        var existingPaymentId = Guid.CreateVersion7();
        var protectedComment = setup.Protection.Protect("source payment", $"payments/{existingPaymentId:N}/comment");
        await setup.Database.Query("""
            INSERT INTO public.import_id_map(source_table,source_id,target_id)
                VALUES ('Payments',@paymentSource,@paymentId),('Clients',@clientSource,@clientId);
            INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,
                recorded_at,protected_comment,protected_request_fingerprint)
                VALUES (@paymentId,@client,@service,@author,2,10,20,@paidAt,@recordedAt,@comment,NULL)
            """).WithParameter("paymentSource", Enumerable.Repeat((byte)22, 16).ToArray())
            .WithParameter("clientSource", Enumerable.Repeat((byte)23, 16).ToArray())
            .WithParameter("paymentId", existingPaymentId).WithParameter("clientId", Client.Value)
            .WithParameter("client", Client.Value).WithParameter("service", Service.Value).WithParameter("author", Author.Value)
            .WithParameter("paidAt", DateTime.UtcNow.AddDays(-1)).WithParameter("recordedAt", DateTime.UtcNow)
            .WithParameter("comment", protectedComment).ExecuteAsync(Token);

        var result = await setup.CreateAsync(Guid.CreateVersion7(), Values());

        Assert.True(result.IsSuccess);
        Assert.Equal(2L, await setup.Database.Query("SELECT count(*) FROM public.payments WHERE client_id=@id")
            .WithParameter("id", Client.Value).GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task Create_ClientWithoutLocalReceiptOrPaymentHistory_AllowsNewPayment() => WithStore(async setup =>
    {
        await setup.Database.Query("DELETE FROM public.client_card_commands WHERE client_id=@id")
            .WithParameter("id", Client.Value).ExecuteAsync(Token);

        var result = await setup.CreateAsync(Guid.CreateVersion7(), Values());

        Assert.True(result.IsSuccess);
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.payments WHERE client_id=@id")
            .WithParameter("id", Client.Value).GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task Create_ArchivedClientMustBeRestoredFirst() => WithStore(async setup =>
    {
        await setup.Database.Query("UPDATE public.clients SET is_archived=true WHERE id=@id")
            .WithParameter("id", Client.Value).ExecuteAsync(Token);

        var result = await setup.CreateAsync(Guid.NewGuid(), Values());

        Assert.True(result.IsFailure);
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.payments")
            .GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task Create_AdminCannotRecordPaymentForAnotherMoscowDate() => WithStore(async setup =>
    {
        await setup.SetAdministratorAsync();
        var actor = Assert.IsType<Actor.Staff>((await setup.Policies.ResolveAsync(Author, Token)).Value);

        var result = await new PaymentCreationService(setup.Store, TimeProvider.System).CreateAsync(Guid.NewGuid(), Client,
            Values(paidAt: DateTimeOffset.UtcNow.AddDays(-3)), actor, Token);

        Assert.True(result.IsFailure);
        Assert.IsType<OperationError.Forbidden>(result.Error);
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.payments")
            .GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task Create_CurrentPermissionRevocationIsObservedInTransaction() => WithStore(async setup =>
    {
        await setup.SetAdministratorAsync();
        var actor = Assert.IsType<Actor.Staff>((await setup.Policies.ResolveAsync(Author, Token)).Value);
        await setup.Database.Query("UPDATE public.role_permission_policy SET allowed=false WHERE role='administrator' AND permission='payment_record'")
            .ExecuteAsync(Token);

        var result = await new PaymentCreationService(setup.Store, TimeProvider.System).CreateAsync(Guid.NewGuid(), Client,
            Values(), actor, Token);

        Assert.True(result.IsFailure);
        Assert.IsType<OperationError.Forbidden>(result.Error);
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.payments")
            .GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task Create_ConcurrentIdenticalCommandsPersistOnce() => WithStore(async setup =>
    {
        var commandId = Guid.NewGuid();
        var values = Values();
        var results = await Task.WhenAll(
            setup.CreateAsync(commandId, values),
            setup.CreateAsync(commandId, values));

        Assert.All(results, result => Assert.True(result.IsSuccess));
        Assert.Equal(results[0].Value, results[1].Value);
        Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.payments WHERE id=@id")
            .WithParameter("id", commandId).GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task Create_DecisionFailureLeavesNoPartialReceipt() => WithStore(async setup =>
    {
        var commandId = Guid.NewGuid();
        var request = new PaymentCreationCommand(commandId, Client, Author, Values(), new byte[32]);
        var result = await setup.Store.CreateAsync(request, _ =>
            ErrorList.Single(new ModelError.InvalidState(), "payment"), Token);

        Assert.True(result.IsFailure);
        Assert.Equal(0L, await setup.Database.Query("SELECT count(*) FROM public.payments")
            .GetSingleAsync<long>(Token));
    });

    [Fact]
    public Task Replay_ImportedPaymentWithUnknownConditionsCannotBeClaimedByNewCommand()
        => WithStore(async setup =>
        {
            var commandId = Guid.CreateVersion7();
            var protectedComment = setup.Protection.Protect("source payment", $"payments/{commandId:N}/comment");
            await setup.Database.Query("""
                INSERT INTO public.import_id_map(source_table,source_id,part,target_id)
                    VALUES ('Payments',@source,'',@id);
                INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,
                    recorded_at,protected_comment,protected_request_fingerprint)
                    VALUES (@id,@client,@service,@author,NULL,NULL,25.50,@paidAt,@recordedAt,@comment,NULL)
                """).WithParameter("source", Enumerable.Repeat((byte)17, 16).ToArray())
                .WithParameter("id", commandId).WithParameter("client", Client.Value).WithParameter("service", Service.Value)
                .WithParameter("author", Author.Value).WithParameter("paidAt", DateTime.UtcNow.AddDays(-1))
                .WithParameter("recordedAt", DateTime.UtcNow).WithParameter("comment", protectedComment)
                .ExecuteAsync(Token);

            var before = await setup.Database.Query("""
                SELECT amount AS "Amount", quantity AS "Quantity", unit_price AS "UnitPrice",
                    protected_comment AS "Comment", protected_request_fingerprint AS "Fingerprint"
                FROM public.payments WHERE id=@id
                """).WithParameter("id", commandId).GetSingleAsync<ImportedStylePayment>(Token);

            var actor = (await setup.Policies.ResolveAsync(Author, Token)).Value;
            var result = await new PaymentCreationService(setup.Store, TimeProvider.System)
                .CreateAsync(commandId, Client, Values(comment: "different request"), actor, Token);

            Assert.True(result.IsFailure);
            Assert.IsType<OperationError.Conflict>(result.Error);
            var after = await setup.Database.Query("""
                SELECT amount AS "Amount", quantity AS "Quantity", unit_price AS "UnitPrice",
                    protected_comment AS "Comment", protected_request_fingerprint AS "Fingerprint"
                FROM public.payments WHERE id=@id
                """).WithParameter("id", commandId).GetSingleAsync<ImportedStylePayment>(Token);
            Assert.Equal(before, after);
            Assert.Equal(1L, await setup.Database.Query("SELECT count(*) FROM public.payments WHERE id=@id")
                .WithParameter("id", commandId).GetSingleAsync<long>(Token));
            Assert.True(await setup.Database.Query("SELECT EXISTS (SELECT 1 FROM public.import_id_map WHERE source_table='Payments' AND target_id=@id)")
                .WithParameter("id", commandId).GetSingleAsync<bool>(Token));
        });

    private async Task WithStore(Func<StoreSetup, Task> scenario, int serviceDurationMinutes = 60)
    {
        await using var dataSource = NpgsqlDataSource.Create(await fixture.CreateDatabaseAsync(Token));
        var database = new Database(dataSource);
        foreach (var migration in new[]
        {
            "0001_CreateClients.sql", "0002_CreateImportMappings.sql", "0003_CreateClientNotesHistory.sql",
            "0008_CreateStaffPermissions.sql",
            "0016_CreateClientCardCommands.sql", "0023_CreateServicesCatalogue.sql", "0029_CreatePayments.sql",
            "0030_EnablePaymentImport.sql", "0033_UnifyPayments.sql",
            "0036_AddPaymentDeletePermission.sql", "0037_AddPaymentRevisionsAndReceipts.sql",
            "0043_AllowFiveMinuteServiceDurations.sql", "0046_RemoveServiceDurationUpperLimit.sql",
            "0048_AddBalanceTransferPermission.sql", "0049_CreateBalanceTransfers.sql",
            "0056_ExtendBalanceTransfers.sql"
        })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await database.Query(sql).ExecuteAsync(Token);
        }
        await database.Query("""
            CREATE TABLE public.calendar_meetings(id uuid PRIMARY KEY, service_id uuid NOT NULL);
            CREATE TABLE public.calendar_results(meeting_id uuid NOT NULL, client_id uuid NOT NULL, amount numeric NOT NULL);
            CREATE VIEW public.calendar_active_results AS SELECT * FROM public.calendar_results;
            """).ExecuteAsync(Token);

        await database.Query("""
            INSERT INTO public.staff_access_state(staff_id,role) VALUES (@author,'superuser'),(@otherAuthor,'superuser');
            INSERT INTO public.clients(id,first_name,last_name,created_at) VALUES (@client,'Test','Client',CURRENT_TIMESTAMP);
            INSERT INTO public.client_card_commands(command_id,author_staff_id,client_id,operation,protected_request_fingerprint,applied_at)
                VALUES (@command,@author,@client,'create','opaque',CURRENT_TIMESTAMP);
            INSERT INTO public.services(id,name,duration_minutes,is_consultation) VALUES (@service,'Lesson',@duration,false);
            INSERT INTO public.service_prices(service_id,effective_from,amount) VALUES (@service,@priceAt,10);
            """).WithParameter("author", Author.Value).WithParameter("otherAuthor", OtherAuthor.Value)
            .WithParameter("client", Client.Value)
            .WithParameter("command", Guid.NewGuid()).WithParameter("service", Service.Value)
            .WithParameter("duration", serviceDurationMinutes)
            .WithParameter("priceAt", DateTime.UtcNow.AddDays(-30)).ExecuteAsync(Token);

        using var protector = new PersonalDataProtector("test", new Dictionary<string, string>
        {
            ["test"] = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
        });
        var store = new PaymentCreationStore(database, protector);
        await scenario(new StoreSetup(database, store, new StaffPolicyStore(database), protector));
    }

    private static NewPaymentValues Values(string? comment = null, DateTimeOffset? paidAt = null) =>
        new(Service, 1, 10m, paidAt, comment);

    private sealed record StoreSetup(Database Database, PaymentCreationStore Store, StaffPolicyStore Policies,
        PersonalDataProtector Protection)
    {
        public Task<Result<Payment, ErrorList>> CreateAsync(Guid commandId, NewPaymentValues values,
            ClientId? client = null, StaffId? author = null)
        {
            var actorTask = Policies.ResolveAsync(author ?? Author, Token);
            return CreateWithActorAsync(commandId, values, client ?? Client, actorTask);
        }

        private async Task<Result<Payment, ErrorList>> CreateWithActorAsync(Guid commandId, NewPaymentValues values,
            ClientId client, Task<Result<Actor.Staff, ErrorList>> actorTask)
        {
            var actor = (await actorTask).Value;
            var result = await new PaymentCreationService(Store, TimeProvider.System)
                .CreateAsync(commandId, client, values, actor, Token);
            if (result.IsFailure) return ErrorList.Single(result.Error is OperationError.Forbidden
                ? new ModelError.Forbidden() : new ModelError.InvalidState());
            return result.Value;
        }

        public async Task SetAdministratorAsync()
        {
            await Database.Query("UPDATE public.staff_access_state SET role='administrator' WHERE staff_id=@id")
                .WithParameter("id", Author.Value).ExecuteAsync(Token);
        }
    }

    private sealed record StoredReceipt(string Comment, string Fingerprint, Guid AuthorId, DateTime RecordedAt);
    private sealed record ImportedStylePayment(decimal Amount, int? Quantity, decimal? UnitPrice, string? Comment, string? Fingerprint);
}
