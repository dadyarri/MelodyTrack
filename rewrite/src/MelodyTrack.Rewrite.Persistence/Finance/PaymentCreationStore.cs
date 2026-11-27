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
            SELECT id AS "Id", client_id AS "ClientId", service_id AS "ServiceId", author_staff_id AS "AuthorId",
                quantity AS "Quantity", unit_price AS "UnitPrice", amount AS "Amount", paid_at AS "PaidAt",
                protected_comment AS "ProtectedComment", protected_request_fingerprint AS "Fingerprint"
            FROM public.payments WHERE id=@id
            """).WithParameter("id", command.Id).GetSingleOrDefaultAsync<PaymentRow>(cancellationToken);
        if (receipt is not null)
        {
            if (receipt.Quantity is null || receipt.UnitPrice is null || receipt.Fingerprint is null)
                return Conflict("commandId");
            if (receipt.AuthorId != command.AuthorId.Value || receipt.ClientId != command.ClientId.Value
                || !MatchesFingerprint(command.Id, receipt.Fingerprint, command.Fingerprint))
                return Conflict("commandId");
            return Restore(receipt);
        }

        var paidAtCandidate = command.Values.PaidAt;
        var newAuthorization = await StaffPolicyStore.AuthorizeWriteAsync(transaction, command.AuthorId,
            StaffPermission.PaymentRecord, [paidAtCandidate ?? requestNow], cancellationToken,
            requiredDataScope: PermissionDataScope.Available);
        if (newAuthorization.IsFailure) return newAuthorization.Error;

        var client = await transaction.Query("""
            SELECT is_archived AS "IsArchived" FROM public.clients WHERE id=@id FOR UPDATE
            """).WithParameter("id", command.ClientId.Value).GetSingleOrDefaultAsync<ClientRow>(cancellationToken);
        if (client is null) return ErrorList.Single(new ModelError.NotFound(), "clientId");

        var provenance = await transaction.Query("""
            SELECT EXISTS (
                SELECT 1 FROM public.client_card_commands
                WHERE client_id=@clientId AND operation='create'
            ) AND NOT EXISTS (
                SELECT 1 FROM public.import_id_map WHERE source_table='Clients' AND target_id=@clientId
            )
            """).WithParameter("clientId", command.ClientId.Value).GetSingleAsync<bool>(cancellationToken);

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
        var payments = new List<Payment>();
        if (provenance)
        {
            var paymentRows = await transaction.Query("""
                SELECT id AS "Id", client_id AS "ClientId", service_id AS "ServiceId", author_staff_id AS "AuthorId",
                    quantity AS "Quantity", unit_price AS "UnitPrice", amount AS "Amount", paid_at AS "PaidAt",
                    protected_comment AS "ProtectedComment",
                    protected_request_fingerprint AS "Fingerprint"
                FROM public.payments WHERE client_id=@clientId
                """).WithParameter("clientId", command.ClientId.Value).GetAllAsync<PaymentRow>(cancellationToken);
            payments.EnsureCapacity(paymentRows.Count);
            foreach (var row in paymentRows)
            {
                var restored = Restore(row);
                if (restored.IsFailure) return restored.Error;
                payments.Add(restored.Value);
            }
        }

        // The first payment slice has no persisted appointment settlements yet. This empty array is valid only
        // while settlement writes remain unavailable; the next such write must persist and load that history here.
        var snapshot = new PaymentCreationSnapshot(service.Value, client.IsArchived, provenance, payments, [], now, paidAt);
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
    private sealed record ServiceRow(Guid Id, string Name, short DurationMinutes, bool IsConsultation, bool IsArchived);
    private sealed record PriceRow(DateTime EffectiveFrom, decimal Amount);
    private sealed record PaymentRow(Guid Id, Guid ClientId, Guid ServiceId, Guid AuthorId, int? Quantity,
        decimal? UnitPrice, decimal Amount, DateTime PaidAt, string? ProtectedComment, string? Fingerprint);
}
