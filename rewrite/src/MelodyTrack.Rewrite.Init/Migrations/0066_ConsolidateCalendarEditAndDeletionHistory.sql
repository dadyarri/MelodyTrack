-- Freeze legacy receipts before copying them, including deletions that never update a meeting row.
LOCK TABLE public.calendar_edit_commands, public.calendar_deletions IN ACCESS EXCLUSIVE MODE;

-- Preserve the separate command ID namespaces used by create, edit and delete.
ALTER TABLE public.calendar_commands
    ADD COLUMN operation text NOT NULL DEFAULT 'appointment.create',
    ADD CONSTRAINT calendar_commands_operation_check
        CHECK (operation IN ('appointment.create', 'appointment.edit', 'appointment.delete'));

ALTER TABLE public.calendar_audit_entries DROP CONSTRAINT calendar_audit_entries_command_id_fkey;
ALTER TABLE public.calendar_commands DROP CONSTRAINT calendar_commands_pkey;
ALTER TABLE public.calendar_commands ADD PRIMARY KEY (operation, command_id);
ALTER TABLE public.calendar_audit_entries ADD CONSTRAINT calendar_audit_entries_command_id_fkey
    FOREIGN KEY (operation, command_id) REFERENCES public.calendar_commands(operation, command_id) ON DELETE RESTRICT;

ALTER TABLE public.calendar_commands ALTER COLUMN request_fingerprint DROP NOT NULL;
ALTER TABLE public.calendar_commands ADD CONSTRAINT calendar_commands_fingerprint_required
    CHECK ((request_fingerprint IS NULL) = (operation = 'appointment.delete'));

ALTER TABLE public.change_audit_entries DROP CONSTRAINT change_audit_entries_changed_fields_check;
ALTER TABLE public.change_audit_entries ADD CONSTRAINT change_audit_entries_changed_fields_check CHECK (
    jsonb_typeof(changed_fields) = 'object' AND changed_fields <> '{}'::jsonb AND (
        (entity_type = 'room' AND changed_fields - ARRAY['name','commentChanged','isArchived'] = '{}'::jsonb)
        OR (entity_type = 'appointment' AND operation = 'appointment.edit'
            AND changed_fields - ARRAY['startsAt','staffId','roomId'] = '{}'::jsonb)
        OR (entity_type = 'appointment' AND operation = 'appointment.delete'
            AND changed_fields - 'deletedAt' = '{}'::jsonb)
    )
);
CREATE UNIQUE INDEX ux_change_audit_appointment_command ON public.change_audit_entries(operation, command_id)
    WHERE entity_type = 'appointment' AND operation IN ('appointment.edit', 'appointment.delete');

ALTER TABLE public.calendar_meetings ADD COLUMN deleted_at timestamptz;

INSERT INTO public.calendar_commands(operation, command_id, meeting_id, author_staff_id, request_fingerprint, created_at)
SELECT 'appointment.edit', command_id, meeting_id, author_staff_id, request_fingerprint, recorded_at
FROM public.calendar_edit_commands
UNION ALL
SELECT 'appointment.delete', command_id, meeting_id, author_staff_id, NULL, recorded_at
FROM public.calendar_deletions;

INSERT INTO public.change_audit_entries(entity_type, entity_id, actor_type, author_staff_id, command_id,
    operation, changed_fields, recorded_at)
SELECT 'appointment', meeting_id, 'staff', author_staff_id, command_id, 'appointment.edit',
    jsonb_build_object(
        'startsAt', jsonb_build_object('before', previous_start, 'after', current_start),
        'staffId', jsonb_build_object('before', previous_staff_id, 'after', current_staff_id),
        'roomId', jsonb_build_object('before', previous_room_id, 'after', current_room_id)),
    recorded_at
FROM public.calendar_edit_commands
UNION ALL
SELECT 'appointment', meeting_id, 'staff', author_staff_id, command_id, 'appointment.delete',
    jsonb_build_object('deletedAt', jsonb_build_object('after', recorded_at)), recorded_at
FROM public.calendar_deletions;

UPDATE public.calendar_meetings meeting SET deleted_at = deletion.recorded_at
FROM public.calendar_deletions deletion WHERE meeting.id = deletion.meeting_id;

CREATE OR REPLACE VIEW public.calendar_visible_meetings AS
SELECT meeting.* FROM public.calendar_meetings meeting WHERE meeting.deleted_at IS NULL;

DROP TRIGGER require_calendar_edit_receipt ON public.calendar_meetings;
DROP FUNCTION public.require_calendar_edit_receipt();

CREATE FUNCTION public.audit_calendar_meeting_edit_or_delete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    operation_value text;
    command_value uuid;
    author_value uuid;
    changed jsonb := '{}'::jsonb;
BEGIN
    IF OLD.deleted_at IS DISTINCT FROM NEW.deleted_at THEN
        IF OLD.deleted_at IS NOT NULL
            OR (OLD.starts_at, OLD.staff_id, OLD.room_id) IS DISTINCT FROM (NEW.starts_at, NEW.staff_id, NEW.room_id) THEN
            RAISE EXCEPTION 'Calendar deletion cannot be changed or combined with a placement change'
                USING ERRCODE = '23514', CONSTRAINT = 'calendar_deletion_immutable';
        END IF;
        operation_value := 'appointment.delete';
        command_value := nullif(current_setting('melodytrack.calendar.delete_command_id', true), '')::uuid;
        changed := jsonb_build_object('deletedAt', jsonb_build_object('after', NEW.deleted_at));
    ELSE
        IF (OLD.starts_at, OLD.staff_id, OLD.room_id) IS NOT DISTINCT FROM (NEW.starts_at, NEW.staff_id, NEW.room_id) THEN
            RETURN NEW;
        END IF;
        operation_value := 'appointment.edit';
        command_value := nullif(current_setting('melodytrack.calendar.edit_command_id', true), '')::uuid;
        IF command_value IS NULL AND OLD.starts_at = NEW.starts_at AND OLD.staff_id = NEW.staff_id AND NEW.room_id IS NULL THEN
            -- The room-detach trigger checks and audits room archival separately.
            RETURN NEW;
        END IF;
        IF OLD.starts_at IS DISTINCT FROM NEW.starts_at THEN
            changed := changed || jsonb_build_object('startsAt', jsonb_build_object('before', OLD.starts_at, 'after', NEW.starts_at));
        END IF;
        IF OLD.staff_id IS DISTINCT FROM NEW.staff_id THEN
            changed := changed || jsonb_build_object('staffId', jsonb_build_object('before', OLD.staff_id, 'after', NEW.staff_id));
        END IF;
        IF OLD.room_id IS DISTINCT FROM NEW.room_id THEN
            changed := changed || jsonb_build_object('roomId', jsonb_build_object('before', OLD.room_id, 'after', NEW.room_id));
        END IF;
    END IF;

    author_value := nullif(current_setting('melodytrack.calendar.author_id', true), '')::uuid;
    IF NOT EXISTS (
        SELECT 1 FROM public.calendar_commands receipt
        WHERE receipt.operation = operation_value AND receipt.command_id = command_value
            AND receipt.meeting_id = NEW.id AND receipt.author_staff_id = author_value
    ) THEN
        RAISE EXCEPTION 'Calendar change requires a matching command receipt'
            USING ERRCODE = '23514', CONSTRAINT = 'calendar_audit_context_required';
    END IF;
    INSERT INTO public.change_audit_entries(entity_type, entity_id, actor_type, author_staff_id, command_id,
        operation, changed_fields)
    VALUES ('appointment', NEW.id, 'staff', author_value, command_value, operation_value, changed);
    RETURN NEW;
END; $$;

CREATE TRIGGER audit_calendar_meeting_edit_or_delete
    AFTER UPDATE OF starts_at, staff_id, room_id, deleted_at ON public.calendar_meetings
    FOR EACH ROW EXECUTE FUNCTION public.audit_calendar_meeting_edit_or_delete();

CREATE OR REPLACE FUNCTION public.audit_calendar_room_detach() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE author_value uuid;
DECLARE command_value uuid;
BEGIN
    IF OLD.room_id IS NULL OR NEW.room_id IS NOT NULL THEN RETURN NEW; END IF;
    IF nullif(current_setting('melodytrack.calendar.edit_command_id', true), '') IS NOT NULL THEN
        -- The edit trigger validates and audits this change.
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
    INSERT INTO public.calendar_audit_entries(meeting_id,catalogue_command_id,author_staff_id,operation,changed_fields)
    VALUES (NEW.id,command_value,author_value,'appointment.room_detach',jsonb_build_object(
        'roomId',jsonb_build_object('before',OLD.room_id,'after',NULL)));
    RETURN NEW;
END; $$;

DROP TABLE public.calendar_edit_commands;
DROP TABLE public.calendar_deletions;
