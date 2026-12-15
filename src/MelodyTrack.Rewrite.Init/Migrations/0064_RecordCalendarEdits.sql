CREATE TABLE public.calendar_edit_commands (
    command_id uuid PRIMARY KEY,
    meeting_id uuid NOT NULL REFERENCES public.calendar_meetings(id) ON DELETE RESTRICT,
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint) = 32),
    previous_start timestamptz NOT NULL,
    current_start timestamptz NOT NULL,
    previous_staff_id uuid NOT NULL,
    current_staff_id uuid NOT NULL,
    previous_room_id uuid,
    current_room_id uuid,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TRIGGER protect_calendar_edit_commands
    BEFORE UPDATE OR DELETE ON public.calendar_edit_commands
    FOR EACH ROW EXECUTE FUNCTION public.protect_calendar_audit_entries();

CREATE FUNCTION public.require_calendar_edit_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (OLD.starts_at, OLD.staff_id, OLD.room_id) IS NOT DISTINCT FROM
       (NEW.starts_at, NEW.staff_id, NEW.room_id) THEN
        RETURN NEW;
    END IF;
    IF OLD.starts_at=NEW.starts_at AND OLD.staff_id=NEW.staff_id AND NEW.room_id IS NULL
        AND nullif(current_setting('melodytrack.calendar.edit_command_id', true), '') IS NULL THEN
        -- The separate room-detach trigger verifies the archive receipt.
        RETURN NEW;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.calendar_edit_commands edit
        WHERE edit.command_id=nullif(current_setting('melodytrack.calendar.edit_command_id', true), '')::uuid
          AND edit.meeting_id=NEW.id
          AND edit.previous_start=OLD.starts_at AND edit.current_start=NEW.starts_at
          AND edit.previous_staff_id=OLD.staff_id AND edit.current_staff_id=NEW.staff_id
          AND edit.previous_room_id IS NOT DISTINCT FROM OLD.room_id
          AND edit.current_room_id IS NOT DISTINCT FROM NEW.room_id
    ) THEN
        RAISE EXCEPTION 'Calendar placement change requires a matching edit receipt'
            USING ERRCODE='23514', CONSTRAINT='calendar_edit_receipt_required';
    END IF;
    RETURN NEW;
END; $$;

CREATE TRIGGER require_calendar_edit_receipt
    BEFORE UPDATE OF starts_at, staff_id, room_id ON public.calendar_meetings
    FOR EACH ROW EXECUTE FUNCTION public.require_calendar_edit_receipt();

CREATE OR REPLACE FUNCTION public.audit_calendar_room_detach() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE author_value uuid;
DECLARE command_value uuid;
BEGIN
    IF OLD.room_id IS NULL OR NEW.room_id IS NOT NULL THEN RETURN NEW; END IF;
    IF EXISTS (
        SELECT 1 FROM public.calendar_edit_commands edit
        WHERE edit.command_id=nullif(current_setting('melodytrack.calendar.edit_command_id', true), '')::uuid
          AND edit.meeting_id=NEW.id AND edit.previous_room_id=OLD.room_id
          AND edit.current_room_id IS NULL
    ) THEN RETURN NEW; END IF;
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
