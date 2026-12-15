using System.Security.Cryptography;
using System.Text.Json;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Clients;
using MelodyTrack.Rewrite.Persistence.Security;

namespace MelodyTrack.Rewrite.Persistence.Finance;

/// <summary>Reads payment editor options and applies audited payment corrections and deletions.</summary>
/// <param name="database">Provides transactional access to payment and permission records.</param>
/// <param name="protection">Protects stored comments and mutation request fingerprints.</param>
public sealed class PaymentMaintenanceStore(Database database, PersonalDataProtector protection) : IPaymentMaintenanceStore
{
    /// <inheritdoc />
    public async Task<Result<PaymentEditOptions, ErrorList>> ReadEditOptionsAsync(Guid paymentId, StaffId staffId,
        string? clientQuery, Guid? serviceId, DateTimeOffset? requestedPaidAt, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using var transaction = await database.BeginTransactionAsync(cancellationToken);
        var now = await DatabaseNow(transaction, cancellationToken);
        var financeAuth = await StaffPolicyStore.AuthorizeWriteAsync(transaction, staffId, StaffPermission.FinanceRead,
            [now], cancellationToken, requiredDataScope: PermissionDataScope.Available,
            requiredTimeScope: PermissionTimeScope.Any);
        if (financeAuth.IsFailure) return financeAuth.Error;
        var editAuth = await StaffPolicyStore.AuthorizeWriteAsync(transaction, staffId, StaffPermission.PaymentCorrect,
            [now], cancellationToken, requiredDataScope: PermissionDataScope.Available, requireCorrectionComment: false);
        if (editAuth.IsFailure) return editAuth.Error;
        var payment = await transaction.Query("""
            SELECT p.id AS "Id",p.version AS "Version",p.client_id AS "ClientId",
                concat_ws(' ',c.last_name,c.first_name,c.middle_name) AS "ClientName",p.service_id AS "ServiceId",
                s.name AS "ServiceName",p.quantity AS "Quantity",p.unit_price AS "UnitPrice",p.amount AS "Amount",
                p.paid_at AS "PaidAt",p.protected_comment AS "ProtectedComment",c.is_archived AS "ClientArchived"
            FROM public.payments p JOIN public.clients c ON c.id=p.client_id JOIN public.services s ON s.id=p.service_id
            WHERE p.id=@id AND NOT p.is_deleted
            """).WithParameter("id", paymentId).GetSingleOrDefaultAsync<PaymentRow>(cancellationToken);
        if (payment is null) return ErrorList.Single(new ModelError.NotFound(), "paymentId");
        var currentPaidAt = Utc(payment.PaidAt);
        var selectedDate = Normalize(requestedPaidAt ?? currentPaidAt);
        var authorization = await StaffPolicyStore.AuthorizeWriteAsync(transaction, staffId,
            StaffPermission.PaymentCorrect, [currentPaidAt, selectedDate], cancellationToken,
            requiredDataScope: PermissionDataScope.Available, requireCorrectionComment: false);
        if (authorization.IsFailure) return authorization.Error;
        var clients = await transaction.Query("""
            SELECT id AS "Id",last_name AS "LastName",first_name AS "FirstName",middle_name AS "MiddleName"
            FROM public.clients
            ORDER BY last_name,first_name,middle_name,id
            """).GetAllAsync<ClientSearchRow>(cancellationToken);
        var matches = ClientNameSearch.FindBestMatches(clients, clientQuery,
            row => [row.LastName, row.FirstName, row.MiddleName ?? string.Empty], cancellationToken);
        var hasMore = matches.Length > 25;
        var clientOptions = matches.Take(25).Select(row => new PaymentEditorClientOption(row.Id,
            string.Join(' ', new[] { row.LastName, row.FirstName, row.MiddleName }.Where(part => part is not null))))
            .ToList();
        if (clientOptions.All(option => option.Id != payment.ClientId))
            clientOptions.Insert(0, new(payment.ClientId, payment.ClientName));
        if (clientOptions.Count > 26) clientOptions.RemoveAt(clientOptions.Count - 1);
        var services = await transaction.Query("""
            SELECT id AS "Id",name AS "Name" FROM public.services
            ORDER BY name,id
            """).GetAllAsync<PaymentEditorServiceOption>(cancellationToken);
        PaymentPriceQuote? quote = null;
        if (serviceId is { } selectedService && requestedPaidAt is not null)
        {
            var price = await transaction.Query("""
                SELECT amount FROM public.service_prices WHERE service_id=@serviceId AND effective_from<=@paidAt
                ORDER BY effective_from DESC LIMIT 1
                """).WithParameter("serviceId", selectedService).WithParameter("paidAt", selectedDate.UtcDateTime)
                .GetSingleOrDefaultAsync<decimal?>(cancellationToken);
            quote = new(selectedService, selectedDate, price);
        }
        var comment = protection.Unprotect(payment.ProtectedComment, PaymentContext(payment.Id));
        var priceHistory = await PaymentPriceHistoryReader.ReadAsync(transaction, true, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return new PaymentEditOptions(new(payment.Id, payment.Version, payment.ClientId, payment.ClientName,
            payment.ServiceId, payment.ServiceName, payment.Quantity, payment.UnitPrice, payment.Amount,
            currentPaidAt, comment), clientOptions, hasMore, services, quote) { PriceHistory = priceHistory };
    }

    /// <inheritdoc />
    public Task<Result<PaymentMutationReceipt, ErrorList>> CorrectAsync(Guid paymentId, Guid commandId,
        int expectedVersion, PaymentCorrection correction, StaffId staffId, CancellationToken cancellationToken) =>
        MutateAsync(paymentId, commandId, expectedVersion, correction, staffId, false, cancellationToken);

    /// <inheritdoc />
    public Task<Result<PaymentMutationReceipt, ErrorList>> DeleteAsync(Guid paymentId, Guid commandId,
        int expectedVersion, StaffId staffId, CancellationToken cancellationToken) =>
        MutateAsync(paymentId, commandId, expectedVersion, null, staffId, true, cancellationToken);

    private async Task<Result<PaymentMutationReceipt, ErrorList>> MutateAsync(Guid paymentId, Guid commandId,
        int expectedVersion, PaymentCorrection? correction, StaffId staffId, bool deleting,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using var transaction = await database.BeginTransactionAsync(cancellationToken);
        await transaction.Query("SELECT pg_advisory_xact_lock(hashtextextended(@key,0))")
            .WithParameter("key", "payment-mutation:" + commandId.ToString("N")).ExecuteAsync(cancellationToken);
        var operation = deleting ? "delete" : "correct";
        var now = await DatabaseNow(transaction, cancellationToken);
        var permission = deleting ? StaffPermission.PaymentDelete : StaffPermission.PaymentCorrect;
        var currentAuthorization = await StaffPolicyStore.AuthorizeWriteAsync(transaction, staffId, permission,
            [now], cancellationToken, correctionComment: correction?.Comment,
            requiredDataScope: PermissionDataScope.Available);
        if (currentAuthorization.IsFailure) return currentAuthorization.Error;
        var requestHash = HashRequest(paymentId, expectedVersion, correction, operation);
        var receipt = await transaction.Query("""
            SELECT payment_id AS "PaymentId",author_staff_id AS "AuthorId",operation AS "Operation",
                request_hash AS "RequestFingerprint",version AS "Version",client_id AS "ClientId",service_id AS "ServiceId",
                quantity AS "Quantity",unit_price AS "UnitPrice",amount AS "Amount",paid_at AS "PaidAt",
                before_paid_at AS "BeforePaidAt"
            FROM public.payment_mutation_receipts WHERE command_id=@id
            """).WithParameter("id", commandId).GetSingleOrDefaultAsync<MutationReceiptRow>(cancellationToken);
        if (receipt is not null)
        {
            var replayAuthorization = await StaffPolicyStore.AuthorizeWriteAsync(transaction, staffId,
                deleting ? StaffPermission.PaymentDelete : StaffPermission.PaymentCorrect,
                [Utc(receipt.BeforePaidAt), Utc(receipt.PaidAt)], cancellationToken,
                correctionComment: correction?.Comment, requiredDataScope: PermissionDataScope.Available);
            if (replayAuthorization.IsFailure) return replayAuthorization.Error;
            if (receipt.PaymentId != paymentId || receipt.AuthorId != staffId.Value || receipt.Operation != operation
                || !MatchesRequest(paymentId, receipt.RequestFingerprint, requestHash)) return Conflict("commandId");
            await transaction.CommitAsync(cancellationToken);
            return ToReceipt(receipt);
        }
        var observed = await transaction.Query("SELECT client_id AS \"ClientId\", version AS \"Version\" FROM public.payments WHERE id=@id AND NOT is_deleted")
            .WithParameter("id", paymentId).GetSingleOrDefaultAsync<PaymentOwnerRow>(cancellationToken);
        if (observed is null) return Missing("paymentId");
        var clientsToLock = new[] { observed.ClientId, correction?.ClientId ?? observed.ClientId }.Distinct().Order().ToArray();
        var lockedClients = await transaction.Query("SELECT id FROM public.clients WHERE id=ANY(@ids) ORDER BY id FOR UPDATE")
            .WithParameter("ids", clientsToLock).GetAllAsync<Guid>(cancellationToken);
        if (lockedClients.Count != clientsToLock.Length) return Missing("clientId");

        var current = await transaction.Query("""
            SELECT id AS "Id",version AS "Version",client_id AS "ClientId",service_id AS "ServiceId",
                quantity AS "Quantity",unit_price AS "UnitPrice",amount AS "Amount",paid_at AS "PaidAt",
                protected_comment AS "ProtectedComment",is_deleted AS "IsDeleted"
            FROM public.payments WHERE id=@id AND NOT is_deleted FOR UPDATE
            """).WithParameter("id", paymentId).GetSingleOrDefaultAsync<MutablePaymentRow>(cancellationToken);
        if (current is null || current.IsDeleted) return Missing("paymentId");
        if (current.ClientId != observed.ClientId) return Conflict("expectedVersion");
        if (current.Version != expectedVersion) return Conflict("expectedVersion");
        var dates = deleting ? new[] { Utc(current.PaidAt) } : [Utc(current.PaidAt), correction!.PaidAt];
        var authorization = await StaffPolicyStore.AuthorizeWriteAsync(transaction, staffId, permission, dates,
            cancellationToken, correctionComment: correction?.Comment,
            requiredDataScope: PermissionDataScope.Available);
        if (authorization.IsFailure) return authorization.Error;
        Guid clientId;
        Guid serviceId;
        int? quantity;
        decimal? unitPrice;
        decimal amount;
        DateTimeOffset paidAt;
        string? protectedComment = current.ProtectedComment;
        string[] changedFields;
        var oldComment = protection.Unprotect(current.ProtectedComment, PaymentContext(paymentId));
        if (deleting)
        {
            clientId = current.ClientId; serviceId = current.ServiceId; quantity = current.Quantity;
            unitPrice = current.UnitPrice; amount = current.Amount; paidAt = Utc(current.PaidAt);
            changedFields = ["deleted"];
            var finalAuthorization = await StaffPolicyStore.AuthorizeWriteAsync(transaction, staffId, permission,
                [paidAt], cancellationToken, correctionComment: correction?.Comment,
                requiredDataScope: PermissionDataScope.Available);
            if (finalAuthorization.IsFailure) return finalAuthorization.Error;
            await transaction.Query("UPDATE public.payments SET is_deleted=true WHERE id=@id AND version=@version")
                .WithParameter("id", paymentId).WithParameter("version", expectedVersion).ExecuteAsync(cancellationToken);
        }
        else
        {
            var value = correction!;
            clientId = value.ClientId; serviceId = value.ServiceId; paidAt = Normalize(value.PaidAt);
            var clientExists = await transaction.Query("SELECT id FROM public.clients WHERE id=@id FOR SHARE")
                .WithParameter("id", clientId).GetSingleOrDefaultAsync<Guid?>(cancellationToken);
            if (clientExists is null) return ErrorList.Single(new ModelError.NotFound(), "clientId");
            var serviceExists = await transaction.Query("SELECT id FROM public.services WHERE id=@id FOR SHARE")
                .WithParameter("id", serviceId).GetSingleOrDefaultAsync<Guid?>(cancellationToken);
            if (serviceExists is null) return ErrorList.Single(new ModelError.NotFound(), "serviceId");
            decimal? tariff = null;
            if (PaymentCorrectionRules.RequiresRepricing(new(current.ServiceId), current.Quantity, Utc(current.PaidAt),
                    new(serviceId), value.Quantity, paidAt))
            {
                tariff = await transaction.Query("""
                    SELECT amount FROM public.service_prices WHERE service_id=@serviceId AND effective_from<=@paidAt
                    ORDER BY effective_from DESC LIMIT 1 FOR SHARE
                    """).WithParameter("serviceId", serviceId).WithParameter("paidAt", paidAt.UtcDateTime)
                    .GetSingleOrDefaultAsync<decimal?>(cancellationToken);
            }
            var financialTerms = PaymentCorrectionRules.ResolveTerms(new(current.ServiceId), current.Quantity,
                current.UnitPrice, current.Amount, Utc(current.PaidAt), new(serviceId), value.Quantity, paidAt,
                tariff, value.ExpectedUnitPrice);
            if (financialTerms.IsFailure) return financialTerms.Error;
            quantity = financialTerms.Value.Quantity;
            unitPrice = financialTerms.Value.UnitPrice;
            amount = financialTerms.Value.Amount;
            protectedComment = protection.Protect(value.Comment, PaymentContext(paymentId));
            changedFields = ChangedFields(current, value, unitPrice, amount, oldComment);
            // Recheck after payment, client, service and (when needed) tariff locks. The date window
            // may have rolled over while waiting for those locks.
            var finalAuthorization = await StaffPolicyStore.AuthorizeWriteAsync(transaction, staffId, permission,
                [Utc(current.PaidAt), paidAt], cancellationToken, correctionComment: value.Comment,
                requiredDataScope: PermissionDataScope.Available);
            if (finalAuthorization.IsFailure) return finalAuthorization.Error;
            if (changedFields.Length > 0)
            {
                await transaction.Query("""
                    UPDATE public.payments SET client_id=@clientId,service_id=@serviceId,quantity=@quantity,
                        unit_price=@unitPrice,amount=@amount,paid_at=@paidAt,protected_comment=@comment
                    WHERE id=@id AND version=@version
                    """).WithParameter("clientId", clientId).WithParameter("serviceId", serviceId)
                    .WithParameter("quantity", quantity).WithParameter("unitPrice", unitPrice).WithParameter("amount", amount)
                    .WithParameter("paidAt", paidAt).WithParameter("comment", protectedComment)
                    .WithParameter("id", paymentId).WithParameter("version", expectedVersion).ExecuteAsync(cancellationToken);
            }
        }
        var changed = changedFields.Length > 0;
        var newVersion = changed
            ? await transaction.Query("SELECT version FROM public.payments WHERE id=@id")
                .WithParameter("id", paymentId).GetSingleAsync<int>(cancellationToken)
            : expectedVersion;
        if (changed)
            await transaction.Query("""
            INSERT INTO public.payment_audit_markers(entry_id,payment_id,author_staff_id,operation,changed_fields,
                before_client_id,after_client_id,before_service_id,after_service_id,before_quantity,after_quantity,
                before_unit_price,after_unit_price,before_amount,after_amount,before_paid_at,after_paid_at)
            VALUES (@id,@paymentId,@author,@operation,@fields,@beforeClient,@afterClient,@beforeService,@afterService,
                @beforeQuantity,@afterQuantity,@beforeUnitPrice,@afterUnitPrice,@beforeAmount,@afterAmount,@beforeDate,@afterDate)
            """).WithParameter("id", commandId).WithParameter("paymentId", paymentId).WithParameter("author", staffId.Value)
            .WithParameter("operation", deleting ? "payment.deleted" : "payment.corrected")
            .WithParameter("fields", changedFields).WithParameter("beforeClient", current.ClientId)
            .WithParameter("afterClient", deleting ? null : clientId).WithParameter("beforeService", current.ServiceId)
            .WithParameter("afterService", deleting ? null : serviceId).WithParameter("beforeQuantity", current.Quantity)
            .WithParameter("afterQuantity", deleting ? null : quantity).WithParameter("beforeUnitPrice", current.UnitPrice)
            .WithParameter("afterUnitPrice", deleting ? null : unitPrice).WithParameter("beforeAmount", current.Amount)
            .WithParameter("afterAmount", deleting ? null : amount).WithParameter("beforeDate", Utc(current.PaidAt))
            .WithParameter("afterDate", deleting ? null : paidAt).ExecuteAsync(cancellationToken);
        var result = new PaymentMutationReceipt(paymentId, newVersion, amount, unitPrice, quantity, clientId, serviceId, paidAt);
        await transaction.Query("""
            INSERT INTO public.payment_mutation_receipts(command_id,payment_id,author_staff_id,operation,request_hash,
                version,client_id,service_id,quantity,unit_price,amount,paid_at,before_paid_at)
            VALUES (@command,@payment,@author,@operation,@hash,@version,@client,@service,@quantity,@unitPrice,@amount,@paidAt,@beforePaidAt)
            """).WithParameter("command", commandId).WithParameter("payment", paymentId).WithParameter("author", staffId.Value)
            .WithParameter("operation", operation).WithParameter("hash", requestHash).WithParameter("version", result.Version)
            .WithParameter("client", result.ClientId).WithParameter("service", result.ServiceId).WithParameter("quantity", result.Quantity)
            .WithParameter("unitPrice", result.UnitPrice).WithParameter("amount", result.Amount).WithParameter("paidAt", result.PaidAt)
            .WithParameter("beforePaidAt", Utc(current.PaidAt))
            .ExecuteAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return result;
    }

    private static string[] ChangedFields(MutablePaymentRow current, PaymentCorrection value, decimal? unitPrice,
        decimal amount, string? oldComment)
    {
        var fields = new List<string>();
        if (current.ClientId != value.ClientId) fields.Add("clientId");
        if (current.ServiceId != value.ServiceId) fields.Add("serviceId");
        if (current.Quantity != value.Quantity) fields.Add("quantity");
        if (current.UnitPrice != unitPrice) fields.Add("unitPrice");
        if (current.Amount != amount) fields.Add("amount");
        if (Utc(current.PaidAt) != Normalize(value.PaidAt)) fields.Add("paidAt");
        if (!string.Equals(oldComment, value.Comment, StringComparison.Ordinal)) fields.Add("comment");
        return fields.ToArray();
    }

    private string HashRequest(Guid paymentId, int version, PaymentCorrection? correction, string operation)
    {
        var hash = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new { paymentId, version, correction, operation }));
        return protection.Protect(Convert.ToBase64String(hash), $"payment-commands/{paymentId:N}/fingerprint")!;
    }
    private bool MatchesRequest(Guid paymentId, string protectedFingerprint, string candidate)
    {
        var persisted = protection.Unprotect(protectedFingerprint, $"payment-commands/{paymentId:N}/fingerprint");
        var supplied = protection.Unprotect(candidate, $"payment-commands/{paymentId:N}/fingerprint");
        if (persisted is null || supplied is null) return false;
        try { return CryptographicOperations.FixedTimeEquals(Convert.FromBase64String(persisted), Convert.FromBase64String(supplied)); }
        catch (FormatException) { return false; }
    }
    private static PaymentMutationReceipt ToReceipt(MutationReceiptRow row) =>
        new(row.PaymentId, row.Version, row.Amount, row.UnitPrice, row.Quantity, row.ClientId, row.ServiceId, Utc(row.PaidAt));
    private static DateTimeOffset Utc(DateTime value) => new(DateTime.SpecifyKind(value, DateTimeKind.Utc), TimeSpan.Zero);
    private static DateTimeOffset Normalize(DateTimeOffset value)
    {
        var utc = value.ToUniversalTime();
        return utc.AddTicks(-(utc.Ticks % 10));
    }
    private static async Task<DateTimeOffset> DatabaseNow(DatabaseTransaction transaction, CancellationToken token) =>
        Utc(await transaction.Query("SELECT clock_timestamp()").GetSingleAsync<DateTime>(token));
    private static string PaymentContext(Guid id) => $"payments/{id:N}/comment";
    private static Result<PaymentMutationReceipt, ErrorList> Missing(string field) => ErrorList.Single(new ModelError.NotFound(), field);
    private static Result<PaymentMutationReceipt, ErrorList> Conflict(string field) => ErrorList.Single(new ModelError.InvalidState(), field);
    private static Result<PaymentMutationReceipt, ErrorList> Invalid(string field) => ErrorList.Single(new ModelError.InvalidValue(), field);
    private sealed record PaymentRow(Guid Id, int Version, Guid ClientId, string ClientName, Guid ServiceId,
        string ServiceName, int? Quantity, decimal? UnitPrice, decimal Amount, DateTime PaidAt,
        string? ProtectedComment, bool ClientArchived);
    private sealed record ClientSearchRow(Guid Id, string LastName, string FirstName, string? MiddleName)
    {
        public override string ToString() => nameof(ClientSearchRow);
    }
    private sealed record MutablePaymentRow(Guid Id, int Version, Guid ClientId, Guid ServiceId, int? Quantity,
        decimal? UnitPrice, decimal Amount, DateTime PaidAt, string? ProtectedComment, bool IsDeleted);
    private sealed record PaymentOwnerRow(Guid ClientId, int Version);
    private sealed record MutationReceiptRow(Guid PaymentId, Guid AuthorId, string Operation, string RequestFingerprint,
        int Version, Guid ClientId, Guid ServiceId, int? Quantity, decimal? UnitPrice, decimal Amount, DateTime PaidAt,
        DateTime BeforePaidAt);
}
