using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Security;

namespace MelodyTrack.Rewrite.Persistence.Finance;

/// <summary>Reads persisted client payment rows and reports whether their history has rewrite provenance.</summary>
/// <param name="database">Database used for reads and transaction-scoped current authorization.</param>
/// <param name="protection">Protector used to decrypt payment comments after authorization.</param>
public sealed class ClientPaymentsReadStore(Database database, PersonalDataProtector protection) : IClientPaymentsReadStore
{
    /// <inheritdoc />
    public Task<CSharpFunctionalExtensions.Result<PaymentOptions, ErrorList>> ReadOptionsAsync(
        ClientId clientId, StaffId readerId, DateTimeOffset? requestedPaidAt, CancellationToken cancellationToken)
        => ReadOptionsAsync((ClientId?)clientId, readerId, requestedPaidAt, cancellationToken);

    /// <inheritdoc />
    public Task<CSharpFunctionalExtensions.Result<PaymentOptions, ErrorList>> ReadCreateOptionsAsync(
        StaffId readerId, DateTimeOffset? requestedPaidAt, CancellationToken cancellationToken)
        => ReadOptionsAsync(null, readerId, requestedPaidAt, cancellationToken);

    private async Task<CSharpFunctionalExtensions.Result<PaymentOptions, ErrorList>> ReadOptionsAsync(
        ClientId? clientId, StaffId readerId, DateTimeOffset? requestedPaidAt, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using var transaction = await database.BeginTransactionAsync(cancellationToken);
        var databaseNowValue = await transaction.Query("SELECT clock_timestamp()")
            .GetSingleAsync<DateTime>(cancellationToken);
        var now = Normalize(new DateTimeOffset(DateTime.SpecifyKind(databaseNowValue, DateTimeKind.Utc), TimeSpan.Zero));
        var paidAt = Normalize(requestedPaidAt ?? now);
        var authorization = await StaffPolicyStore.AuthorizeWriteAsync(transaction, readerId,
            StaffPermission.PaymentRecord, [paidAt], cancellationToken,
            requiredDataScope: PermissionDataScope.Available);
        if (authorization.IsFailure) return authorization.Error;

        if (clientId is { } requestedClientId)
        {
            var client = await transaction.Query("SELECT is_archived AS \"IsArchived\" FROM public.clients WHERE id=@id")
                .WithParameter("id", requestedClientId.Value).GetSingleOrDefaultAsync<ClientRow>(cancellationToken);
            if (client is null) return ErrorList.Single(new ModelError.NotFound(), "clientId");
            if (client.IsArchived) return ErrorList.Single(new FinanceError.ClientArchived(), "clientId");
        }

        var services = await transaction.Query("""
            SELECT service.id AS "Id", service.name AS "Name", price.amount AS "UnitPrice"
            FROM public.services service
            CROSS JOIN LATERAL (
                SELECT amount FROM public.service_prices
                WHERE service_id=service.id AND effective_from<=@paidAt
                ORDER BY effective_from DESC LIMIT 1
            ) price
            WHERE NOT service.is_archived AND NOT service.is_consultation AND price.amount>0
            ORDER BY service.name, service.id
            """).WithParameter("paidAt", paidAt.UtcDateTime).GetAllAsync<PaymentOption>(cancellationToken);

        var priceHistory = await PaymentPriceHistoryReader.ReadAsync(transaction, false, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return new PaymentOptions(paidAt, services) { PriceHistory = priceHistory };
    }

    /// <inheritdoc />
    public async Task<CSharpFunctionalExtensions.Result<ClientPaymentsPage, ErrorList>> ReadAsync(ClientId clientId,
        StaffId readerId, ClientPaymentsQuery query, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using var transaction = await database.BeginTransactionAsync(cancellationToken);
        var nowValue = await transaction.Query("SELECT clock_timestamp()")
            .GetSingleAsync<DateTime>(cancellationToken);
        var now = new DateTimeOffset(DateTime.SpecifyKind(nowValue, DateTimeKind.Utc), TimeSpan.Zero);
        var authorization = await StaffPolicyStore.AuthorizeWriteAsync(transaction, readerId,
            StaffPermission.FinanceRead, [now], cancellationToken, requiredDataScope: PermissionDataScope.Available,
            requiredTimeScope: PermissionTimeScope.Any);
        if (authorization.IsFailure) return authorization.Error;

        var clientExists = await transaction.Query("SELECT EXISTS(SELECT 1 FROM public.clients WHERE id=@id)")
            .WithParameter("id", clientId.Value).GetSingleAsync<bool>(cancellationToken);
        if (!clientExists) return ErrorList.Single(new ModelError.NotFound(), "clientId");

        var historyIsComplete = await transaction.Query("""
            SELECT EXISTS (
                SELECT 1 FROM public.client_card_commands
                WHERE client_id=@clientId AND operation='create'
            ) AND NOT EXISTS (
                SELECT 1 FROM public.import_id_map WHERE source_table='Clients' AND target_id=@clientId
            )
            """).WithParameter("clientId", clientId.Value).GetSingleAsync<bool>(cancellationToken);
        var totalCount = await transaction.Query("SELECT count(*)::integer FROM public.payments WHERE client_id=@clientId AND NOT is_deleted")
            .WithParameter("clientId", clientId.Value).GetSingleAsync<int>(cancellationToken);
        var offset = ((long)query.Page - 1) * query.PageSize;
        var rows = await transaction.Query("""
            SELECT payment.id AS "Id", payment.client_id AS "ClientId", payment.service_id AS "ServiceId",
                service.name AS "ServiceName", payment.quantity AS "Quantity",
                payment.unit_price AS "UnitPrice", payment.amount AS "Amount", payment.paid_at AS "PaidAt",
                payment.protected_comment AS "ProtectedComment"
            FROM public.payments payment JOIN public.services service ON service.id=payment.service_id
            WHERE payment.client_id=@clientId AND NOT payment.is_deleted
            ORDER BY "PaidAt" DESC, "Id" DESC
            LIMIT @pageSize OFFSET @offset
            """).WithParameter("clientId", clientId.Value).WithParameter("pageSize", query.PageSize)
            .WithParameter("offset", offset).GetAllAsync<PaymentRow>(cancellationToken);

        var items = new List<ClientPaymentEntry>(rows.Count);
        foreach (var row in rows)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var comment = protection.Unprotect(row.ProtectedComment, $"payments/{row.Id:N}/comment");
            items.Add(new(row.Id, row.ClientId, row.ServiceId, row.ServiceName, row.Quantity, row.UnitPrice, row.Amount,
                new DateTimeOffset(DateTime.SpecifyKind(row.PaidAt, DateTimeKind.Utc), TimeSpan.Zero), comment));
        }

        await transaction.CommitAsync(cancellationToken);
        var totalPages = totalCount == 0 ? 0 : (int)Math.Ceiling((double)totalCount / query.PageSize);
        return new ClientPaymentsPage(items, query.Page, query.PageSize, totalCount, totalPages, historyIsComplete);
    }

    private sealed record PaymentRow(Guid Id, Guid ClientId, Guid ServiceId, string ServiceName, int? Quantity, decimal? UnitPrice,
        decimal Amount, DateTime PaidAt, string? ProtectedComment);
    private sealed record ClientRow(bool IsArchived);

    private static DateTimeOffset Normalize(DateTimeOffset value)
    {
        var utc = value.ToUniversalTime();
        return utc.AddTicks(-(utc.Ticks % 10));
    }
}
