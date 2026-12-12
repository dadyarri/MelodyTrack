ALTER TABLE public.balance_transfers
    ADD COLUMN target_unit_price_snapshot numeric(12,2)
        CHECK (target_unit_price_snapshot IS NULL OR target_unit_price_snapshot > 0);

DROP TRIGGER keep_balance_transfer_immutable ON public.balance_transfers;
UPDATE public.balance_transfers transfer
SET target_unit_price_snapshot = coalesce(transfer.unit_price, (
    SELECT amount FROM public.service_prices
    WHERE service_id=transfer.target_service_id AND effective_from<=transfer.transferred_at
    ORDER BY effective_from DESC LIMIT 1
))
WHERE transfer.unit_price IS NOT NULL OR EXISTS (
    SELECT 1 FROM public.service_prices
    WHERE service_id=transfer.target_service_id AND effective_from<=transfer.transferred_at
);
CREATE TRIGGER keep_balance_transfer_immutable
    BEFORE UPDATE OR DELETE ON public.balance_transfers
    FOR EACH ROW EXECUTE FUNCTION public.keep_balance_transfer_immutable();

CREATE TABLE public.calendar_result_commands (
    command_id uuid PRIMARY KEY CHECK (command_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    meeting_id uuid NOT NULL REFERENCES public.calendar_meetings(id) ON DELETE RESTRICT,
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    protected_request_fingerprint text NOT NULL,
    protected_comment text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE public.calendar_results (
    id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'::uuid),
    meeting_id uuid NOT NULL,
    client_id uuid NOT NULL,
    status text NOT NULL CHECK (status IN ('completed', 'burned')),
    amount numeric(14,2) NOT NULL CHECK (amount >= 0),
    debt_amount numeric(14,2) NOT NULL CHECK (debt_amount >= 0 AND debt_amount <= amount),
    recorded_at timestamptz NOT NULL,
    command_id uuid NOT NULL REFERENCES public.calendar_result_commands(command_id) ON DELETE RESTRICT,
    FOREIGN KEY (meeting_id, client_id) REFERENCES public.calendar_meeting_participants(meeting_id, client_id)
        ON DELETE RESTRICT,
    UNIQUE (meeting_id, client_id)
);

CREATE INDEX ix_calendar_results_client_service_time
    ON public.calendar_results(client_id, meeting_id, recorded_at);

CREATE TABLE public.calendar_result_allocations (
    result_id uuid NOT NULL REFERENCES public.calendar_results(id) ON DELETE RESTRICT,
    ordinal smallint NOT NULL CHECK (ordinal >= 0),
    source_kind text NOT NULL CHECK (source_kind IN ('payment', 'transfer')),
    source_id uuid NOT NULL,
    amount numeric(14,2) NOT NULL CHECK (amount > 0),
    unit_price numeric(12,2) NOT NULL CHECK (unit_price > 0),
    covers_debt boolean NOT NULL DEFAULT false,
    PRIMARY KEY (result_id, ordinal),
    UNIQUE (result_id, source_kind, source_id, covers_debt)
);

CREATE INDEX ix_calendar_result_allocations_source
    ON public.calendar_result_allocations(source_kind, source_id);

CREATE TABLE public.calendar_result_audit_entries (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    result_id uuid NOT NULL REFERENCES public.calendar_results(id) ON DELETE RESTRICT,
    meeting_id uuid NOT NULL REFERENCES public.calendar_meetings(id) ON DELETE RESTRICT,
    client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
    command_id uuid NOT NULL REFERENCES public.calendar_result_commands(command_id) ON DELETE RESTRICT,
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    operation text NOT NULL CHECK (operation = 'appointment.result_set'),
    changed_fields jsonb NOT NULL CHECK (
        jsonb_typeof(changed_fields) = 'object' AND changed_fields <> '{}'::jsonb
        AND changed_fields - ARRAY['status','amount','debtAmount']::text[] = '{}'::jsonb),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (command_id, client_id)
);

CREATE FUNCTION public.prevent_calendar_result_fact_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Calendar result facts are immutable' USING ERRCODE='55000';
END;
$$;

CREATE TRIGGER calendar_result_commands_immutable
    BEFORE UPDATE OR DELETE ON public.calendar_result_commands
    FOR EACH ROW EXECUTE FUNCTION public.prevent_calendar_result_fact_mutation();
CREATE TRIGGER calendar_results_immutable
    BEFORE UPDATE OR DELETE ON public.calendar_results
    FOR EACH ROW EXECUTE FUNCTION public.prevent_calendar_result_fact_mutation();
CREATE TRIGGER calendar_result_allocations_immutable
    BEFORE UPDATE OR DELETE ON public.calendar_result_allocations
    FOR EACH ROW EXECUTE FUNCTION public.prevent_calendar_result_fact_mutation();
CREATE TRIGGER calendar_result_audit_immutable
    BEFORE UPDATE OR DELETE ON public.calendar_result_audit_entries
    FOR EACH ROW EXECUTE FUNCTION public.prevent_calendar_result_fact_mutation();

CREATE FUNCTION public.validate_calendar_result_audit_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE result_row public.calendar_results%ROWTYPE;
DECLARE author_value uuid;
BEGIN
    SELECT * INTO result_row FROM public.calendar_results WHERE id=NEW.result_id;
    SELECT author_staff_id INTO author_value FROM public.calendar_result_commands
    WHERE command_id=NEW.command_id AND meeting_id=NEW.meeting_id;
    IF NOT FOUND OR result_row.meeting_id IS DISTINCT FROM NEW.meeting_id
       OR result_row.client_id IS DISTINCT FROM NEW.client_id
       OR result_row.command_id IS DISTINCT FROM NEW.command_id
       OR author_value IS DISTINCT FROM NEW.author_staff_id
       OR NEW.operation<>'appointment.result_set'
       OR NEW.changed_fields IS DISTINCT FROM jsonb_build_object(
            'status',jsonb_build_object('after',result_row.status),
            'amount',jsonb_build_object('after',result_row.amount),
            'debtAmount',jsonb_build_object('after',result_row.debt_amount)) THEN
        RAISE EXCEPTION 'Calendar result audit entry must match an immutable result and command receipt' USING ERRCODE='23514', CONSTRAINT='calendar_result_audit_context_required';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER validate_calendar_result_audit_entry
    BEFORE INSERT ON public.calendar_result_audit_entries
    FOR EACH ROW EXECUTE FUNCTION public.validate_calendar_result_audit_entry();

CREATE FUNCTION public.validate_calendar_result_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE result_row public.calendar_results%ROWTYPE;
DECLARE meeting_service uuid;
DECLARE payment_row record;
DECLARE transfer_row record;
BEGIN
    SELECT * INTO result_row FROM public.calendar_results WHERE id=NEW.result_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Calendar result allocation has no matching result debt' USING ERRCODE='23514', CONSTRAINT='calendar_result_allocation_source';
    END IF;
    SELECT service_id INTO meeting_service FROM public.calendar_meetings WHERE id=result_row.meeting_id;
    IF NEW.source_kind='payment' THEN
        SELECT client_id,service_id,unit_price,quantity INTO payment_row
        FROM public.payments WHERE id=NEW.source_id AND NOT is_deleted;
        IF NOT FOUND OR payment_row.client_id<>result_row.client_id OR payment_row.service_id<>meeting_service
           OR payment_row.unit_price<>NEW.unit_price THEN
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

CREATE TRIGGER validate_calendar_result_allocation
    BEFORE INSERT ON public.calendar_result_allocations
    FOR EACH ROW EXECUTE FUNCTION public.validate_calendar_result_allocation();

CREATE FUNCTION public.prevent_calendar_result_status_divergence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE result_status text;
BEGIN
    SELECT status INTO result_status FROM public.calendar_results
    WHERE meeting_id=NEW.meeting_id AND client_id=NEW.client_id;
    IF result_status IS NOT NULL AND NEW.status IS DISTINCT FROM result_status THEN
        RAISE EXCEPTION 'Calendar participant status must match its immutable result' USING ERRCODE='23514', CONSTRAINT='calendar_result_status_match';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER prevent_calendar_result_status_divergence
    BEFORE UPDATE OF status ON public.calendar_meeting_participants
    FOR EACH ROW EXECUTE FUNCTION public.prevent_calendar_result_status_divergence();

CREATE FUNCTION public.validate_calendar_result_status() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE meeting_value uuid;
DECLARE client_value uuid;
DECLARE result_status text;
DECLARE participant_status text;
BEGIN
    IF TG_TABLE_NAME='calendar_results' THEN
        meeting_value := NEW.meeting_id;
        client_value := NEW.client_id;
    ELSE
        meeting_value := NEW.meeting_id;
        client_value := NEW.client_id;
    END IF;
    SELECT status INTO result_status FROM public.calendar_results
    WHERE meeting_id=meeting_value AND client_id=client_value;
    SELECT status INTO participant_status FROM public.calendar_meeting_participants
    WHERE meeting_id=meeting_value AND client_id=client_value;
    IF (participant_status IN ('completed','burned') AND result_status IS DISTINCT FROM participant_status)
       OR (result_status IS NOT NULL AND participant_status IS DISTINCT FROM result_status) THEN
        RAISE EXCEPTION 'Calendar result and participant status must match' USING ERRCODE='23514', CONSTRAINT='calendar_result_status_match';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER calendar_result_status_match_result
    AFTER INSERT ON public.calendar_results
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_calendar_result_status();
CREATE CONSTRAINT TRIGGER calendar_result_status_match_participant
    AFTER UPDATE OF status ON public.calendar_meeting_participants
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_calendar_result_status();
CREATE CONSTRAINT TRIGGER calendar_result_status_match_participant_insert
    AFTER INSERT ON public.calendar_meeting_participants
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_calendar_result_status();

CREATE FUNCTION public.validate_calendar_result_allocation_totals() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE result_value uuid;
DECLARE expected_amount numeric(14,2);
DECLARE initial_amount numeric(14,2);
DECLARE debt_coverage numeric(14,2);
BEGIN
    IF TG_TABLE_NAME='calendar_results' THEN
        result_value := NEW.id;
    ELSE
        result_value := NEW.result_id;
    END IF;
    SELECT amount-debt_amount,debt_amount INTO expected_amount,debt_coverage
    FROM public.calendar_results WHERE id=result_value;
    SELECT coalesce(sum(amount) FILTER (WHERE NOT covers_debt),0),
           coalesce(sum(amount) FILTER (WHERE covers_debt),0)
    INTO initial_amount,debt_coverage
    FROM public.calendar_result_allocations WHERE result_id=result_value;
    IF initial_amount<>expected_amount THEN
        RAISE EXCEPTION 'Calendar result allocation totals do not match result' USING ERRCODE='23514', CONSTRAINT='calendar_result_allocation_totals';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER calendar_result_allocation_totals_result
    AFTER INSERT ON public.calendar_results
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_calendar_result_allocation_totals();
CREATE CONSTRAINT TRIGGER calendar_result_allocation_totals_allocation
    AFTER INSERT ON public.calendar_result_allocations
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_calendar_result_allocation_totals();

CREATE FUNCTION public.audit_calendar_result_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE command_value uuid;
DECLARE author_value uuid;
BEGIN
    BEGIN
        command_value := nullif(current_setting('melodytrack.calendar.result_command_id', true), '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION 'Calendar result audit context must contain a valid command id' USING ERRCODE='23514', CONSTRAINT='calendar_result_audit_context_required';
    END;
    SELECT author_staff_id INTO author_value FROM public.calendar_result_commands
    WHERE command_id=NEW.command_id AND meeting_id=NEW.meeting_id;
    IF command_value IS DISTINCT FROM NEW.command_id OR author_value IS NULL THEN
        RAISE EXCEPTION 'Calendar result requires matching command receipt context' USING ERRCODE='23514', CONSTRAINT='calendar_result_audit_context_required';
    END IF;
    INSERT INTO public.calendar_result_audit_entries(result_id,meeting_id,client_id,command_id,author_staff_id,
        operation,changed_fields)
    VALUES (NEW.id,NEW.meeting_id,NEW.client_id,NEW.command_id,author_value,'appointment.result_set',jsonb_build_object(
        'status',jsonb_build_object('after',NEW.status),
        'amount',jsonb_build_object('after',NEW.amount),
        'debtAmount',jsonb_build_object('after',NEW.debt_amount)));
    RETURN NEW;
END;
$$;

CREATE TRIGGER audit_calendar_result_insert
    AFTER INSERT ON public.calendar_results
    FOR EACH ROW EXECUTE FUNCTION public.audit_calendar_result_insert();
