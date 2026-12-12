namespace MelodyTrack.Rewrite.Persistence.Finance;

/// <summary>Reads the currently available FIFO funding lots for one client and service.</summary>
internal static class FundingSourceReader
{
    public static Task<IReadOnlyList<FundingSource>> ReadAvailableAsync(DatabaseTransaction transaction,
        Guid clientId, Guid serviceId, DateTimeOffset at, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        return Read();

        async Task<IReadOnlyList<FundingSource>> Read()
        {
            var rows = await transaction.Query("""
                WITH movements AS (
                    SELECT p.amount FROM public.payments p
                    WHERE p.client_id=@clientId AND p.service_id=@serviceId AND NOT p.is_deleted AND p.paid_at<=@at
                    UNION ALL
                    SELECT -transfer.amount FROM public.balance_transfers transfer
                    WHERE transfer.client_id=@clientId AND transfer.source_service_id=@serviceId AND transfer.transferred_at<=@at
                    UNION ALL
                    SELECT transfer.amount FROM public.balance_transfers transfer
                    WHERE transfer.target_client_id=@clientId AND transfer.target_service_id=@serviceId AND transfer.transferred_at<=@at
                    UNION ALL
                    SELECT -result.amount FROM public.calendar_active_results result
                    JOIN public.calendar_meetings meeting ON meeting.id=result.meeting_id
                    WHERE result.client_id=@clientId AND meeting.service_id=@serviceId
                ), current_balance AS (
                    SELECT coalesce(sum(amount),0)::numeric AS amount FROM movements
                ), bases AS (
                    SELECT 'payment'::text AS source_kind,p.id AS source_id,p.paid_at AS available_at,
                        COALESCE(p.unit_price,(
                            SELECT price.amount FROM public.service_prices price
                            WHERE price.service_id=p.service_id AND price.effective_from<=p.paid_at
                            ORDER BY price.effective_from DESC LIMIT 1
                        )) AS unit_price,
                        greatest(0,p.amount-coalesce(used.amount,0))::numeric AS amount,
                        coalesce(spent.amount,0)::numeric AS transfer_spent
                    FROM public.payments p
                    LEFT JOIN LATERAL (
                        SELECT sum(allocation.amount)::numeric AS amount
                        FROM public.calendar_result_allocations allocation
                        JOIN public.calendar_active_results active ON active.id=allocation.result_id
                        JOIN public.calendar_meetings meeting ON meeting.id=active.meeting_id
                        WHERE allocation.source_kind='payment' AND allocation.source_id=p.id
                            AND active.client_id=@clientId AND meeting.service_id=@serviceId
                    ) used ON true
                    LEFT JOIN LATERAL (
                        SELECT sum(allocation.amount)::numeric AS amount
                        FROM public.balance_transfer_source_allocations allocation
                        JOIN public.balance_transfer_source_snapshots snapshot ON snapshot.transfer_id=allocation.transfer_id
                        JOIN public.balance_transfers transfer ON transfer.id=allocation.transfer_id
                        WHERE allocation.source_kind='payment' AND allocation.source_id=p.id
                            AND transfer.client_id=@clientId AND transfer.source_service_id=@serviceId
                            AND transfer.transferred_at<=@at
                    ) spent ON true
                    WHERE p.client_id=@clientId AND p.service_id=@serviceId AND NOT p.is_deleted
                        AND p.paid_at<=@at AND p.amount>0
                    UNION ALL
                    SELECT 'transfer'::text AS source_kind,transfer.id AS source_id,transfer.transferred_at AS available_at,
                        transfer.target_unit_price_snapshot AS unit_price,
                        greatest(0,transfer.amount-coalesce(used.amount,0))::numeric AS amount,
                        coalesce(spent.amount,0)::numeric AS transfer_spent
                    FROM public.balance_transfers transfer
                    LEFT JOIN LATERAL (
                        SELECT sum(allocation.amount)::numeric AS amount
                        FROM public.calendar_result_allocations allocation
                        JOIN public.calendar_active_results active ON active.id=allocation.result_id
                        JOIN public.calendar_meetings meeting ON meeting.id=active.meeting_id
                        WHERE allocation.source_kind='transfer' AND allocation.source_id=transfer.id
                            AND active.client_id=@clientId AND meeting.service_id=@serviceId
                    ) used ON true
                    LEFT JOIN LATERAL (
                        SELECT sum(allocation.amount)::numeric AS amount
                        FROM public.balance_transfer_source_allocations allocation
                        JOIN public.balance_transfer_source_snapshots snapshot ON snapshot.transfer_id=allocation.transfer_id
                        JOIN public.balance_transfers outgoing ON outgoing.id=allocation.transfer_id
                        WHERE allocation.source_kind='transfer' AND allocation.source_id=transfer.id
                            AND outgoing.client_id=@clientId AND outgoing.source_service_id=@serviceId
                            AND outgoing.transferred_at<=@at
                    ) spent ON true
                    WHERE transfer.target_client_id=@clientId AND transfer.target_service_id=@serviceId
                        AND transfer.transferred_at<=@at AND transfer.amount>0
                ), after_outflow AS (
                    SELECT bases.*,
                        greatest(0,amount-transfer_spent)::numeric AS remaining_amount
                    FROM bases
                ), ordered AS (
                    SELECT after_outflow.*,
                        coalesce(sum(remaining_amount) OVER (ORDER BY available_at,source_kind,source_id
                            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0)::numeric AS prior_remaining,
                        coalesce(sum(remaining_amount) OVER (),0)::numeric AS total_remaining,
                        (SELECT amount FROM current_balance) AS current_amount
                    FROM after_outflow
                )
                SELECT source_kind AS "Kind",source_id AS "Id",available_at AS "AvailableAt",unit_price AS "UnitPrice",
                    greatest(0,remaining_amount-greatest(0,total_remaining-greatest(0,current_amount)-prior_remaining))::numeric AS "AvailableAmount"
                FROM ordered
                ORDER BY available_at,source_kind,source_id
                """).WithParameter("clientId", clientId).WithParameter("serviceId", serviceId)
                .WithParameter("at", at).GetAllAsync<FundingSource>(cancellationToken);
            return rows;
        }
    }

    public static IReadOnlyList<FundingSourceAllocation> Allocate(IReadOnlyList<FundingSource> sources,
        decimal amount)
    {
        var remaining = amount;
        var allocations = new List<FundingSourceAllocation>();
        foreach (var source in sources)
        {
            if (remaining <= 0) break;
            if (source.AvailableAmount <= 0) continue;
            var allocated = decimal.Min(remaining, source.AvailableAmount);
            allocations.Add(new FundingSourceAllocation(source.Kind, source.Id, allocated, source.UnitPrice));
            remaining -= allocated;
        }

        return remaining == 0 ? allocations : [];
    }
}

internal sealed record FundingSource(string Kind, Guid Id, DateTime AvailableAt, decimal? UnitPrice,
    decimal AvailableAmount);

internal sealed record FundingSourceAllocation(string Kind, Guid Id, decimal Amount, decimal? UnitPrice);
