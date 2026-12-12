using System.Security.Cryptography;
using System.Text;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Security;

namespace MelodyTrack.Rewrite.Persistence.Finance;

/// <summary>Stores one payment together with its protected command receipt in the same transaction.</summary>
public sealed class PaymentCreationStore(Database database, PersonalDataProtector protection) : IPaymentCreationStore
{
    /// <inheritdoc />
    public async Task<Result<Payment, ErrorList>> CreateAsync(PaymentCreationCommand command,
        Func<PaymentCreationSnapshot, Result<Payment, ErrorList>> decide, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using var transaction = await database.BeginTransactionAsync(cancellationToken);
        await transaction.Query("SELECT pg_advisory_xact_lock(hashtextextended(@key,0))")
            .WithParameter("key", "payment-command:" + command.Id.ToString("N"))
            .ExecuteAsync(cancellationToken);

        var requestNowValue = await transaction.Query("SELECT clock_timestamp()")
            .GetSingleAsync<DateTime>(cancellationToken);
        var requestNow = Normalize(new DateTimeOffset(DateTime.SpecifyKind(requestNowValue, DateTimeKind.Utc), TimeSpan.Zero));
        var firstAuthorization = await StaffPolicyStore.AuthorizeWriteAsync(transaction, command.AuthorId,
            StaffPermission.PaymentRecord, [requestNow], cancellationToken,
            requiredDataScope: PermissionDataScope.Available);
        if (firstAuthorization.IsFailure) return firstAuthorization.Error;

        var receipt = await transaction.Query("""
            SELECT payment_id AS "Id", client_id AS "ClientId", service_id AS "ServiceId", author_staff_id AS "AuthorId",
                quantity AS "Quantity", unit_price AS "UnitPrice", amount AS "Amount", paid_at AS "PaidAt",
                protected_comment AS "ProtectedComment", protected_request_fingerprint AS "Fingerprint"
            FROM public.payment_create_receipts WHERE payment_id=@id
            """).WithParameter("id", command.Id).GetSingleOrDefaultAsync<PaymentRow>(cancellationToken);
        if (receipt is not null)
        {
            if (receipt.AuthorId != command.AuthorId.Value || receipt.ClientId != command.ClientId.Value
                || receipt.Fingerprint is null
                || !MatchesFingerprint(command.Id, receipt.Fingerprint, command.Fingerprint))
                return Conflict("commandId");
            return Restore(receipt);
        }
        var paymentIdExists = await transaction.Query("SELECT EXISTS(SELECT 1 FROM public.payments WHERE id=@id)")
            .WithParameter("id", command.Id).GetSingleAsync<bool>(cancellationToken);
        if (paymentIdExists) return Conflict("commandId");

        var paidAtCandidate = command.Values.PaidAt;
        var newAuthorization = await StaffPolicyStore.AuthorizeWriteAsync(transaction, command.AuthorId,
            StaffPermission.PaymentRecord, [paidAtCandidate ?? requestNow], cancellationToken,
            requiredDataScope: PermissionDataScope.Available);
        if (newAuthorization.IsFailure) return newAuthorization.Error;

        var client = await transaction.Query("""
            SELECT is_archived AS "IsArchived" FROM public.clients WHERE id=@id FOR UPDATE
            """).WithParameter("id", command.ClientId.Value).GetSingleOrDefaultAsync<ClientRow>(cancellationToken);
        if (client is null) return ErrorList.Single(new ModelError.NotFound(), "clientId");

        var serviceRow = await transaction.Query("""
            SELECT id AS "Id", name AS "Name", duration_minutes AS "DurationMinutes",
                is_consultation AS "IsConsultation", is_archived AS "IsArchived"
            FROM public.services WHERE id=@id FOR SHARE
            """).WithParameter("id", command.Values.ServiceId.Value).GetSingleOrDefaultAsync<ServiceRow>(cancellationToken);
        if (serviceRow is null) return ErrorList.Single(new ModelError.NotFound(), "serviceId");
        var priceRows = await transaction.Query("""
            SELECT effective_from AS "EffectiveFrom", amount AS "Amount"
            FROM public.service_prices WHERE service_id=@id ORDER BY effective_from
            """).WithParameter("id", command.Values.ServiceId.Value).GetAllAsync<PriceRow>(cancellationToken);
        var prices = priceRows.Select(row => ServicePrice.Create(new DateTimeOffset(row.EffectiveFrom, TimeSpan.Zero), row.Amount))
            .ToArray();
        if (prices.Any(price => price.IsFailure)) return ErrorList.Single(new ModelError.InvalidState(), "service");
        var service = ServiceRules.Restore(new ServiceId(serviceRow.Id), serviceRow.Name,
            LessonDuration.Create(serviceRow.DurationMinutes).Value, serviceRow.IsConsultation, prices.Select(price => price.Value));
        if (service.IsFailure) return service.Error;
        if (serviceRow.IsArchived) return ErrorList.Single(new ModelError.InvalidState(), "serviceId");

        var databaseNow = await transaction.Query("SELECT clock_timestamp()")
            .GetSingleAsync<DateTime>(cancellationToken);
        var now = Normalize(new DateTimeOffset(DateTime.SpecifyKind(databaseNow, DateTimeKind.Utc), TimeSpan.Zero));
        var paidAt = Normalize(paidAtCandidate ?? now);
        // Recheck after waiting for subject locks; an administrator's Moscow-day window may have rolled over.
        var finalAuthorization = await StaffPolicyStore.AuthorizeWriteAsync(transaction, command.AuthorId,
            StaffPermission.PaymentRecord, [paidAt], cancellationToken,
            requiredDataScope: PermissionDataScope.Available);
        if (finalAuthorization.IsFailure) return finalAuthorization.Error;

        var serviceBalance = await transaction.Query("""
            SELECT coalesce(sum(m.amount),0)::numeric FROM (
                SELECT p.amount FROM public.payments p
                WHERE p.client_id=@clientId AND p.service_id=@serviceId AND NOT p.is_deleted
                UNION ALL
                SELECT -transfer.amount FROM public.balance_transfers transfer
                WHERE transfer.client_id=@clientId AND transfer.source_service_id=@serviceId
                UNION ALL
                SELECT transfer.amount FROM public.balance_transfers transfer
                WHERE transfer.target_client_id=@clientId AND transfer.target_service_id=@serviceId
                UNION ALL
                SELECT -result.amount FROM public.calendar_active_results result
                JOIN public.calendar_meetings meeting ON meeting.id=result.meeting_id
                WHERE result.client_id=@clientId AND meeting.service_id=@serviceId
            ) m
            """).WithParameter("clientId", command.ClientId.Value)
            .WithParameter("serviceId", command.Values.ServiceId.Value).GetSingleAsync<decimal>(cancellationToken);
        if (serviceBalance < 0)
            return ErrorList.Single(new FinanceError.ExistingDebt(), "serviceId");

        var payments = new List<Payment>();
        // Unknown imported payment conditions cannot be restored as domain payments. Their recorded amount
        // remains available to balance reads; current creation rules need only known payment terms.
        var paymentRows = await transaction.Query("""
                SELECT id AS "Id", client_id AS "ClientId", service_id AS "ServiceId", author_staff_id AS "AuthorId",
                    quantity AS "Quantity", unit_price AS "UnitPrice", amount AS "Amount", paid_at AS "PaidAt",
                    protected_comment AS "ProtectedComment",
                    protected_request_fingerprint AS "Fingerprint"
                FROM public.payments WHERE client_id=@clientId AND NOT is_deleted AND quantity IS NOT NULL AND unit_price IS NOT NULL
                """).WithParameter("clientId", command.ClientId.Value).GetAllAsync<PaymentRow>(cancellationToken);
        payments.EnsureCapacity(paymentRows.Count);
        foreach (var row in paymentRows)
        {
            var restored = Restore(row);
            if (restored.IsFailure) return restored.Error;
            payments.Add(restored.Value);
        }

        // Appointment settlements are not currently persisted by this store. When settlement persistence is added,
        // load those facts here so payment decisions can account for the available history.
        var snapshot = new PaymentCreationSnapshot(service.Value, client.IsArchived, payments, [], now, paidAt);
        var result = decide(snapshot);
        if (result.IsFailure) return result.Error;
        var payment = result.Value;
        var terms = payment.Conditions;
        if (payment.Id.Value != command.Id || payment.ClientId != command.ClientId || terms is null
            || terms.ServiceId != service.Value.Id || terms.DiscountId is not null || terms.Discount is not null
            || terms.Quantity != command.Values.Quantity)
            return ErrorList.Single(new ModelError.InvalidState(), "payment");

        var protectedComment = protection.Protect(payment.Comment, PaymentContext(command.Id, "comment"));
        var protectedFingerprint = ProtectFingerprint(command.Id, command.Fingerprint);
        await transaction.Query("""
            INSERT INTO public.payments(id,client_id,service_id,author_staff_id,quantity,unit_price,amount,paid_at,
                recorded_at,protected_comment,protected_request_fingerprint)
            VALUES (@id,@clientId,@serviceId,@authorId,@quantity,@unitPrice,@amount,@paidAt,@recordedAt,@comment,@fingerprint)
            """).WithParameter("id", payment.Id.Value).WithParameter("clientId", payment.ClientId.Value)
            .WithParameter("serviceId", terms.ServiceId.Value).WithParameter("authorId", command.AuthorId.Value)
            .WithParameter("quantity", terms.Quantity).WithParameter("unitPrice", terms.UnitPrice.Amount)
            .WithParameter("amount", payment.Amount.Amount).WithParameter("paidAt", payment.PaidAt)
            .WithParameter("recordedAt", now).WithParameter("comment", protectedComment)
            .WithParameter("fingerprint", protectedFingerprint).ExecuteAsync(cancellationToken);
        await transaction.Query("""
            INSERT INTO public.payment_create_receipts(payment_id,client_id,author_staff_id,service_id,quantity,
                unit_price,amount,paid_at,protected_comment,protected_request_fingerprint)
            VALUES (@id,@clientId,@authorId,@serviceId,@quantity,@unitPrice,@amount,@paidAt,@comment,@fingerprint)
            """).WithParameter("id", payment.Id.Value).WithParameter("clientId", payment.ClientId.Value)
            .WithParameter("authorId", command.AuthorId.Value).WithParameter("serviceId", terms.ServiceId.Value)
            .WithParameter("quantity", terms.Quantity).WithParameter("unitPrice", terms.UnitPrice.Amount)
            .WithParameter("amount", payment.Amount.Amount).WithParameter("paidAt", payment.PaidAt)
            .WithParameter("comment", protectedComment).WithParameter("fingerprint", protectedFingerprint)
            .ExecuteAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return payment;
    }

    private bool MatchesFingerprint(Guid id, string value, byte[] fingerprint)
    {
        var plaintext = protection.Unprotect(value, PaymentContext(id, "request-fingerprint"));
        if (plaintext is null) return false;
        try { return CryptographicOperations.FixedTimeEquals(Convert.FromBase64String(plaintext), fingerprint); }
        catch (FormatException) { return false; }
    }

    private string ProtectFingerprint(Guid id, byte[] fingerprint) =>
        protection.Protect(Convert.ToBase64String(fingerprint), PaymentContext(id, "request-fingerprint"))!;

    private Result<Payment, ErrorList> Restore(PaymentRow row)
    {
        if (row.Quantity is not { } quantity || row.UnitPrice is not { } unitPrice)
            return ErrorList.Single(new ModelError.InvalidState(), "payment");
        var comment = protection.Unprotect(row.ProtectedComment, PaymentContext(row.Id, "comment"));
        var money = Money.Create(row.Amount);
        if (money.IsFailure) return money.Error;
        var price = Money.Create(unitPrice);
        if (price.IsFailure) return price.Error;
        return PaymentRules.Restore(new(row.Id), new(row.ClientId), money.Value,
            new DateTimeOffset(row.PaidAt, TimeSpan.Zero), comment,
            new(new ServiceId(row.ServiceId), quantity, price.Value, null, null));
    }

    private static string PaymentContext(Guid id, string field) => $"payments/{id:N}/{field}";
    private static DateTimeOffset Normalize(DateTimeOffset value)
    {
        var utc = value.ToUniversalTime();
        return utc.AddTicks(-(utc.Ticks % 10));
    }
    private static ErrorList Conflict(string field) => ErrorList.Single(new ModelError.InvalidState(), field);

    private sealed record ClientRow(bool IsArchived);
    private sealed record ServiceRow(Guid Id, string Name, int DurationMinutes, bool IsConsultation, bool IsArchived);
    private sealed record PriceRow(DateTime EffectiveFrom, decimal Amount);
    private sealed record PaymentRow(Guid Id, Guid ClientId, Guid ServiceId, Guid AuthorId, int? Quantity,
        decimal? UnitPrice, decimal Amount, DateTime PaidAt, string? ProtectedComment, string? Fingerprint);
}
