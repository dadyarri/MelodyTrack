CREATE TABLE public.calendar_meetings (
    id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'::uuid),
    starts_at timestamptz NOT NULL,
    duration_minutes smallint NOT NULL CHECK (duration_minutes BETWEEN 5 AND 775 AND duration_minutes % 5 = 0),
    staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    service_id uuid NOT NULL REFERENCES public.services(id) ON DELETE RESTRICT,
    room_id uuid REFERENCES public.rooms(id) ON DELETE RESTRICT,
    created_by_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (starts_at = date_trunc('hour', starts_at AT TIME ZONE 'Europe/Moscow') AT TIME ZONE 'Europe/Moscow')
);

CREATE TABLE public.calendar_meeting_participants (
    meeting_id uuid NOT NULL REFERENCES public.calendar_meetings(id) ON DELETE RESTRICT,
    client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
    status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','completed','burned','cancelled')),
    PRIMARY KEY (meeting_id, client_id)
);

CREATE TABLE public.calendar_commands (
    command_id uuid PRIMARY KEY CHECK (command_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    meeting_id uuid NOT NULL REFERENCES public.calendar_meetings(id) ON DELETE RESTRICT,
    request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint)=32),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE public.calendar_audit_entries (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    meeting_id uuid NOT NULL REFERENCES public.calendar_meetings(id) ON DELETE RESTRICT,
    command_id uuid REFERENCES public.calendar_commands(command_id) ON DELETE RESTRICT,
    catalogue_command_id uuid REFERENCES public.catalogue_commands(command_id) ON DELETE RESTRICT,
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    operation text NOT NULL CHECK (operation IN ('appointment.create','appointment.room_detach')),
    changed_fields jsonb NOT NULL CHECK (jsonb_typeof(changed_fields) = 'object' AND changed_fields <> '{}'::jsonb
        AND changed_fields - ARRAY['startsAt','durationMinutes','staffId','serviceId','roomId','clientIds']::text[] = '{}'::jsonb),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK ((command_id IS NOT NULL) <> (catalogue_command_id IS NOT NULL)),
    CHECK ((operation = 'appointment.create' AND command_id IS NOT NULL AND catalogue_command_id IS NULL)
        OR (operation = 'appointment.room_detach' AND command_id IS NULL AND catalogue_command_id IS NOT NULL))
);

CREATE INDEX ix_calendar_audit_meeting_time ON public.calendar_audit_entries(meeting_id, recorded_at, id);
CREATE UNIQUE INDEX ux_calendar_audit_create_command ON public.calendar_audit_entries(command_id) WHERE command_id IS NOT NULL;

CREATE INDEX ix_calendar_meetings_staff_period ON public.calendar_meetings(staff_id, starts_at);
CREATE INDEX ix_calendar_meetings_room_period ON public.calendar_meetings(room_id, starts_at) WHERE room_id IS NOT NULL;
CREATE INDEX ix_calendar_participants_client ON public.calendar_meeting_participants(client_id, meeting_id);

CREATE FUNCTION public.prevent_calendar_participant_meeting_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.meeting_id IS DISTINCT FROM NEW.meeting_id THEN
        RAISE EXCEPTION 'Calendar participant meeting identity is immutable' USING ERRCODE='23514', CONSTRAINT='calendar_participant_meeting_immutable';
    END IF;
    RETURN NEW;
END; $$;
CREATE TRIGGER calendar_participant_meeting_immutable
    BEFORE UPDATE OF meeting_id ON public.calendar_meeting_participants
    FOR EACH ROW EXECUTE FUNCTION public.prevent_calendar_participant_meeting_change();

CREATE FUNCTION public.validate_calendar_participants() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE meeting uuid;
DECLARE participant_count integer;
BEGIN
    meeting := CASE WHEN TG_TABLE_NAME = 'calendar_meetings' THEN NEW.id
        WHEN TG_OP = 'DELETE' THEN OLD.meeting_id ELSE NEW.meeting_id END;
    SELECT count(*) INTO participant_count FROM public.calendar_meeting_participants WHERE meeting_id=meeting;
    IF participant_count NOT BETWEEN 1 AND 2 THEN
        RAISE EXCEPTION 'Calendar meeting requires one or two participants' USING ERRCODE='23514', CONSTRAINT='calendar_participant_count';
    END IF;
    RETURN NULL;
END; $$;
CREATE CONSTRAINT TRIGGER calendar_participant_count
    AFTER INSERT OR UPDATE OR DELETE ON public.calendar_meeting_participants
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_calendar_participants();
CREATE CONSTRAINT TRIGGER calendar_meeting_participant_count
    AFTER INSERT ON public.calendar_meetings
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_calendar_participants();

CREATE FUNCTION public.audit_calendar_meeting_create() RETURNS trigger LANGUAGE plpgsql AS $$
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
           WHERE c.command_id=command_value AND c.meeting_id=NEW.id AND c.author_staff_id=author_value) THEN
        RAISE EXCEPTION 'Calendar audit context must match a committed command receipt' USING ERRCODE='23514', CONSTRAINT='calendar_audit_context_required';
    END IF;
    INSERT INTO public.calendar_audit_entries(meeting_id,command_id,author_staff_id,operation,changed_fields)
    VALUES (NEW.id,command_value,author_value,'appointment.create',jsonb_build_object(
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
CREATE CONSTRAINT TRIGGER audit_calendar_meeting_create
    AFTER INSERT ON public.calendar_meetings
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.audit_calendar_meeting_create();

CREATE FUNCTION public.audit_calendar_room_detach() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE author_value uuid;
DECLARE command_value uuid;
BEGIN
    IF OLD.room_id IS NULL OR NEW.room_id IS NOT NULL THEN RETURN NEW; END IF;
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
CREATE TRIGGER audit_calendar_room_detach
    AFTER UPDATE OF room_id ON public.calendar_meetings
    FOR EACH ROW EXECUTE FUNCTION public.audit_calendar_room_detach();

CREATE FUNCTION public.protect_calendar_audit_entries() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE valid_context boolean := false;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'Calendar audit entries are immutable' USING ERRCODE='55000';
    END IF;
    IF NEW.command_id IS NOT NULL THEN
        valid_context := NEW.operation='appointment.create'
            AND NEW.author_staff_id=nullif(current_setting('melodytrack.calendar.author_id', true), '')::uuid
            AND NEW.command_id=nullif(current_setting('melodytrack.calendar.command_id', true), '')::uuid
            AND EXISTS (SELECT 1 FROM public.calendar_commands c WHERE c.command_id=NEW.command_id
                AND c.meeting_id=NEW.meeting_id AND c.author_staff_id=NEW.author_staff_id);
    ELSE
        valid_context := NEW.operation='appointment.room_detach'
            AND NEW.author_staff_id=nullif(current_setting('melodytrack.calendar.author_id', true), '')::uuid
            AND NEW.catalogue_command_id=nullif(current_setting('melodytrack.calendar.command_id', true), '')::uuid
            AND EXISTS (SELECT 1 FROM public.catalogue_commands c WHERE c.command_id=NEW.catalogue_command_id
                AND c.author_staff_id=NEW.author_staff_id AND c.operation='room.archive'
                AND c.target_id=(NEW.changed_fields #>> '{roomId,before}')::uuid);
    END IF;
    IF NOT COALESCE(valid_context,false) THEN
        RAISE EXCEPTION 'Calendar audit context must match a command receipt' USING ERRCODE='23514', CONSTRAINT='calendar_audit_context_required';
    END IF;
    RETURN NEW;
END; $$;
CREATE TRIGGER protect_calendar_audit_entries
    BEFORE INSERT OR UPDATE OR DELETE ON public.calendar_audit_entries
    FOR EACH ROW EXECUTE FUNCTION public.protect_calendar_audit_entries();

CREATE OR REPLACE FUNCTION public.audit_room_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE author_value uuid;
DECLARE command_value uuid;
DECLARE actor_type_value text;
DECLARE system_actor_value text;
DECLARE operation_value text;
DECLARE reason_code_value text;
DECLARE target_value uuid;
DECLARE changed jsonb := '{}'::jsonb;
BEGIN
    IF TG_OP = 'UPDATE'
       AND OLD.name IS NOT DISTINCT FROM NEW.name
       AND OLD.comment IS NOT DISTINCT FROM NEW.comment
       AND OLD.is_archived IS NOT DISTINCT FROM NEW.is_archived THEN
        RETURN NEW;
    END IF;
    BEGIN
        author_value := nullif(current_setting('melodytrack.audit.author_id', true), '')::uuid;
        command_value := nullif(current_setting('melodytrack.audit.command_id', true), '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'rooms_audit_context_required', MESSAGE = 'Valid room audit context is required.';
    END;
    actor_type_value := nullif(current_setting('melodytrack.audit.actor_type', true), '');
    system_actor_value := nullif(current_setting('melodytrack.audit.system_actor', true), '');
    operation_value := nullif(current_setting('melodytrack.audit.operation', true), '');
    reason_code_value := nullif(current_setting('melodytrack.audit.reason_code', true), '');
    target_value := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
    IF command_value IS NULL OR actor_type_value IS NULL OR operation_value IS NULL
       OR (reason_code_value IS NOT NULL AND reason_code_value NOT IN ('init_migration','scheduled_maintenance'))
       OR (actor_type_value = 'staff' AND (author_value IS NULL OR system_actor_value IS NOT NULL))
       OR (actor_type_value = 'system' AND (author_value IS NOT NULL OR system_actor_value IS NULL OR system_actor_value NOT IN ('init','background')))
       OR actor_type_value NOT IN ('staff','system')
       OR (TG_OP = 'INSERT' AND operation_value <> 'room.create')
       OR (TG_OP = 'DELETE' AND operation_value <> 'room.delete')
       OR (TG_OP = 'UPDATE' AND operation_value NOT IN ('room.update','room.archive','room.restore'))
       OR NOT EXISTS (SELECT 1 FROM public.catalogue_commands command WHERE command.command_id=command_value
           AND command.actor_type=actor_type_value AND command.author_staff_id IS NOT DISTINCT FROM author_value
           AND command.system_actor IS NOT DISTINCT FROM system_actor_value AND command.operation=operation_value
           AND command.target_id=target_value AND command.reason_code IS NOT DISTINCT FROM reason_code_value) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'rooms_audit_context_required', MESSAGE = 'Valid room audit context is required.';
    END IF;
    IF TG_OP = 'INSERT' THEN
        changed := jsonb_build_object('name',jsonb_build_object('after',NEW.name));
        IF NEW.comment IS NOT NULL THEN changed := changed || jsonb_build_object('commentChanged',true); END IF;
    ELSIF TG_OP = 'DELETE' THEN
        changed := jsonb_build_object('name',jsonb_build_object('before',OLD.name));
        IF OLD.comment IS NOT NULL THEN changed := changed || jsonb_build_object('commentChanged',true); END IF;
    ELSE
        IF OLD.name IS DISTINCT FROM NEW.name THEN changed := changed || jsonb_build_object('name',jsonb_build_object('before',OLD.name,'after',NEW.name)); END IF;
        IF OLD.comment IS DISTINCT FROM NEW.comment THEN changed := changed || jsonb_build_object('commentChanged',true); END IF;
        IF OLD.is_archived IS DISTINCT FROM NEW.is_archived THEN changed := changed || jsonb_build_object('isArchived',jsonb_build_object('before',OLD.is_archived,'after',NEW.is_archived)); END IF;
    END IF;
    INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,author_staff_id,system_actor,command_id,operation,reason_code,changed_fields)
    VALUES ('room',target_value,actor_type_value,author_value,system_actor_value,command_value,operation_value,reason_code_value,changed);
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION public.keep_calendar_command_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Calendar command receipts are immutable' USING ERRCODE='55000'; END; $$;
CREATE TRIGGER keep_calendar_commands_immutable BEFORE UPDATE OR DELETE ON public.calendar_commands
    FOR EACH ROW EXECUTE FUNCTION public.keep_calendar_command_immutable();

ALTER TABLE public.working_schedule_history DROP CONSTRAINT working_schedule_history_action_check;
ALTER TABLE public.working_schedule_history ADD CONSTRAINT working_schedule_history_action_check
    CHECK (action IN ('request_created', 'request_edited', 'request_withdrawn', 'request_rejected',
        'request_approved', 'schedule_applied'));
