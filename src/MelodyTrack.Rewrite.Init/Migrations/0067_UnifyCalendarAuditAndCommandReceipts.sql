LOCK TABLE public.catalogue_commands, public.calendar_commands, public.vacation_commands,
    public.working_schedule_commands, public.calendar_audit_entries, public.calendar_result_audit_entries
    IN ACCESS EXCLUSIVE MODE;

CREATE TABLE public.command_receipts (
    family text NOT NULL CHECK (family IN ('catalogue','calendar','vacation','working_schedule')),
    operation text NOT NULL,
    command_id uuid NOT NULL CHECK (command_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    target_id uuid NOT NULL,
    author_staff_id uuid REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    actor_type text NOT NULL DEFAULT 'staff',
    system_actor text,
    reason_code text CHECK (reason_code IS NULL OR reason_code IN ('init_migration','scheduled_maintenance')),
    request_fingerprint bytea CHECK (octet_length(request_fingerprint) = 32),
    applied_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    uniqueness_scope text GENERATED ALWAYS AS (
        CASE WHEN family = 'calendar' THEN operation ELSE family END
    ) STORED,
    calendar_meeting_id uuid GENERATED ALWAYS AS (
        CASE WHEN family = 'calendar' THEN target_id END
    ) STORED REFERENCES public.calendar_meetings(id) ON DELETE RESTRICT,
    PRIMARY KEY (uniqueness_scope, command_id),
    CHECK (
        (actor_type = 'staff' AND author_staff_id IS NOT NULL AND system_actor IS NULL)
        OR (family = 'catalogue' AND actor_type = 'system' AND author_staff_id IS NULL
            AND system_actor IS NOT NULL AND system_actor IN ('init','background'))
    ),
    CHECK (family = 'catalogue' OR reason_code IS NULL),
    CHECK ((request_fingerprint IS NULL) = (family = 'calendar' AND operation = 'appointment.delete')),
    CHECK (family <> 'calendar' OR operation IN ('appointment.create','appointment.edit','appointment.delete')),
    CHECK (family <> 'catalogue' OR (
        target_id <> '00000000-0000-0000-0000-000000000000'::uuid AND operation IN (
            'client-source.create','client-source.rename','client-source.delete','client-source.archive','client-source.restore',
            'contact-kind.create','contact-kind.update','contact-kind.archive','contact-kind.restore','contact-kind.delete',
            'expense-category.create','expense-category.rename','expense-category.delete','expense-category.archive','expense-category.restore',
            'service.create','service.metadata','service.price','service.archive','service.restore',
            'room.create','room.update','room.delete','room.archive','room.restore'
        )
    ))
);
CREATE INDEX ix_command_receipts_family_command ON public.command_receipts(family, command_id);
CREATE INDEX ix_command_receipts_calendar_meeting ON public.command_receipts(calendar_meeting_id)
    WHERE calendar_meeting_id IS NOT NULL;

INSERT INTO public.command_receipts(family, operation, command_id, target_id, author_staff_id,
    actor_type, system_actor, reason_code, request_fingerprint, applied_at)
SELECT 'catalogue', operation, command_id, target_id, author_staff_id,
    actor_type, system_actor, reason_code, request_fingerprint, applied_at
FROM public.catalogue_commands;

INSERT INTO public.command_receipts(family, operation, command_id, target_id, author_staff_id, request_fingerprint, applied_at)
SELECT 'calendar', operation, command_id, meeting_id, author_staff_id, request_fingerprint, created_at
FROM public.calendar_commands
UNION ALL
SELECT 'vacation', operation, command_id, target_id, author_staff_id, fingerprint, applied_at
FROM public.vacation_commands
UNION ALL
SELECT 'working_schedule', operation, command_id, target_id, author_staff_id, fingerprint, applied_at
FROM public.working_schedule_commands;

CREATE TRIGGER keep_command_receipts_immutable
    BEFORE UPDATE OR DELETE ON public.command_receipts
    FOR EACH ROW EXECUTE FUNCTION public.keep_calendar_command_immutable();

ALTER TABLE public.vacation_history
    DROP CONSTRAINT vacation_history_command_id_fkey,
    ADD COLUMN command_scope text GENERATED ALWAYS AS ('vacation'::text) STORED,
    ADD CONSTRAINT vacation_history_command_id_fkey FOREIGN KEY (command_scope, command_id)
        REFERENCES public.command_receipts(uniqueness_scope, command_id) ON DELETE RESTRICT;
ALTER TABLE public.working_schedule_history
    DROP CONSTRAINT working_schedule_history_command_id_fkey,
    ADD COLUMN command_scope text GENERATED ALWAYS AS ('working_schedule'::text) STORED,
    ADD CONSTRAINT working_schedule_history_command_id_fkey FOREIGN KEY (command_scope, command_id)
        REFERENCES public.command_receipts(uniqueness_scope, command_id) ON DELETE RESTRICT;

ALTER TABLE public.change_audit_entries
    DROP CONSTRAINT change_audit_entries_changed_fields_check,
    ADD COLUMN legacy_calendar_entry_id bigint,
    ADD COLUMN client_id uuid REFERENCES public.clients(id) ON DELETE RESTRICT,
    ADD COLUMN calendar_result_id uuid REFERENCES public.calendar_results(id) ON DELETE RESTRICT,
    ADD CONSTRAINT change_audit_calendar_result_links CHECK (
        (client_id IS NOT NULL) = (entity_type = 'appointment' AND operation IN ('appointment.result_set','appointment.result_retracted'))
        AND (calendar_result_id IS NOT NULL) = (client_id IS NOT NULL)
    ),
    ADD CONSTRAINT change_audit_entries_changed_fields_check CHECK (
        jsonb_typeof(changed_fields) = 'object' AND changed_fields <> '{}'::jsonb AND (
            (entity_type = 'room' AND changed_fields - ARRAY['name','commentChanged','isArchived'] = '{}'::jsonb)
            OR (entity_type = 'appointment' AND (
                (operation = 'appointment.edit' AND changed_fields - ARRAY['startsAt','staffId','roomId'] = '{}'::jsonb)
                OR (operation = 'appointment.delete' AND changed_fields - 'deletedAt' = '{}'::jsonb)
                OR (operation = 'appointment.create'
                    AND changed_fields - ARRAY['startsAt','durationMinutes','staffId','serviceId','roomId','clientIds'] = '{}'::jsonb)
                OR (operation = 'appointment.room_detach' AND changed_fields - 'roomId' = '{}'::jsonb)
                OR (operation IN ('appointment.result_set','appointment.result_retracted')
                    AND changed_fields - ARRAY['status','amount','debtAmount'] = '{}'::jsonb)
            ))
        )
    );
CREATE UNIQUE INDEX ux_change_audit_appointment_create ON public.change_audit_entries(command_id)
    WHERE entity_type = 'appointment' AND operation = 'appointment.create';
CREATE UNIQUE INDEX ux_change_audit_appointment_result ON public.change_audit_entries(operation, command_id, client_id)
    WHERE entity_type = 'appointment' AND operation IN ('appointment.result_set','appointment.result_retracted');

INSERT INTO public.change_audit_entries(entity_type, entity_id, actor_type, author_staff_id, command_id,
    operation, changed_fields, recorded_at, legacy_calendar_entry_id)
SELECT 'appointment', meeting_id, 'staff', author_staff_id, coalesce(command_id, catalogue_command_id),
    operation, changed_fields, recorded_at, id
FROM public.calendar_audit_entries
ORDER BY id;

INSERT INTO public.change_audit_entries(entity_type, entity_id, actor_type, author_staff_id, command_id,
    operation, changed_fields, recorded_at, legacy_calendar_entry_id, client_id, calendar_result_id)
SELECT 'appointment', meeting_id, 'staff', author_staff_id, command_id,
    operation, changed_fields, recorded_at, id, client_id, result_id
FROM public.calendar_result_audit_entries
ORDER BY id;

DROP TABLE public.calendar_audit_entries;
DROP TABLE public.calendar_result_audit_entries;
DROP TABLE public.catalogue_commands;
DROP TABLE public.calendar_commands;
DROP TABLE public.vacation_commands;
DROP TABLE public.working_schedule_commands;

-- Writable projections keep each command family's SQL contract and chosen key scope.
CREATE VIEW public.catalogue_commands AS
SELECT command_id, author_staff_id, operation, target_id, request_fingerprint, applied_at,
    actor_type, system_actor, reason_code, family
FROM public.command_receipts WHERE family = 'catalogue' WITH LOCAL CHECK OPTION;
ALTER VIEW public.catalogue_commands ALTER COLUMN family SET DEFAULT 'catalogue';
ALTER VIEW public.catalogue_commands ALTER COLUMN applied_at SET DEFAULT CURRENT_TIMESTAMP;

CREATE VIEW public.calendar_commands AS
SELECT command_id, author_staff_id, target_id AS meeting_id, request_fingerprint, applied_at AS created_at, operation, family
FROM public.command_receipts WHERE family = 'calendar' WITH LOCAL CHECK OPTION;
ALTER VIEW public.calendar_commands ALTER COLUMN family SET DEFAULT 'calendar';
ALTER VIEW public.calendar_commands ALTER COLUMN operation SET DEFAULT 'appointment.create';

CREATE VIEW public.vacation_commands AS
SELECT command_id, author_staff_id, operation, target_id, request_fingerprint AS fingerprint, applied_at, family
FROM public.command_receipts WHERE family = 'vacation' WITH LOCAL CHECK OPTION;
ALTER VIEW public.vacation_commands ALTER COLUMN family SET DEFAULT 'vacation';

CREATE VIEW public.working_schedule_commands AS
SELECT command_id, author_staff_id, operation, target_id, request_fingerprint AS fingerprint, applied_at, family
FROM public.command_receipts WHERE family = 'working_schedule' WITH LOCAL CHECK OPTION;
ALTER VIEW public.working_schedule_commands ALTER COLUMN family SET DEFAULT 'working_schedule';

-- Read projections for the original creation response and existing audit readers.
CREATE VIEW public.calendar_audit_entries AS
SELECT id, entity_id AS meeting_id,
    CASE WHEN operation = 'appointment.create' THEN command_id END AS command_id,
    CASE WHEN operation = 'appointment.room_detach' THEN command_id END AS catalogue_command_id,
    author_staff_id, operation, changed_fields, recorded_at
FROM public.change_audit_entries
WHERE entity_type = 'appointment' AND operation IN ('appointment.create','appointment.room_detach');

CREATE VIEW public.calendar_result_audit_entries AS
SELECT id, calendar_result_id AS result_id, entity_id AS meeting_id, client_id,
    command_id, author_staff_id, operation, changed_fields, recorded_at
FROM public.change_audit_entries
WHERE entity_type = 'appointment' AND operation IN ('appointment.result_set','appointment.result_retracted');

CREATE OR REPLACE FUNCTION public.audit_calendar_meeting_create() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE author_value uuid;
DECLARE command_value uuid;
BEGIN
    BEGIN
        author_value := nullif(current_setting('melodytrack.calendar.author_id', true), '')::uuid;
        command_value := nullif(current_setting('melodytrack.calendar.command_id', true), '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION 'Calendar audit context must contain valid identifiers' USING ERRCODE='23514', CONSTRAINT='calendar_audit_context_required';
    END;
    IF author_value IS NULL OR command_value IS NULL OR author_value <> NEW.created_by_staff_id
       OR NOT EXISTS (SELECT 1 FROM public.calendar_commands c
           WHERE c.operation='appointment.create' AND c.command_id=command_value AND c.meeting_id=NEW.id AND c.author_staff_id=author_value) THEN
        RAISE EXCEPTION 'Calendar audit context must match a committed command receipt' USING ERRCODE='23514', CONSTRAINT='calendar_audit_context_required';
    END IF;
    INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,command_id,author_staff_id,operation,changed_fields)
    VALUES ('appointment',NEW.id,'staff',command_value,author_value,'appointment.create',jsonb_build_object(
        'startsAt',jsonb_build_object('after',NEW.starts_at),
        'durationMinutes',jsonb_build_object('after',NEW.duration_minutes),
        'staffId',jsonb_build_object('after',NEW.staff_id),
        'serviceId',jsonb_build_object('after',NEW.service_id),
        'roomId',jsonb_build_object('after',NEW.room_id),
        'clientIds',jsonb_build_object('after',(
            SELECT jsonb_agg(p.client_id ORDER BY p.client_id)
            FROM public.calendar_meeting_participants p WHERE p.meeting_id=NEW.id))));
    RETURN NEW;
END; $$;

CREATE OR REPLACE FUNCTION public.audit_calendar_room_detach() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE author_value uuid;
DECLARE command_value uuid;
BEGIN
    IF OLD.room_id IS NULL OR NEW.room_id IS NOT NULL THEN RETURN NEW; END IF;
    IF nullif(current_setting('melodytrack.calendar.edit_command_id', true), '') IS NOT NULL THEN
        -- The placement trigger validates the receipt and records the edit.
        RETURN NEW;
    END IF;
    BEGIN
        author_value := nullif(current_setting('melodytrack.calendar.author_id', true), '')::uuid;
        command_value := nullif(current_setting('melodytrack.calendar.command_id', true), '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION 'Calendar audit context must contain valid identifiers' USING ERRCODE='23514', CONSTRAINT='calendar_audit_context_required';
    END;
    IF author_value IS NULL OR command_value IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.catalogue_commands c WHERE c.command_id=command_value
            AND c.author_staff_id=author_value AND c.operation='room.archive' AND c.target_id=OLD.room_id) THEN
        RAISE EXCEPTION 'Room detach requires a matching archive command' USING ERRCODE='23514', CONSTRAINT='calendar_audit_context_required';
    END IF;
    INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,command_id,author_staff_id,operation,changed_fields)
    VALUES ('appointment',NEW.id,'staff',command_value,author_value,'appointment.room_detach',jsonb_build_object(
        'roomId',jsonb_build_object('before',OLD.room_id,'after',NULL)));
    RETURN NEW;
END; $$;

CREATE OR REPLACE FUNCTION public.audit_calendar_result_insert() RETURNS trigger LANGUAGE plpgsql AS $$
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
    INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,calendar_result_id,client_id,command_id,author_staff_id,
        operation,changed_fields)
    VALUES ('appointment',NEW.meeting_id,'staff',NEW.id,NEW.client_id,NEW.command_id,author_value,'appointment.result_set',jsonb_build_object(
        'status',jsonb_build_object('after',NEW.status),
        'amount',jsonb_build_object('after',NEW.amount),
        'debtAmount',jsonb_build_object('after',NEW.debt_amount)));
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_calendar_result_reversal_audit() RETURNS trigger LANGUAGE plpgsql AS $$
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
    INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,calendar_result_id,client_id,command_id,author_staff_id,
        operation,changed_fields,recorded_at)
    VALUES ('appointment',NEW.meeting_id,'staff',NEW.result_id,NEW.client_id,NEW.command_id,author_value,'appointment.result_retracted',
        jsonb_build_object(
            'status',jsonb_build_object('before',old_row.status,'after',NEW.target_status),
            'amount',jsonb_build_object('before',old_row.amount,'after',coalesce(replacement_row.amount,0)),
            'debtAmount',jsonb_build_object('before',old_row.debt_amount,'after',coalesce(replacement_row.debt_amount,0))),
        NEW.recorded_at);
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.protect_calendar_audit_entries() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE valid_context boolean := false;
BEGIN
    IF NEW.operation='appointment.create' THEN
        valid_context := NEW.author_staff_id=nullif(current_setting('melodytrack.calendar.author_id', true), '')::uuid
            AND NEW.command_id=nullif(current_setting('melodytrack.calendar.command_id', true), '')::uuid
            AND EXISTS (SELECT 1 FROM public.calendar_commands c WHERE c.command_id=NEW.command_id AND c.operation='appointment.create'
                AND c.meeting_id=NEW.entity_id AND c.author_staff_id=NEW.author_staff_id);
    ELSE
        valid_context := NEW.author_staff_id=nullif(current_setting('melodytrack.calendar.author_id', true), '')::uuid
            AND NEW.command_id=nullif(current_setting('melodytrack.calendar.command_id', true), '')::uuid
            AND EXISTS (SELECT 1 FROM public.catalogue_commands c WHERE c.command_id=NEW.command_id
                AND c.author_staff_id=NEW.author_staff_id AND c.operation='room.archive'
                AND c.target_id=(NEW.changed_fields #>> '{roomId,before}')::uuid);
    END IF;
    IF NOT COALESCE(valid_context,false) THEN
        RAISE EXCEPTION 'Calendar audit context must match a command receipt' USING ERRCODE='23514', CONSTRAINT='calendar_audit_context_required';
    END IF;
    RETURN NEW;
END; $$;

CREATE OR REPLACE FUNCTION public.validate_calendar_result_audit_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE result_row public.calendar_results%ROWTYPE;
DECLARE replacement_row public.calendar_results%ROWTYPE;
DECLARE reversal_row public.calendar_result_reversals%ROWTYPE;
DECLARE author_value uuid;
BEGIN
    SELECT * INTO result_row FROM public.calendar_results WHERE id=NEW.calendar_result_id;
    SELECT author_staff_id INTO author_value FROM public.calendar_result_commands
    WHERE command_id=NEW.command_id AND meeting_id=NEW.entity_id;
    IF NOT FOUND OR author_value IS DISTINCT FROM NEW.author_staff_id
       OR result_row.meeting_id IS DISTINCT FROM NEW.entity_id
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
        WHERE result_id=NEW.calendar_result_id AND command_id=NEW.command_id
            AND meeting_id=NEW.entity_id AND client_id=NEW.client_id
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

CREATE TRIGGER validate_calendar_audit_context
    BEFORE INSERT ON public.change_audit_entries
    FOR EACH ROW WHEN (NEW.entity_type = 'appointment' AND NEW.operation IN ('appointment.create','appointment.room_detach'))
    EXECUTE FUNCTION public.protect_calendar_audit_entries();

CREATE TRIGGER validate_calendar_result_audit_context
    BEFORE INSERT ON public.change_audit_entries
    FOR EACH ROW WHEN (NEW.entity_type = 'appointment' AND NEW.operation IN ('appointment.result_set','appointment.result_retracted'))
    EXECUTE FUNCTION public.validate_calendar_result_audit_entry();
