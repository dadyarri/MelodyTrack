-- Preserve existing protected comments; new result commands do not collect them.
ALTER TABLE public.calendar_result_commands
    ALTER COLUMN protected_comment DROP NOT NULL;

ALTER TABLE public.calendar_results
    DROP CONSTRAINT calendar_results_status_check,
    ADD CONSTRAINT calendar_results_status_check
        CHECK (status IN ('completed', 'burned', 'cancelled')),
    ADD CONSTRAINT calendar_results_cancelled_amount_check
        CHECK (status <> 'cancelled' OR (amount = 0 AND debt_amount = 0));

-- Keep historical allocations, including their covers_debt classification.
-- New first-result allocations use the existing covers_debt=false default.
CREATE OR REPLACE FUNCTION public.validate_calendar_result_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE result_row public.calendar_results%ROWTYPE;
DECLARE meeting_service uuid;
DECLARE payment_row record;
DECLARE transfer_row record;
BEGIN
    SELECT * INTO result_row FROM public.calendar_results WHERE id=NEW.result_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Calendar result allocation has no matching result debt' USING ERRCODE='23514', CONSTRAINT='calendar_result_allocation_source';
    END IF;
    IF result_row.status='cancelled' THEN
        RAISE EXCEPTION 'Cancelled calendar result cannot have funding allocations' USING ERRCODE='23514', CONSTRAINT='calendar_result_cancelled_allocation';
    END IF;
    SELECT service_id INTO meeting_service FROM public.calendar_meetings WHERE id=result_row.meeting_id;
    IF NEW.source_kind='payment' THEN
        SELECT payment.client_id,payment.service_id,coalesce(payment.unit_price,(
            SELECT price.amount FROM public.service_prices price
            WHERE price.service_id=payment.service_id AND price.effective_from<=payment.paid_at
            ORDER BY price.effective_from DESC LIMIT 1
        )) AS unit_price INTO payment_row
        FROM public.payments payment WHERE payment.id=NEW.source_id AND NOT payment.is_deleted;
        IF NOT FOUND OR payment_row.client_id<>result_row.client_id OR payment_row.service_id<>meeting_service
           OR payment_row.unit_price IS DISTINCT FROM NEW.unit_price THEN
            RAISE EXCEPTION 'Calendar result payment source does not match' USING ERRCODE='23514', CONSTRAINT='calendar_result_allocation_source';
        END IF;
    ELSE
        SELECT target_client_id,target_service_id,target_unit_price_snapshot INTO transfer_row
        FROM public.balance_transfers WHERE id=NEW.source_id;
        IF NOT FOUND OR transfer_row.target_client_id<>result_row.client_id OR transfer_row.target_service_id<>meeting_service
           OR transfer_row.target_unit_price_snapshot IS DISTINCT FROM NEW.unit_price THEN
            RAISE EXCEPTION 'Calendar result transfer source does not match' USING ERRCODE='23514', CONSTRAINT='calendar_result_allocation_source';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_calendar_result_status() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE result_status text;
DECLARE participant_status text;
BEGIN
    SELECT status INTO result_status FROM public.calendar_results
    WHERE meeting_id=NEW.meeting_id AND client_id=NEW.client_id;
    SELECT status INTO participant_status FROM public.calendar_meeting_participants
    WHERE meeting_id=NEW.meeting_id AND client_id=NEW.client_id;
    IF (participant_status IN ('completed','burned','cancelled') AND result_status IS DISTINCT FROM participant_status)
       OR (result_status IS NOT NULL AND participant_status IS DISTINCT FROM result_status) THEN
        RAISE EXCEPTION 'Calendar result and participant status must match' USING ERRCODE='23514', CONSTRAINT='calendar_result_status_match';
    END IF;
    RETURN NULL;
END;
$$;
