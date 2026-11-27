using System.Data;
using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence.Access;
using MelodyTrack.Rewrite.Persistence.Security;

namespace MelodyTrack.Rewrite.Persistence.Finance;

/// <summary>Reads shared payment history and financially complete client balances.</summary>
public sealed class FinanceReadStore(Database database, PersonalDataProtector protection) : IFinanceReadStore
{
    /// <inheritdoc />
    public async Task<Result<PaymentHistoryPage, ErrorList>> ReadPaymentsAsync(PaymentHistoryQuery query, StaffId readerId,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using var transaction = await database.BeginTransactionAsync(cancellationToken);
        await transaction.Query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ").ExecuteAsync(cancellationToken);
        var now = await DatabaseNow(transaction, cancellationToken);
        var auth = await Authorize(transaction, readerId, now, cancellationToken);
        if (auth.IsFailure) return auth.Error;
        var from = query.From is { } f ? SchoolTime.At(f, TimeOnly.MinValue).Value : (DateTimeOffset?)null;
        var until = query.To is { } t && t != DateOnly.MaxValue
            ? SchoolTime.At(t.AddDays(1), TimeOnly.MinValue).Value : (DateTimeOffset?)null;
        var where = "WHERE (@clientId IS NULL OR p.client_id=@clientId) AND (@serviceId IS NULL OR p.service_id=@serviceId) " +
                    "AND (@from IS NULL OR p.paid_at>=@from) AND (@until IS NULL OR p.paid_at<@until) " +
                    "AND (@q IS NULL OR concat_ws(' ', c.last_name, c.first_name, c.middle_name) ILIKE @pattern)";
        var parameters = new Dictionary<string, object?>
        {
            ["clientId"] = query.ClientId, ["serviceId"] = query.ServiceId, ["from"] = from, ["until"] = until,
            ["q"] = string.IsNullOrWhiteSpace(query.Query) ? null : query.Query.Trim(),
            ["pattern"] = string.IsNullOrWhiteSpace(query.Query) ? null : $"%{query.Query.Trim()}%"
        };
        var countQuery = Bind(transaction.Query($"SELECT count(*)::integer FROM public.payments p JOIN public.clients c ON c.id=p.client_id JOIN public.services s ON s.id=p.service_id {where}"), parameters);
        var total = await countQuery.GetSingleAsync<int>(cancellationToken);
        var order = query.Sort.Count == 0 ? "p.id DESC" : string.Join(", ", query.Sort.Select(s => SortColumn(s.Field) + (s.Direction == PaymentSortDirection.Ascending ? " ASC" : " DESC")));
        var offset = ((long)query.Page - 1) * query.PageSize;
        parameters["pageSize"] = query.PageSize; parameters["offset"] = offset;
        var rows = await Bind(transaction.Query($"""
            SELECT p.id AS "Id", p.client_id AS "ClientId",
                concat_ws(' ', c.last_name, c.first_name, c.middle_name) AS "ClientName", p.service_id AS "ServiceId",
                s.name AS "ServiceName", p.quantity AS "Quantity", p.unit_price AS "UnitPrice", p.amount AS "Amount",
                p.paid_at AS "PaidAt", p.protected_comment AS "ProtectedComment"
            FROM public.payments p JOIN public.clients c ON c.id=p.client_id JOIN public.services s ON s.id=p.service_id
            {where} ORDER BY {order}, p.id DESC LIMIT @pageSize OFFSET @offset
            """), parameters).GetAllAsync<PaymentRow>(cancellationToken);
        var items = new List<PaymentHistoryEntry>(rows.Count);
        foreach (var row in rows)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var comment = protection.Unprotect(row.ProtectedComment, $"payments/{row.Id:N}/comment");
            items.Add(new(row.Id, row.ClientId, row.ClientName, row.ServiceId, row.ServiceName, row.Quantity, row.UnitPrice,
                row.Amount, new DateTimeOffset(DateTime.SpecifyKind(row.PaidAt, DateTimeKind.Utc), TimeSpan.Zero), comment));
        }
        await transaction.CommitAsync(cancellationToken);
        return new PaymentHistoryPage(items, query.Page, query.PageSize, total,
            total == 0 ? 0 : (int)Math.Ceiling((double)total / query.PageSize));
    }

    /// <inheritdoc />
    public async Task<Result<PaymentHistoryOptions, ErrorList>> ReadOptionsAsync(StaffId readerId, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using var transaction = await database.BeginTransactionAsync(cancellationToken);
        await transaction.Query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ").ExecuteAsync(cancellationToken);
        var now = await DatabaseNow(transaction, cancellationToken);
        var auth = await Authorize(transaction, readerId, now, cancellationToken);
        if (auth.IsFailure) return auth.Error;
        var services = await transaction.Query("""
            SELECT DISTINCT s.id AS "Id", s.name AS "Name" FROM public.services s
            JOIN public.payments p ON p.service_id=s.id ORDER BY s.name, s.id
            """).GetAllAsync<PaymentHistoryServiceOption>(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return new PaymentHistoryOptions(services);
    }

    /// <inheritdoc />
    public async Task<Result<ClientBalancesResponse, ErrorList>> ReadBalancesAsync(IReadOnlyList<Guid> clientIds, StaffId readerId,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await using var transaction = await database.BeginTransactionAsync(cancellationToken);
        await transaction.Query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ").ExecuteAsync(cancellationToken);
        var now = await DatabaseNow(transaction, cancellationToken);
        var auth = await Authorize(transaction, readerId, now, cancellationToken);
        if (auth.IsFailure) return auth.Error;
        var completeness = await transaction.Query("""
            SELECT c.id AS "ClientId",
                (EXISTS(SELECT 1 FROM public.client_card_commands cc WHERE cc.client_id=c.id AND cc.operation='create')
                 AND NOT EXISTS(SELECT 1 FROM public.import_id_map im WHERE im.source_table='Clients' AND im.target_id=c.id)
                 AND NOT EXISTS(SELECT 1 FROM public.payments p WHERE p.client_id=c.id AND (p.quantity IS NULL OR p.unit_price IS NULL))) AS "Complete"
            FROM public.clients c WHERE c.id=ANY(@ids)
            """).WithParameter("ids", clientIds.ToArray()).GetAllAsync<CompletenessRow>(cancellationToken);
        var completeIds = completeness.Where(x => x.Complete).Select(x => x.ClientId).ToArray();
        var grouped = completeIds.Length == 0 ? [] : await transaction.Query("""
            SELECT p.client_id AS "ClientId", p.service_id AS "ServiceId", s.name AS "ServiceName", sum(p.amount)::numeric AS "Amount"
            FROM public.payments p JOIN public.services s ON s.id=p.service_id
            WHERE p.client_id=ANY(@ids) GROUP BY p.client_id,p.service_id,s.name ORDER BY p.client_id,s.name,p.service_id
            """).WithParameter("ids", completeIds).GetAllAsync<ServiceBalanceRow>(cancellationToken);
        var byClient = grouped.GroupBy(x => x.ClientId).ToDictionary(g => g.Key, g => g.ToArray());
        var items = completeness.Select(c => c.Complete
            ? new ClientFinancialBalance(c.ClientId, byClient.GetValueOrDefault(c.ClientId)?.Sum(x => x.Amount) ?? 0m, true,
                byClient.GetValueOrDefault(c.ClientId)?.Select(x => new ServiceFinancialBalance(x.ServiceId, x.ServiceName, x.Amount)).ToArray() ?? [])
            : new ClientFinancialBalance(c.ClientId, null, false, [] )).ToArray();
        await transaction.CommitAsync(cancellationToken);
        return new ClientBalancesResponse(items);
    }

    private static string SortColumn(PaymentSortField field) => field switch
    {
        PaymentSortField.PaidAt => "p.paid_at", PaymentSortField.Amount => "p.amount",
        PaymentSortField.ClientName => "concat_ws(' ', c.last_name, c.first_name, c.middle_name)",
        PaymentSortField.ServiceName => "s.name", _ => throw new ArgumentOutOfRangeException(nameof(field))
    };
    private static async Task<DateTimeOffset> DatabaseNow(DatabaseTransaction transaction, CancellationToken token)
    {
        var value = await transaction.Query("SELECT clock_timestamp()").GetSingleAsync<DateTime>(token);
        return new DateTimeOffset(DateTime.SpecifyKind(value, DateTimeKind.Utc), TimeSpan.Zero);
    }
    private static Task<UnitResult<ErrorList>> Authorize(DatabaseTransaction transaction, StaffId readerId, DateTimeOffset now, CancellationToken token) =>
        StaffPolicyStore.AuthorizeWriteAsync(transaction, readerId, StaffPermission.FinanceRead, [now], token,
            requiredDataScope: PermissionDataScope.Available, requiredTimeScope: PermissionTimeScope.Any);
    private static DatabaseQuery Bind(DatabaseQuery query, IReadOnlyDictionary<string, object?> parameters)
    {
        foreach (var pair in parameters)
        {
            var type = pair.Key switch
            {
                "clientId" or "serviceId" => DbType.Guid,
                "from" or "until" => DbType.DateTimeOffset,
                "q" or "pattern" => DbType.String,
                _ => (DbType?)null
            };
            query = query.WithParameter(pair.Key, pair.Value, type);
        }
        return query;
    }
    private sealed record PaymentRow(Guid Id, Guid ClientId, string ClientName, Guid ServiceId, string ServiceName,
        int? Quantity, decimal? UnitPrice, decimal Amount, DateTime PaidAt, string? ProtectedComment);
    private sealed record CompletenessRow(Guid ClientId, bool Complete);
    private sealed record ServiceBalanceRow(Guid ClientId, Guid ServiceId, string ServiceName, decimal Amount);
}
