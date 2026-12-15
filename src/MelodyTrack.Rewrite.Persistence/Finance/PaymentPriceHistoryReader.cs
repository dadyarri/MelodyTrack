using MelodyTrack.Rewrite.Application;

namespace MelodyTrack.Rewrite.Persistence.Finance;

internal static class PaymentPriceHistoryReader
{
    internal static async Task<IReadOnlyList<PaymentServicePrice>> ReadAsync(DatabaseTransaction transaction,
        bool includeUnavailable, CancellationToken cancellationToken)
    {
        var rows = await transaction.Query("""
            SELECT s.id AS "ServiceId",s.name AS "ServiceName",p.effective_from AS "EffectiveFrom",p.amount AS "Amount"
            FROM public.service_prices p JOIN public.services s ON s.id=p.service_id
            WHERE @includeUnavailable OR (NOT s.is_archived AND NOT s.is_consultation)
            ORDER BY s.id,p.effective_from
            """).WithParameter("includeUnavailable", includeUnavailable).GetAllAsync<PriceRow>(cancellationToken);
        return rows.Select(row => new PaymentServicePrice(row.ServiceId, row.ServiceName,
            new DateTimeOffset(DateTime.SpecifyKind(row.EffectiveFrom, DateTimeKind.Utc), TimeSpan.Zero), row.Amount)).ToArray();
    }

    private sealed record PriceRow(Guid ServiceId, string ServiceName, DateTime EffectiveFrom, decimal Amount);
}
