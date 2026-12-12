using System.Security.Cryptography;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Security;

namespace MelodyTrack.Rewrite.Persistence.Finance;

/// <summary>Stores immutable service balance transfers and serializes their financial effects.</summary>
/// <param name="database">The transactional SQL database.</param>
/// <param name="protection">Protects comments and command fingerprints.</param>
public sealed class BalanceTransferStore(Database database, PersonalDataProtector protection) : IBalanceTransferStore
{
    /// <inheritdoc />
    public async Task<Result<BalanceTransferOptions, ErrorList>> ReadOptionsAsync(Guid clientId, StaffId readerId,
        CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        await using var transaction = await database.BeginTransactionAsync(token);
        await transaction.Query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ").ExecuteAsync(token);
        var now = await DatabaseNow(transaction, token);
        var auth = await AuthorizeRead(transaction, readerId, now, token);
        if (auth.IsFailure) return auth.Error;
        var client = await transaction.Query("SELECT id FROM public.clients WHERE id=@id")
            .WithParameter("id", clientId).GetSingleOrDefaultAsync<Guid?>(token);
        if (client is null) return Error(new ModelError.NotFound(), "clientId");

        var sources = await transaction.Query("""
            WITH movements AS (
                SELECT p.service_id, p.amount FROM public.payments p WHERE p.client_id=@clientId AND NOT p.is_deleted
                UNION ALL
                SELECT t.source_service_id, -t.amount FROM public.balance_transfers t WHERE t.client_id=@clientId
                UNION ALL
                SELECT t.target_service_id, t.amount FROM public.balance_transfers t WHERE t.target_client_id=@clientId
                UNION ALL
                SELECT m.service_id, -result.amount FROM public.calendar_active_results result
                JOIN public.calendar_meetings m ON m.id=result.meeting_id WHERE result.client_id=@clientId
            )
            SELECT s.id AS "ServiceId", s.name AS "ServiceName", sum(m.amount)::numeric AS "Amount"
            FROM movements m JOIN public.services s ON s.id=m.service_id
            GROUP BY s.id,s.name HAVING sum(m.amount)>0 ORDER BY s.name,s.id
            """).WithParameter("clientId", clientId).GetAllAsync<BalanceTransferSource>(token);
        var targets = await transaction.Query("""
            SELECT s.id AS "ServiceId",s.name AS "ServiceName",p.amount AS "UnitPrice"
            FROM public.services s CROSS JOIN LATERAL (
                SELECT amount FROM public.service_prices WHERE service_id=s.id AND effective_from<=@now
                ORDER BY effective_from DESC LIMIT 1
            ) p
            WHERE NOT s.is_archived AND NOT s.is_consultation AND p.amount>0
            ORDER BY s.name,s.id
            """).WithParameter("now", now).GetAllAsync<BalanceTransferTarget>(token);
        var transferRows = await transaction.Query("""
            SELECT t.id AS "Id",t.client_id AS "ClientId",
                concat_ws(' ',NULLIF(btrim(source_client.last_name),''),NULLIF(btrim(source_client.first_name),''),NULLIF(btrim(source_client.middle_name),'')) AS "SourceClientName",
                t.target_client_id AS "TargetClientId",
                concat_ws(' ',NULLIF(btrim(target_client.last_name),''),NULLIF(btrim(target_client.first_name),''),NULLIF(btrim(target_client.middle_name),'')) AS "TargetClientName",
                t.source_service_id AS "SourceServiceId",
                source.name AS "SourceServiceName",t.target_service_id AS "TargetServiceId",
                target.name AS "TargetServiceName",t.quantity AS "Quantity",t.unit_price AS "UnitPrice",
                t.custom_amount AS "CustomAmount",t.amount AS "Amount",t.transferred_at AS "TransferredAt",
                t.protected_comment AS "ProtectedComment"
            FROM public.balance_transfers t JOIN public.services source ON source.id=t.source_service_id
            JOIN public.services target ON target.id=t.target_service_id
            JOIN public.clients source_client ON source_client.id=t.client_id
            JOIN public.clients target_client ON target_client.id=t.target_client_id
            WHERE t.client_id=@clientId OR t.target_client_id=@clientId
            ORDER BY t.transferred_at DESC,t.id DESC LIMIT 20
            """).WithParameter("clientId", clientId).GetAllAsync<TransferRow>(token);
        var transfers = new List<BalanceTransferEntry>(transferRows.Count);
        foreach (var row in transferRows)
        {
            token.ThrowIfCancellationRequested();
            transfers.Add(ToEntry(row, protection.Unprotect(row.ProtectedComment, Context(row.Id))));
        }
        await transaction.CommitAsync(token);
        return new BalanceTransferOptions(sources, targets, transfers);
    }

    /// <inheritdoc />
    public async Task<Result<BalanceTransferEntry, ErrorList>> CreateAsync(BalanceTransferCommand command,
        CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        await using var transaction = await database.BeginTransactionAsync(token);
        await transaction.Query("SELECT pg_advisory_xact_lock(hashtextextended(@key,0))")
            .WithParameter("key", "balance-transfer-command:" + command.CommandId.ToString("N")).ExecuteAsync(token);
        var now = await DatabaseNow(transaction, token);
        var auth = await AuthorizeWrite(transaction, command.AuthorId, now, command.Comment, token);
        if (auth.IsFailure) return auth.Error;
        var previous = await transaction.Query("""
            SELECT transfer.id AS "Id",transfer.client_id AS "ClientId",
                concat_ws(' ',NULLIF(btrim(source_client.last_name),''),NULLIF(btrim(source_client.first_name),''),NULLIF(btrim(source_client.middle_name),'')) AS "SourceClientName",
                transfer.target_client_id AS "TargetClientId",
                concat_ws(' ',NULLIF(btrim(target_client.last_name),''),NULLIF(btrim(target_client.first_name),''),NULLIF(btrim(target_client.middle_name),'')) AS "TargetClientName",
                transfer.source_service_id AS "SourceServiceId",
                source.name AS "SourceServiceName",transfer.target_service_id AS "TargetServiceId",
                target.name AS "TargetServiceName",transfer.quantity AS "Quantity",transfer.unit_price AS "UnitPrice",
                transfer.custom_amount AS "CustomAmount",transfer.amount AS "Amount",transfer.transferred_at AS "TransferredAt",transfer.protected_comment AS "ProtectedComment",
                transfer.author_staff_id AS "AuthorId",transfer.protected_request_fingerprint AS "Fingerprint"
            FROM public.balance_transfers transfer
            JOIN public.services source ON source.id=transfer.source_service_id
            JOIN public.services target ON target.id=transfer.target_service_id
            JOIN public.clients source_client ON source_client.id=transfer.client_id
            JOIN public.clients target_client ON target_client.id=transfer.target_client_id WHERE transfer.id=@id
            """).WithParameter("id", command.CommandId).GetSingleOrDefaultAsync<ReceiptRow>(token);
        if (previous is not null)
        {
            if (previous.ClientId != command.ClientId || previous.AuthorId != command.AuthorId.Value
                || previous.Fingerprint is null || !Matches(command, previous.Fingerprint))
                return Error(new ModelError.Duplicate(), "commandId");
            return ToEntry(previous, protection.Unprotect(previous.ProtectedComment, Context(previous.Id)));
        }

        var targetClientId = command.TargetClientId ?? command.ClientId;
        var lockedClients = await transaction.Query("""
            SELECT id FROM public.clients WHERE id=ANY(@ids) ORDER BY id FOR UPDATE
            """).WithParameter("ids", new[] { command.ClientId, targetClientId }.Distinct().ToArray())
            .GetAllAsync<Guid>(token);
        if (!lockedClients.Contains(command.ClientId)) return Error(new ModelError.NotFound(), "clientId");
        if (!lockedClients.Contains(targetClientId)) return Error(new ModelError.NotFound(), "targetClientId");
        if (command.SourceServiceId == command.TargetServiceId && targetClientId == command.ClientId)
            return Error(new ModelError.InvalidValue(), "targetServiceId");

        await transaction.Query("SELECT pg_advisory_xact_lock(hashtextextended(@key,0))")
            .WithParameter("key", "catalogue-target:service:" + command.TargetServiceId.ToString("N"))
            .ExecuteAsync(token);
        now = await DatabaseNow(transaction, token);

        var target = await transaction.Query("""
            SELECT s.name AS "Name",s.is_archived AS "IsArchived",s.is_consultation AS "IsConsultation",
                price.amount AS "UnitPrice"
            FROM public.services s LEFT JOIN LATERAL (
                SELECT amount FROM public.service_prices WHERE service_id=s.id AND effective_from<=@now
                ORDER BY effective_from DESC LIMIT 1
            ) price ON true WHERE s.id=@id FOR SHARE OF s
            """).WithParameter("now", now).WithParameter("id", command.TargetServiceId)
            .GetSingleOrDefaultAsync<TargetRow>(token);
        if (target is null) return Error(new ModelError.NotFound(), "targetServiceId");
        if (target.IsArchived || target.IsConsultation)
            return Error(new FinanceError.MissingPrice(), "targetServiceId");
        if (target.UnitPrice is not { } targetUnitPrice || targetUnitPrice <= 0)
            return Error(new FinanceError.MissingPrice(), "targetServiceId");
        decimal amount;
        if (command.CustomAmount is null)
        {
            if (command.Quantity is not { } quantity || command.ExpectedUnitPrice is not { } expectedPrice)
                return Error(new ModelError.InvalidValue(), "amount");
            if (targetUnitPrice != expectedPrice) return Error(new FinanceError.PriceChanged(), "expectedUnitPrice");
            var calculatedAmount = BalanceTransferRules.CalculateAmount(quantity, targetUnitPrice);
            if (calculatedAmount.IsFailure) return calculatedAmount.Error;
            amount = calculatedAmount.Value.Amount;
        }
        else
        {
            var custom = Money.Create(command.CustomAmount.Value);
            if (custom.IsFailure || command.CustomAmount <= 0 || command.CustomAmount > 999999999999.99m)
                return Error(new ModelError.InvalidValue(), "customAmount");
            if (command.Quantity is not null || command.ExpectedUnitPrice is not null)
                return Error(new ModelError.InvalidValue(), "amount");
            amount = custom.Value.Amount;
        }
        if (amount > 999999999999.99m) return Error(new ModelError.InvalidValue(), "quantity");

        var source = await transaction.Query("SELECT id FROM public.services WHERE id=@id FOR SHARE")
            .WithParameter("id", command.SourceServiceId).GetSingleOrDefaultAsync<Guid?>(token);
        if (source is null) return Error(new ModelError.NotFound(), "sourceServiceId");
        var sourceBalance = await transaction.Query("""
            SELECT coalesce(sum(m.amount),0)::numeric FROM (
                SELECT p.amount FROM public.payments p WHERE p.client_id=@clientId AND p.service_id=@serviceId AND NOT p.is_deleted
                UNION ALL
                SELECT -t.amount FROM public.balance_transfers t WHERE t.client_id=@clientId AND t.source_service_id=@serviceId
                UNION ALL
                SELECT t.amount FROM public.balance_transfers t WHERE t.target_client_id=@clientId AND t.target_service_id=@serviceId
                UNION ALL
                SELECT -result.amount FROM public.calendar_active_results result
                JOIN public.calendar_meetings m ON m.id=result.meeting_id
                WHERE result.client_id=@clientId AND m.service_id=@serviceId
            ) m
            """).WithParameter("clientId", command.ClientId).WithParameter("serviceId", command.SourceServiceId)
            .GetSingleAsync<decimal>(token);
        var available = BalanceTransferRules.EnsureAvailable(Money.Create(amount).Value, sourceBalance);
        if (available.IsFailure) return available.Error;

        var fundingSources = await FundingSourceReader.ReadAvailableAsync(transaction, command.ClientId,
            command.SourceServiceId, now, token);
        var fundingAllocations = FundingSourceReader.Allocate(fundingSources, amount);
        if (fundingAllocations.Count == 0)
            return Error(new FinanceError.InsufficientBalance(), "sourceServiceId");

        var protectedComment = protection.Protect(command.Comment, Context(command.CommandId));
        var protectedFingerprint = protection.Protect(Convert.ToBase64String(command.Fingerprint), FingerprintContext(command.CommandId));
        await transaction.Query("""
            INSERT INTO public.balance_transfers(id,client_id,target_client_id,source_service_id,target_service_id,
                quantity,unit_price,custom_amount,amount,transferred_at,author_staff_id,protected_comment,protected_request_fingerprint,
                target_unit_price_snapshot)
            VALUES (@id,@client,@targetClient,@source,@target,@quantity,@price,@customAmount,@amount,@now,@author,@comment,@fingerprint,
                @targetUnitPrice)
            """).WithParameter("id", command.CommandId).WithParameter("client", command.ClientId)
            .WithParameter("targetClient", targetClientId)
            .WithParameter("source", command.SourceServiceId).WithParameter("target", command.TargetServiceId)
            .WithParameter("quantity", command.Quantity).WithParameter("price", command.CustomAmount is null ? target.UnitPrice : null)
            .WithParameter("customAmount", command.CustomAmount)
            .WithParameter("amount", amount).WithParameter("now", now).WithParameter("author", command.AuthorId.Value)
            .WithParameter("targetUnitPrice", targetUnitPrice)
            .WithParameter("comment", protectedComment).WithParameter("fingerprint", protectedFingerprint).ExecuteAsync(token);
        await transaction.Query("""
            INSERT INTO public.balance_transfer_source_snapshots(transfer_id,unattributed_amount)
            VALUES (@transferId,0)
            """).WithParameter("transferId", command.CommandId).ExecuteAsync(token);
        for (var index = 0; index < fundingAllocations.Count; index++)
        {
            token.ThrowIfCancellationRequested();
            var allocation = fundingAllocations[index];
            await transaction.Query("""
                INSERT INTO public.balance_transfer_source_allocations(transfer_id,ordinal,source_kind,source_id,amount,unit_price)
                VALUES (@transferId,@ordinal,@kind,@sourceId,@amount,@unitPrice)
                """).WithParameter("transferId", command.CommandId).WithParameter("ordinal", index)
                .WithParameter("kind", allocation.Kind).WithParameter("sourceId", allocation.Id)
                .WithParameter("amount", allocation.Amount).WithParameter("unitPrice", allocation.UnitPrice)
                .ExecuteAsync(token);
        }
        var row = await transaction.Query("""
            SELECT t.id AS "Id",t.client_id AS "ClientId",
                concat_ws(' ',NULLIF(btrim(source_client.last_name),''),NULLIF(btrim(source_client.first_name),''),NULLIF(btrim(source_client.middle_name),'')) AS "SourceClientName",
                t.target_client_id AS "TargetClientId",
                concat_ws(' ',NULLIF(btrim(target_client.last_name),''),NULLIF(btrim(target_client.first_name),''),NULLIF(btrim(target_client.middle_name),'')) AS "TargetClientName",
                t.source_service_id AS "SourceServiceId",
                source.name AS "SourceServiceName",t.target_service_id AS "TargetServiceId",
                target.name AS "TargetServiceName",t.quantity AS "Quantity",t.unit_price AS "UnitPrice",
                t.custom_amount AS "CustomAmount",t.amount AS "Amount",t.transferred_at AS "TransferredAt",t.protected_comment AS "ProtectedComment"
            FROM public.balance_transfers t JOIN public.services source ON source.id=t.source_service_id
            JOIN public.services target ON target.id=t.target_service_id
            JOIN public.clients source_client ON source_client.id=t.client_id
            JOIN public.clients target_client ON target_client.id=t.target_client_id WHERE t.id=@id
            """).WithParameter("id", command.CommandId).GetSingleAsync<TransferRow>(token);
        await transaction.CommitAsync(token);
        return ToEntry(row, command.Comment);
    }

    private bool Matches(BalanceTransferCommand command, string stored)
    {
        var fingerprint = protection.Unprotect(stored, FingerprintContext(command.CommandId));
        if (fingerprint is null) return false;
        try { return CryptographicOperations.FixedTimeEquals(Convert.FromBase64String(fingerprint), command.Fingerprint); }
        catch (FormatException) { return false; }
    }

    private static async Task<UnitResult<ErrorList>> AuthorizeRead(DatabaseTransaction tx, StaffId staffId,
        DateTimeOffset now, CancellationToken token)
    {
        var transfer = await StaffPolicyStore.AuthorizeWriteAsync(tx, staffId, StaffPermission.BalanceTransfer,
            [now], token, requiredDataScope: PermissionDataScope.Available, requireCorrectionComment: false);
        if (transfer.IsFailure) return transfer;
        return await StaffPolicyStore.AuthorizeWriteAsync(tx, staffId, StaffPermission.FinanceRead,
            [now], token, requiredDataScope: PermissionDataScope.Available, requiredTimeScope: PermissionTimeScope.Any);
    }

    private static async Task<UnitResult<ErrorList>> AuthorizeWrite(DatabaseTransaction tx, StaffId staffId,
        DateTimeOffset now, string? comment, CancellationToken token)
    {
        var transfer = await StaffPolicyStore.AuthorizeWriteAsync(tx, staffId, StaffPermission.BalanceTransfer,
            [now], token, correctionComment: comment, requiredDataScope: PermissionDataScope.Available);
        if (transfer.IsFailure) return transfer;
        return await StaffPolicyStore.AuthorizeWriteAsync(tx, staffId, StaffPermission.FinanceRead,
            [now], token, requiredDataScope: PermissionDataScope.Available, requiredTimeScope: PermissionTimeScope.Any);
    }

    private static async Task<DateTimeOffset> DatabaseNow(DatabaseTransaction tx, CancellationToken token)
    {
        var value = await tx.Query("SELECT clock_timestamp()").GetSingleAsync<DateTime>(token);
        return new DateTimeOffset(DateTime.SpecifyKind(value, DateTimeKind.Utc), TimeSpan.Zero);
    }
    private static string Context(Guid id) => $"balance-transfers/{id:N}/comment";
    private static string FingerprintContext(Guid id) => $"balance-transfers/{id:N}/fingerprint";
    private static ErrorList Error(DomainError error, string? field = null) => ErrorList.Single(error, field);
    private static BalanceTransferEntry ToEntry(TransferRow row, string? comment) => new(row.Id,row.ClientId,
        row.SourceClientName,row.SourceServiceId,row.SourceServiceName,row.TargetClientId,row.TargetClientName,
        row.TargetServiceId,row.TargetServiceName,row.Quantity,row.UnitPrice,row.CustomAmount,row.Amount,
        Utc(row.TransferredAt),comment);
    private static DateTimeOffset Utc(DateTime value) => new(DateTime.SpecifyKind(value, DateTimeKind.Utc), TimeSpan.Zero);
    private sealed record TargetRow(string Name, bool IsArchived, bool IsConsultation, decimal? UnitPrice);
    private class TransferRow
    {
        public Guid Id { get; init; } public Guid ClientId { get; init; }
        public string SourceClientName { get; init; } = ""; public Guid TargetClientId { get; init; }
        public string TargetClientName { get; init; } = "";
        public Guid SourceServiceId { get; init; } public string SourceServiceName { get; init; } = "";
        public Guid TargetServiceId { get; init; } public string TargetServiceName { get; init; } = "";
        public int? Quantity { get; init; } public decimal? UnitPrice { get; init; }
        public decimal? CustomAmount { get; init; } public decimal Amount { get; init; }
        public DateTime TransferredAt { get; init; } public string? ProtectedComment { get; init; }
    }
    private sealed class ReceiptRow : TransferRow { public Guid AuthorId { get; init; } public string? Fingerprint { get; init; } }
}
