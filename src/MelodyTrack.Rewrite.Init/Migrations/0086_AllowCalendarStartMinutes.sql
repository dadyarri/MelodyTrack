ALTER TABLE public.calendar_meetings
    DROP CONSTRAINT calendar_meetings_starts_at_check,
    ADD CONSTRAINT calendar_meetings_start_minute_check CHECK (starts_at = date_trunc('minute', starts_at));

DROP TRIGGER IF EXISTS audit_calendar_series_plan ON public.calendar_series;

ALTER TABLE public.calendar_series DROP CONSTRAINT calendar_series_weekly_hours_check;

-- The original plan determines occurrence numbers after a weekday change.
UPDATE public.calendar_series AS series
SET weekly_hours = ARRAY(
        SELECT CASE WHEN hour < 0 THEN hour ELSE (hour * 60)::smallint END
        FROM unnest(series.weekly_hours) WITH ORDINALITY AS slots(hour, day) ORDER BY day),
    original_weekly_hours = CASE WHEN original_weekly_hours IS NOT NULL THEN ARRAY(
        SELECT CASE WHEN hour < 0 THEN hour ELSE (hour * 60)::smallint END
        FROM unnest(series.original_weekly_hours) WITH ORDINALITY AS slots(hour, day) ORDER BY day) END;

ALTER TABLE public.calendar_series ADD CONSTRAINT calendar_series_weekly_minutes_check
    CHECK (cardinality(weekly_hours) = 7 AND array_dims(weekly_hours) = '[1:7]'
        AND array_position(weekly_hours, NULL) IS NULL
        AND -1 <= ALL(weekly_hours) AND 1439 >= ALL(weekly_hours)
        AND weekly_hours <> ARRAY[-1,-1,-1,-1,-1,-1,-1]::smallint[]);

COMMENT ON COLUMN public.calendar_series.weekly_hours IS 'Moscow minutes since midnight, or -1 for an inactive day';
COMMENT ON COLUMN public.calendar_series.original_weekly_hours IS 'Original Moscow minutes since midnight before weekday changes';


CREATE OR REPLACE FUNCTION public.audit_calendar_series_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    series uuid;
    action text;
    fields jsonb;
    actor text := nullif(current_setting('melodytrack.audit.actor_type', true), '');
    author uuid := nullif(current_setting('melodytrack.audit.author_id', true), '')::uuid;
    system_actor_name text := nullif(current_setting('melodytrack.audit.system_actor', true), '');
    command uuid := nullif(current_setting('melodytrack.audit.command_id', true), '')::uuid;
    expected_author uuid;
    previous_resolution text;
BEGIN
    IF TG_TABLE_NAME = 'calendar_series' THEN
        series := NEW.id;
        action := 'appointment.series_plan_edited';
        SELECT jsonb_object_agg(field, delta) INTO fields
        FROM (VALUES
            ('weeklyHours', public.audit_field_delta(jsonb_build_object('minutes', OLD.weekly_hours),
                jsonb_build_object('minutes', NEW.weekly_hours))),
            ('staffId', public.audit_field_delta(to_jsonb(OLD.staff_id), to_jsonb(NEW.staff_id))),
            ('roomId', public.audit_field_delta(
                coalesce(to_jsonb(OLD.room_id), 'null'::jsonb),
                coalesce(to_jsonb(NEW.room_id), 'null'::jsonb)))
        ) AS changes(field, delta)
        WHERE delta IS NOT NULL;
    ELSIF TG_TABLE_NAME = 'calendar_series_skips' THEN
        series := NEW.series_id;
        action := 'appointment.series_skipped';
        expected_author := NEW.author_staff_id;
        fields := jsonb_build_object(
            'seriesSequenceNumber', jsonb_build_object('after', NEW.series_sequence_number),
            'startsAt', jsonb_build_object('after', NEW.starts_at));
        IF NEW.protected_reason IS NOT NULL THEN
            fields := fields || '{"commentChanged":true}'::jsonb;
        END IF;
    ELSE
        IF TG_OP = 'UPDATE' THEN
            previous_resolution := OLD.resolution;
        END IF;
        series := NEW.series_id;
        action := 'appointment.series_conflict_resolved';
        expected_author := NEW.resolved_by_staff_id;
        fields := jsonb_build_object(
            'seriesSequenceNumber', jsonb_build_object('after', NEW.series_sequence_number),
            'startsAt', jsonb_build_object('after', NEW.desired_start),
            'conflictResolution', public.audit_field_delta(to_jsonb(previous_resolution), to_jsonb(NEW.resolution)));
        IF NEW.resolution = 'expired'
            AND (actor IS DISTINCT FROM 'system' OR system_actor_name IS DISTINCT FROM 'background') THEN
            RAISE EXCEPTION 'Series conflict expiration requires background audit context' USING ERRCODE = '23514';
        END IF;
    END IF;

    IF expected_author IS NOT NULL AND (actor IS DISTINCT FROM 'staff' OR author IS DISTINCT FROM expected_author) THEN
        RAISE EXCEPTION 'Series audit context does not match the author' USING ERRCODE = '23514';
    END IF;

    INSERT INTO public.change_audit_entries(entity_type, entity_id, actor_type, author_staff_id,
        system_actor, command_id, operation, changed_fields)
    VALUES ('appointment', series, actor, author, system_actor_name, command, action, fields);
    RETURN NEW;
END;
$$;

CREATE TRIGGER audit_calendar_series_plan
    AFTER UPDATE OF weekly_hours, staff_id, room_id ON public.calendar_series
    FOR EACH ROW WHEN ((OLD.weekly_hours, OLD.staff_id, OLD.room_id)
        IS DISTINCT FROM (NEW.weekly_hours, NEW.staff_id, NEW.room_id))
    EXECUTE FUNCTION public.audit_calendar_series_change();
