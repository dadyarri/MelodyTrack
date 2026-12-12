CREATE TABLE public.balance_transfer_source_snapshots (
    transfer_id uuid PRIMARY KEY REFERENCES public.balance_transfers(id) ON DELETE RESTRICT,
    unattributed_amount numeric(14,2) NOT NULL CHECK (unattributed_amount >= 0),
    backfilled boolean NOT NULL DEFAULT false,
    CHECK (backfilled OR unattributed_amount=0)
);

CREATE TABLE public.balance_transfer_source_allocations (
    transfer_id uuid NOT NULL REFERENCES public.balance_transfer_source_snapshots(transfer_id) ON DELETE RESTRICT,
    ordinal smallint NOT NULL CHECK (ordinal >= 0),
    source_kind text NOT NULL CHECK (source_kind IN ('payment','transfer')),
    source_id uuid NOT NULL,
    amount numeric(14,2) NOT NULL CHECK (amount > 0),
    unit_price numeric(12,2) CHECK (unit_price IS NULL OR unit_price > 0),
    PRIMARY KEY (transfer_id,ordinal)
);

CREATE INDEX ix_balance_transfer_source_allocations_source
    ON public.balance_transfer_source_allocations(source_kind,source_id);

-- Existing transfers have no source history. Allocate the current FIFO lots in a
-- deterministic order, preserving the balance available before this upgrade.
INSERT INTO public.balance_transfer_source_snapshots(transfer_id,unattributed_amount,backfilled)
SELECT id,amount,true FROM public.balance_transfers WHERE amount>0;

WITH movements AS (
    SELECT p.client_id,p.service_id,p.amount
    FROM public.payments p WHERE NOT p.is_deleted
    UNION ALL
    SELECT transfer.client_id,transfer.source_service_id,-transfer.amount FROM public.balance_transfers transfer
    UNION ALL
    SELECT transfer.target_client_id,transfer.target_service_id,transfer.amount FROM public.balance_transfers transfer
    UNION ALL
    SELECT result.client_id,meeting.service_id,-result.amount
    FROM public.calendar_active_results result
    JOIN public.calendar_meetings meeting ON meeting.id=result.meeting_id
), balances AS (
    SELECT client_id,service_id,sum(amount)::numeric AS current_balance
    FROM movements GROUP BY client_id,service_id
), outgoing AS (
    SELECT transfer.id,transfer.client_id,transfer.source_service_id AS service_id,
        transfer.transferred_at,transfer.amount,
        coalesce(sum(transfer.amount) OVER (
            PARTITION BY transfer.client_id,transfer.source_service_id
            ORDER BY transfer.transferred_at,transfer.id
            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0)::numeric AS prior_outflow,
        sum(transfer.amount) OVER (PARTITION BY transfer.client_id,transfer.source_service_id)::numeric AS total_outflow
    FROM public.balance_transfers transfer
), source_lots AS (
    SELECT 'payment'::text AS source_kind,p.id AS source_id,p.client_id,p.service_id,
        p.paid_at AS available_at,
        coalesce(p.unit_price,(
            SELECT price.amount FROM public.service_prices price
            WHERE price.service_id=p.service_id AND price.effective_from<=p.paid_at
            ORDER BY price.effective_from DESC LIMIT 1
        )) AS unit_price,
        greatest(0,p.amount-coalesce(used.amount,0))::numeric AS amount
    FROM public.payments p
    LEFT JOIN LATERAL (
        SELECT sum(allocation.amount)::numeric AS amount
        FROM public.calendar_result_allocations allocation
        JOIN public.calendar_active_results active ON active.id=allocation.result_id
        JOIN public.calendar_meetings meeting ON meeting.id=active.meeting_id
        WHERE allocation.source_kind='payment' AND allocation.source_id=p.id
            AND active.client_id=p.client_id AND meeting.service_id=p.service_id
    ) used ON true
    WHERE NOT p.is_deleted AND p.amount>0
    UNION ALL
    SELECT 'transfer'::text AS source_kind,transfer.id AS source_id,transfer.target_client_id AS client_id,
        transfer.target_service_id AS service_id,transfer.transferred_at AS available_at,
        transfer.target_unit_price_snapshot AS unit_price,
        greatest(0,transfer.amount-coalesce(used.amount,0))::numeric AS amount
    FROM public.balance_transfers transfer
    LEFT JOIN LATERAL (
        SELECT sum(allocation.amount)::numeric AS amount
        FROM public.calendar_result_allocations allocation
        JOIN public.calendar_active_results active ON active.id=allocation.result_id
        JOIN public.calendar_meetings meeting ON meeting.id=active.meeting_id
        WHERE allocation.source_kind='transfer' AND allocation.source_id=transfer.id
            AND active.client_id=transfer.target_client_id AND meeting.service_id=transfer.target_service_id
    ) used ON true
    WHERE transfer.amount>0
), clipped_sources AS (
    SELECT lot.*,
        coalesce(sum(amount) OVER (
            PARTITION BY client_id,service_id ORDER BY available_at,source_kind,source_id
            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0)::numeric AS prior_source,
        greatest(0,coalesce(balance.current_balance,0)+coalesce(outgoing.total_outflow,0))::numeric AS budget
    FROM source_lots lot
    LEFT JOIN balances balance USING (client_id,service_id)
    LEFT JOIN (
        SELECT client_id,service_id,total_outflow
        FROM outgoing
        GROUP BY client_id,service_id,total_outflow
    ) outgoing USING (client_id,service_id)
), available_sources AS (
    SELECT *,least(amount,greatest(0,budget-prior_source))::numeric AS available_amount
    FROM clipped_sources
), source_intervals AS (
    SELECT *,
        coalesce(sum(available_amount) OVER (
            PARTITION BY client_id,service_id ORDER BY available_at,source_kind,source_id
            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0)::numeric AS source_start
    FROM available_sources
), transfer_intervals AS (
    SELECT outgoing.*,
        prior_outflow AS transfer_start,
        prior_outflow+amount AS transfer_end
    FROM outgoing
), allocations AS (
    SELECT transfer.id AS transfer_id,source.available_at,source.source_kind,source.source_id,source.unit_price,
        greatest(0,least(transfer.transfer_end,source.source_start+source.available_amount)
            -greatest(transfer.transfer_start,source.source_start))::numeric AS amount
    FROM transfer_intervals transfer
    JOIN source_intervals source USING (client_id,service_id)
)
INSERT INTO public.balance_transfer_source_allocations(transfer_id,ordinal,source_kind,source_id,amount,unit_price)
SELECT transfer_id,
    (row_number() OVER (PARTITION BY transfer_id ORDER BY available_at,source_kind,source_id)-1)::smallint,
    source_kind,source_id,amount,unit_price
FROM allocations
WHERE amount>0;

UPDATE public.balance_transfer_source_snapshots snapshot
SET unattributed_amount=transfer.amount-coalesce(allocated.amount,0)
FROM public.balance_transfers transfer
LEFT JOIN (
    SELECT transfer_id,sum(amount)::numeric AS amount
    FROM public.balance_transfer_source_allocations GROUP BY transfer_id
) allocated ON allocated.transfer_id=transfer.id
WHERE snapshot.transfer_id=transfer.id;

CREATE FUNCTION public.prevent_balance_transfer_source_snapshot_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Balance transfer source snapshots are immutable' USING ERRCODE='55000';
END;
$$;

CREATE TRIGGER balance_transfer_source_snapshots_immutable
    BEFORE UPDATE OR DELETE ON public.balance_transfer_source_snapshots
    FOR EACH ROW EXECUTE FUNCTION public.prevent_balance_transfer_source_snapshot_mutation();
CREATE TRIGGER balance_transfer_source_allocations_immutable
    BEFORE UPDATE OR DELETE ON public.balance_transfer_source_allocations
    FOR EACH ROW EXECUTE FUNCTION public.prevent_balance_transfer_source_snapshot_mutation();

CREATE FUNCTION public.validate_balance_transfer_source_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE transfer_value uuid;
DECLARE expected_amount numeric(14,2);
DECLARE actual_amount numeric(14,2);
BEGIN
    transfer_value := NEW.transfer_id;
    SELECT amount INTO expected_amount FROM public.balance_transfers WHERE id=transfer_value;
    SELECT snapshot.unattributed_amount+coalesce(sum(allocation.amount),0)
        INTO actual_amount
    FROM public.balance_transfer_source_snapshots snapshot
    LEFT JOIN public.balance_transfer_source_allocations allocation ON allocation.transfer_id=snapshot.transfer_id
    WHERE snapshot.transfer_id=transfer_value
    GROUP BY snapshot.unattributed_amount;
    IF expected_amount IS NULL OR actual_amount IS DISTINCT FROM expected_amount THEN
        RAISE EXCEPTION 'Balance transfer source snapshot must match its transfer amount'
            USING ERRCODE='23514', CONSTRAINT='balance_transfer_source_snapshot_amount_check';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER balance_transfer_source_snapshot_total
    AFTER INSERT OR UPDATE ON public.balance_transfer_source_snapshots
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    EXECUTE FUNCTION public.validate_balance_transfer_source_snapshot();
CREATE CONSTRAINT TRIGGER balance_transfer_source_allocation_total
    AFTER INSERT OR UPDATE OR DELETE ON public.balance_transfer_source_allocations
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    EXECUTE FUNCTION public.validate_balance_transfer_source_snapshot();

CREATE FUNCTION public.validate_balance_transfer_source_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE outgoing_row public.balance_transfers%ROWTYPE;
DECLARE source_client uuid;
DECLARE source_service uuid;
DECLARE source_time timestamptz;
DECLARE source_price numeric(12,2);
DECLARE is_backfilled boolean;
BEGIN
    SELECT * INTO outgoing_row FROM public.balance_transfers WHERE id=NEW.transfer_id;
    IF outgoing_row.id IS NULL THEN
        RAISE EXCEPTION 'Balance transfer source allocation requires a transfer'
            USING ERRCODE='23514', CONSTRAINT='balance_transfer_source_allocation_source_check';
    END IF;
    IF NEW.source_kind='payment' THEN
        SELECT payment.client_id,payment.service_id,payment.paid_at,coalesce(payment.unit_price,(
            SELECT price.amount FROM public.service_prices price
            WHERE price.service_id=payment.service_id AND price.effective_from<=payment.paid_at
            ORDER BY price.effective_from DESC LIMIT 1
        )) INTO source_client,source_service,source_time,source_price
        FROM public.payments payment WHERE payment.id=NEW.source_id;
    ELSE
        SELECT target_client_id,target_service_id,transferred_at,target_unit_price_snapshot
        INTO source_client,source_service,source_time,source_price
        FROM public.balance_transfers WHERE id=NEW.source_id;
    END IF;
    SELECT backfilled INTO is_backfilled FROM public.balance_transfer_source_snapshots
    WHERE transfer_id=NEW.transfer_id;
    IF source_client IS DISTINCT FROM outgoing_row.client_id
       OR source_service IS DISTINCT FROM outgoing_row.source_service_id
       OR source_time IS NULL OR (NOT coalesce(is_backfilled,false) AND source_time>outgoing_row.transferred_at)
       OR NEW.unit_price IS DISTINCT FROM source_price
       OR (NEW.source_kind='transfer' AND NEW.source_id=NEW.transfer_id) THEN
        RAISE EXCEPTION 'Balance transfer source allocation must reference an earlier matching source'
            USING ERRCODE='23514', CONSTRAINT='balance_transfer_source_allocation_source_check';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER balance_transfer_source_allocation_source
    AFTER INSERT OR UPDATE ON public.balance_transfer_source_allocations
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    EXECUTE FUNCTION public.validate_balance_transfer_source_allocation();

CREATE FUNCTION public.require_balance_transfer_source_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM public.balance_transfer_source_snapshots snapshot
        WHERE snapshot.transfer_id=NEW.id
    ) THEN
        RAISE EXCEPTION 'Balance transfer requires a source snapshot'
            USING ERRCODE='23514', CONSTRAINT='balance_transfer_source_snapshot_required';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER balance_transfer_source_snapshot_required
    AFTER INSERT ON public.balance_transfers
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    EXECUTE FUNCTION public.require_balance_transfer_source_snapshot();
