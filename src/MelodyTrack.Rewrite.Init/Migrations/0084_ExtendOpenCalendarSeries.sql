ALTER TABLE public.calendar_meetings
    ALTER COLUMN created_by_staff_id DROP NOT NULL,
    ADD CONSTRAINT calendar_meeting_background_series_check
        CHECK (created_by_staff_id IS NOT NULL OR series_id IS NOT NULL);

ALTER TABLE public.command_receipts
    DROP CONSTRAINT command_receipts_check,
    ADD CONSTRAINT command_receipts_actor_check CHECK (
        (actor_type = 'staff' AND author_staff_id IS NOT NULL AND system_actor IS NULL)
        OR (actor_type = 'system' AND author_staff_id IS NULL AND system_actor IS NOT NULL AND (
            (family = 'catalogue' AND system_actor IN ('init','background'))
            OR (family = 'calendar' AND operation = 'appointment.create' AND system_actor = 'background')
        ))
    );

ALTER TABLE public.calendar_series_conflicts ADD COLUMN reason_code text;

CREATE TABLE public.calendar_series_availability_skips (
    series_id uuid NOT NULL REFERENCES public.calendar_series(id) ON DELETE RESTRICT,
    series_sequence_number bigint NOT NULL CHECK (series_sequence_number > 0),
    starts_at timestamptz NOT NULL,
    reason_code text NOT NULL CHECK (reason_code IN ('staffVacation','clientVacation','outsideWorkingHours','break')),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    restored_at timestamptz,
    PRIMARY KEY (series_id, series_sequence_number)
);

CREATE OR REPLACE FUNCTION public.audit_calendar_meeting_create() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    command_value uuid := nullif(current_setting('melodytrack.calendar.command_id', true), '')::uuid;
    author_value uuid := nullif(current_setting('melodytrack.calendar.author_id', true), '')::uuid;
BEGIN
    IF author_value IS DISTINCT FROM NEW.created_by_staff_id THEN
        RAISE EXCEPTION 'Calendar audit context must match the meeting creator'
            USING ERRCODE='23514', CONSTRAINT='calendar_audit_context_required';
    END IF;
    INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,command_id,author_staff_id,system_actor,operation,changed_fields)
    VALUES ('appointment',NEW.id,CASE WHEN author_value IS NULL THEN 'system' ELSE 'staff' END,
        command_value,author_value,CASE WHEN author_value IS NULL THEN 'background' END,'appointment.create',jsonb_build_object(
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

CREATE OR REPLACE FUNCTION public.protect_calendar_audit_entries() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE valid_context boolean;
BEGIN
    IF NEW.operation='appointment.create' THEN
        valid_context := NEW.author_staff_id IS NOT DISTINCT FROM nullif(current_setting('melodytrack.calendar.author_id', true), '')::uuid
            AND NEW.command_id=nullif(current_setting('melodytrack.calendar.command_id', true), '')::uuid
            AND EXISTS (SELECT 1 FROM public.command_receipts c JOIN public.calendar_meetings m ON m.id=c.target_id
                WHERE c.command_id=NEW.command_id AND c.family='calendar' AND c.operation='appointment.create'
                AND m.id=NEW.entity_id AND m.created_by_staff_id IS NOT DISTINCT FROM NEW.author_staff_id
                AND c.author_staff_id IS NOT DISTINCT FROM NEW.author_staff_id
                AND c.actor_type=NEW.actor_type AND c.system_actor IS NOT DISTINCT FROM NEW.system_actor);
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
