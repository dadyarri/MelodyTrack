-- Keep original result and allocation facts. Corrections append a reversal and, when
-- the new state is billable/recorded, a new result fact.
CREATE TABLE public.calendar_result_reversals (
    result_id uuid PRIMARY KEY REFERENCES public.calendar_results(id) ON DELETE RESTRICT,
    meeting_id uuid NOT NULL,
    client_id uuid NOT NULL,
    command_id uuid NOT NULL REFERENCES public.calendar_result_commands(command_id) ON DELETE RESTRICT,
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    target_status text NOT NULL CHECK (target_status IN ('scheduled','completed','burned','cancelled')),
    replacement_result_id uuid REFERENCES public.calendar_results(id) ON DELETE RESTRICT
        DEFERRABLE INITIALLY DEFERRED,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK ((target_status='scheduled' AND replacement_result_id IS NULL)
        OR (target_status<>'scheduled' AND replacement_result_id IS NOT NULL)),
    FOREIGN KEY (meeting_id, client_id) REFERENCES public.calendar_meeting_participants(meeting_id, client_id)
        ON DELETE RESTRICT
);

CREATE UNIQUE INDEX ux_calendar_result_reversals_command_client
    ON public.calendar_result_reversals(command_id, client_id);

ALTER TABLE public.calendar_results
    DROP CONSTRAINT calendar_results_meeting_id_client_id_key;

CREATE VIEW public.calendar_active_results AS
SELECT result.*
FROM public.calendar_results result
WHERE NOT EXISTS (
    SELECT 1 FROM public.calendar_result_reversals reversal WHERE reversal.result_id=result.id
);

ALTER TABLE public.calendar_result_audit_entries
    DROP CONSTRAINT calendar_result_audit_entries_operation_check,
    DROP CONSTRAINT calendar_result_audit_entries_command_id_client_id_key,
    ADD CONSTRAINT calendar_result_audit_entries_operation_check
        CHECK (operation IN ('appointment.result_set','appointment.result_retracted'));

CREATE UNIQUE INDEX ux_calendar_result_audit_result_set_command_client
    ON public.calendar_result_audit_entries(command_id,client_id)
    WHERE operation='appointment.result_set';
CREATE UNIQUE INDEX ux_calendar_result_audit_result_retracted_command_client
    ON public.calendar_result_audit_entries(command_id,client_id)
    WHERE operation='appointment.result_retracted';

CREATE OR REPLACE FUNCTION public.validate_calendar_result_audit_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE result_row public.calendar_results%ROWTYPE;
DECLARE replacement_row public.calendar_results%ROWTYPE;
DECLARE reversal_row public.calendar_result_reversals%ROWTYPE;
DECLARE author_value uuid;
BEGIN
    SELECT * INTO result_row FROM public.calendar_results WHERE id=NEW.result_id;
    SELECT author_staff_id INTO author_value FROM public.calendar_result_commands
    WHERE command_id=NEW.command_id AND meeting_id=NEW.meeting_id;
    IF NOT FOUND OR author_value IS DISTINCT FROM NEW.author_staff_id
       OR result_row.meeting_id IS DISTINCT FROM NEW.meeting_id
       OR result_row.client_id IS DISTINCT FROM NEW.client_id THEN
        RAISE EXCEPTION 'Calendar result audit entry must match its command receipt and result' USING ERRCODE='23514', CONSTRAINT='calendar_result_audit_context_required';
    END IF;
    IF NEW.operation='appointment.result_set' THEN
        IF result_row.command_id IS DISTINCT FROM NEW.command_id
           OR NEW.changed_fields IS DISTINCT FROM jsonb_build_object(
                'status',jsonb_build_object('after',result_row.status),
                'amount',jsonb_build_object('after',result_row.amount),
                'debtAmount',jsonb_build_object('after',result_row.debt_amount)) THEN
            RAISE EXCEPTION 'Calendar result set audit entry must match its immutable result' USING ERRCODE='23514', CONSTRAINT='calendar_result_audit_context_required';
        END IF;
    ELSIF NEW.operation='appointment.result_retracted' THEN
        SELECT * INTO reversal_row FROM public.calendar_result_reversals
        WHERE result_id=NEW.result_id AND command_id=NEW.command_id
            AND meeting_id=NEW.meeting_id AND client_id=NEW.client_id
            AND author_staff_id=NEW.author_staff_id;
        IF reversal_row.result_id IS NULL THEN
            RAISE EXCEPTION 'Calendar result retraction audit entry must match its reversal fact' USING ERRCODE='23514', CONSTRAINT='calendar_result_audit_context_required';
        END IF;
        SELECT * INTO replacement_row FROM public.calendar_results WHERE id=reversal_row.replacement_result_id;
        IF NEW.changed_fields IS DISTINCT FROM jsonb_build_object(
            'status',jsonb_build_object('before',result_row.status,'after',reversal_row.target_status),
            'amount',jsonb_build_object('before',result_row.amount,'after',coalesce(replacement_row.amount,0)),
            'debtAmount',jsonb_build_object('before',result_row.debt_amount,'after',coalesce(replacement_row.debt_amount,0))) THEN
            RAISE EXCEPTION 'Calendar result retraction audit entry must record the reversal effects' USING ERRCODE='23514', CONSTRAINT='calendar_result_audit_context_required';
        END IF;
    ELSE
        RAISE EXCEPTION 'Unsupported calendar result audit operation' USING ERRCODE='23514', CONSTRAINT='calendar_result_audit_context_required';
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION public.prevent_calendar_result_reversal_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Calendar result reversals are immutable' USING ERRCODE='55000';
END;
$$;

CREATE TRIGGER calendar_result_reversals_immutable
    BEFORE UPDATE OR DELETE ON public.calendar_result_reversals
    FOR EACH ROW EXECUTE FUNCTION public.prevent_calendar_result_reversal_mutation();

CREATE FUNCTION public.validate_calendar_result_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE result_row public.calendar_results%ROWTYPE;
DECLARE command_value uuid;
DECLARE author_value uuid;
BEGIN
    SELECT * INTO result_row FROM public.calendar_results WHERE id=NEW.result_id;
    BEGIN
        command_value := nullif(current_setting('melodytrack.calendar.result_command_id', true), '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION 'Calendar result reversal requires a valid command context' USING ERRCODE='23514', CONSTRAINT='calendar_result_reversal_context_required';
    END;
    SELECT author_staff_id INTO author_value FROM public.calendar_result_commands
    WHERE command_id=NEW.command_id AND meeting_id=NEW.meeting_id;
    IF NOT FOUND OR command_value IS DISTINCT FROM NEW.command_id OR result_row.id IS NULL
       OR result_row.meeting_id IS DISTINCT FROM NEW.meeting_id
       OR result_row.client_id IS DISTINCT FROM NEW.client_id
       OR author_value IS DISTINCT FROM NEW.author_staff_id
       OR NEW.target_status IS NOT DISTINCT FROM result_row.status
       OR EXISTS (SELECT 1 FROM public.calendar_result_reversals WHERE result_id=NEW.result_id) THEN
        RAISE EXCEPTION 'Calendar result reversal must match an active immutable result and command receipt' USING ERRCODE='23514', CONSTRAINT='calendar_result_reversal_context_required';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER validate_calendar_result_reversal
    BEFORE INSERT ON public.calendar_result_reversals
    FOR EACH ROW EXECUTE FUNCTION public.validate_calendar_result_reversal();

CREATE FUNCTION public.validate_calendar_result_reversal_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE participant_status text;
DECLARE replacement_row public.calendar_results%ROWTYPE;
DECLARE old_row public.calendar_results%ROWTYPE;
DECLARE author_value uuid;
BEGIN
    SELECT * INTO old_row FROM public.calendar_results WHERE id=NEW.result_id;
    SELECT status INTO participant_status FROM public.calendar_meeting_participants
    WHERE meeting_id=NEW.meeting_id AND client_id=NEW.client_id;
    IF participant_status IS DISTINCT FROM NEW.target_status THEN
        RAISE EXCEPTION 'Calendar result reversal target must match participant state' USING ERRCODE='23514', CONSTRAINT='calendar_result_reversal_state_match';
    END IF;
    IF NEW.target_status='scheduled' THEN
        IF NEW.replacement_result_id IS NOT NULL THEN
            RAISE EXCEPTION 'Scheduled result reversal cannot have replacement result' USING ERRCODE='23514', CONSTRAINT='calendar_result_reversal_replacement';
        END IF;
    ELSE
        SELECT * INTO replacement_row FROM public.calendar_results WHERE id=NEW.replacement_result_id;
        IF replacement_row.id IS NULL OR replacement_row.meeting_id IS DISTINCT FROM NEW.meeting_id
           OR replacement_row.client_id IS DISTINCT FROM NEW.client_id
           OR replacement_row.status IS DISTINCT FROM NEW.target_status
           OR replacement_row.command_id IS DISTINCT FROM NEW.command_id
           OR NOT EXISTS (SELECT 1 FROM public.calendar_active_results WHERE id=replacement_row.id) THEN
            RAISE EXCEPTION 'Calendar result reversal must reference its active replacement result' USING ERRCODE='23514', CONSTRAINT='calendar_result_reversal_replacement';
        END IF;
    END IF;
    SELECT author_staff_id INTO author_value FROM public.calendar_result_commands
    WHERE command_id=NEW.command_id AND meeting_id=NEW.meeting_id;
    INSERT INTO public.calendar_result_audit_entries(result_id,meeting_id,client_id,command_id,author_staff_id,
        operation,changed_fields,recorded_at)
    VALUES (NEW.result_id,NEW.meeting_id,NEW.client_id,NEW.command_id,author_value,'appointment.result_retracted',
        jsonb_build_object(
            'status',jsonb_build_object('before',old_row.status,'after',NEW.target_status),
            'amount',jsonb_build_object('before',old_row.amount,'after',coalesce(replacement_row.amount,0)),
            'debtAmount',jsonb_build_object('before',old_row.debt_amount,'after',coalesce(replacement_row.debt_amount,0))),
        NEW.recorded_at);
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER calendar_result_reversal_audit
    AFTER INSERT ON public.calendar_result_reversals
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_calendar_result_reversal_audit();

CREATE FUNCTION public.validate_calendar_result_active_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM public.calendar_meeting_participants
    WHERE meeting_id=NEW.meeting_id AND client_id=NEW.client_id FOR UPDATE;
    IF EXISTS (
        SELECT 1 FROM public.calendar_active_results
        WHERE meeting_id=NEW.meeting_id AND client_id=NEW.client_id
    ) THEN
        RAISE EXCEPTION 'Calendar participant already has an active result' USING ERRCODE='23505', CONSTRAINT='calendar_active_result_unique';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER validate_calendar_result_active_insert
    BEFORE INSERT ON public.calendar_results
    FOR EACH ROW EXECUTE FUNCTION public.validate_calendar_result_active_insert();

CREATE OR REPLACE FUNCTION public.prevent_calendar_result_status_divergence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE result_status text;
BEGIN
    SELECT status INTO result_status FROM public.calendar_active_results
    WHERE meeting_id=NEW.meeting_id AND client_id=NEW.client_id;
    IF result_status IS NOT NULL AND NEW.status IS DISTINCT FROM result_status THEN
        RAISE EXCEPTION 'Calendar participant status must match its active result' USING ERRCODE='23514', CONSTRAINT='calendar_result_status_match';
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_calendar_result_status() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE meeting_value uuid;
DECLARE client_value uuid;
DECLARE result_status text;
DECLARE participant_status text;
BEGIN
    meeting_value := NEW.meeting_id;
    client_value := NEW.client_id;
    SELECT status INTO result_status FROM public.calendar_active_results
    WHERE meeting_id=meeting_value AND client_id=client_value;
    SELECT status INTO participant_status FROM public.calendar_meeting_participants
    WHERE meeting_id=meeting_value AND client_id=client_value;
    IF (participant_status IN ('completed','burned','cancelled') AND result_status IS DISTINCT FROM participant_status)
       OR (result_status IS NOT NULL AND participant_status IS DISTINCT FROM result_status) THEN
        RAISE EXCEPTION 'Calendar result and participant status must match' USING ERRCODE='23514', CONSTRAINT='calendar_result_status_match';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER calendar_result_status_match_reversal
    AFTER INSERT ON public.calendar_result_reversals
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_calendar_result_status();
