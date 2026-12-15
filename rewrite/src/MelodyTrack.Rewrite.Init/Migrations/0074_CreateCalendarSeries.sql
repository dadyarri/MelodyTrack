CREATE TABLE public.calendar_series (
    id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'::uuid),
    client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
    second_client_id uuid REFERENCES public.clients(id) ON DELETE RESTRICT,
    service_id uuid NOT NULL REFERENCES public.services(id) ON DELETE RESTRICT,
    duration_minutes smallint NOT NULL CHECK (duration_minutes BETWEEN 5 AND 775 AND duration_minutes % 5 = 0),
    staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    room_id uuid REFERENCES public.rooms(id) ON DELETE RESTRICT,
    starts_on date NOT NULL,
    ends_on date CHECK (ends_on >= starts_on),
    target_count integer CHECK (target_count > 0),
    terminated_from date,
    next_date date CHECK (next_date >= starts_on),
    next_sequence_number bigint NOT NULL DEFAULT 1 CHECK (next_sequence_number > 0),
    -- Monday through Sunday, -1 for an unselected day, otherwise a Moscow start hour.
    weekly_hours smallint[] NOT NULL,
    CHECK (second_client_id <> client_id),
    CHECK (num_nonnulls(ends_on, target_count) <= 1),
    CONSTRAINT calendar_series_terms_key UNIQUE (id, service_id, duration_minutes),
    CHECK (cardinality(weekly_hours) = 7 AND array_dims(weekly_hours) = '[1:7]'
        AND array_position(weekly_hours, NULL) IS NULL
        AND weekly_hours <@ ARRAY[-1,0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23]::smallint[]
        AND weekly_hours <> ARRAY[-1,-1,-1,-1,-1,-1,-1]::smallint[])
);

ALTER TABLE public.calendar_meetings
    ADD COLUMN series_id uuid,
    ADD COLUMN series_sequence_number bigint,
    ADD COLUMN series_overrides text[] NOT NULL DEFAULT '{}',
    ADD CONSTRAINT calendar_meetings_series_number_key UNIQUE (series_id, series_sequence_number),
    ADD CONSTRAINT calendar_meetings_series_terms_fkey FOREIGN KEY (series_id, service_id, duration_minutes)
        REFERENCES public.calendar_series(id, service_id, duration_minutes) ON DELETE RESTRICT,
    ADD CONSTRAINT calendar_meetings_series_membership_check CHECK (
        (series_id IS NULL AND series_sequence_number IS NULL AND cardinality(series_overrides) = 0)
        OR (series_id IS NOT NULL AND series_sequence_number IS NOT NULL AND series_sequence_number > 0)),
    ADD CONSTRAINT calendar_meetings_series_overrides_check CHECK (
        cardinality(series_overrides) <= 3
        AND (cardinality(series_overrides) = 0 OR (
            array_ndims(series_overrides) = 1
            AND cardinality(series_overrides) = num_nonnulls(
                array_position(series_overrides, 'start_time'),
                array_position(series_overrides, 'staff'),
                array_position(series_overrides, 'room')))));

CREATE TABLE public.calendar_series_skips (
    series_id uuid NOT NULL REFERENCES public.calendar_series(id) ON DELETE RESTRICT,
    series_sequence_number bigint NOT NULL CHECK (series_sequence_number > 0),
    starts_at timestamptz NOT NULL,
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    protected_reason text,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (series_id, series_sequence_number)
);

CREATE TABLE public.calendar_series_conflicts (
    series_id uuid NOT NULL REFERENCES public.calendar_series(id) ON DELETE RESTRICT,
    series_sequence_number bigint NOT NULL CHECK (series_sequence_number > 0),
    desired_start timestamptz NOT NULL,
    desired_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    desired_room_id uuid REFERENCES public.rooms(id) ON DELETE RESTRICT,
    detected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    resolution text NOT NULL DEFAULT 'pending' CHECK (resolution IN ('pending','created','skipped','expired')),
    resolved_at timestamptz,
    resolved_by_staff_id uuid REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    PRIMARY KEY (series_id, series_sequence_number),
    CHECK ((resolved_at IS NOT NULL) = (resolution <> 'pending')),
    CHECK ((resolved_by_staff_id IS NOT NULL) = (resolution IN ('created','skipped')))
);

CREATE FUNCTION public.protect_calendar_series_terms() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (OLD.id, OLD.client_id, OLD.second_client_id, OLD.service_id, OLD.duration_minutes, OLD.starts_on)
        IS DISTINCT FROM
        (NEW.id, NEW.client_id, NEW.second_client_id, NEW.service_id, NEW.duration_minutes, NEW.starts_on) THEN
        RAISE EXCEPTION 'Calendar series identity and booking terms are immutable'
            USING ERRCODE = '23514', CONSTRAINT = 'calendar_series_terms_immutable';
    END IF;
    RETURN NEW;
END; $$;

CREATE TRIGGER calendar_series_terms_immutable
    BEFORE UPDATE OF id, client_id, second_client_id, service_id, duration_minutes, starts_on
    ON public.calendar_series FOR EACH ROW EXECUTE FUNCTION public.protect_calendar_series_terms();

CREATE FUNCTION public.lock_calendar_series_occurrence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    series uuid;
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.series_id IS NOT NULL
        AND (OLD.series_id, OLD.series_sequence_number) IS DISTINCT FROM (NEW.series_id, NEW.series_sequence_number) THEN
        RAISE EXCEPTION 'Series occurrence identity is immutable'
            USING ERRCODE = '23514', CONSTRAINT = 'calendar_series_occurrence_identity';
    END IF;
    series := CASE WHEN TG_OP = 'DELETE' THEN OLD.series_id ELSE NEW.series_id END;
    IF series IS NOT NULL THEN
        -- A row version change also prevents stale-snapshot writers at higher isolation levels.
        UPDATE public.calendar_series SET next_sequence_number = next_sequence_number WHERE id = series;
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END; $$;

CREATE FUNCTION public.validate_calendar_series_occurrence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    series uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.series_id ELSE NEW.series_id END;
    number bigint := CASE WHEN TG_OP = 'DELETE' THEN OLD.series_sequence_number ELSE NEW.series_sequence_number END;
    has_meeting boolean;
    has_skip boolean;
    conflict_resolution text;
BEGIN
    IF series IS NULL THEN RETURN NULL; END IF;
    SELECT EXISTS (SELECT 1 FROM public.calendar_meetings
        WHERE series_id = series AND series_sequence_number = number),
        EXISTS (SELECT 1 FROM public.calendar_series_skips
        WHERE series_id = series AND series_sequence_number = number),
        (SELECT resolution FROM public.calendar_series_conflicts
        WHERE series_id = series AND series_sequence_number = number)
    INTO has_meeting, has_skip, conflict_resolution;

    IF (has_meeting AND has_skip)
        OR (conflict_resolution IN ('pending','expired') AND (has_meeting OR has_skip))
        OR (conflict_resolution = 'created' AND NOT has_meeting)
        OR (conflict_resolution = 'skipped' AND NOT has_skip) THEN
        RAISE EXCEPTION 'Invalid combination of series occurrence facts'
            USING ERRCODE = '23514', CONSTRAINT = 'calendar_series_occurrence_facts';
    END IF;
    RETURN NULL;
END; $$;

CREATE TRIGGER lock_calendar_series_meeting
    BEFORE INSERT OR UPDATE OF series_id, series_sequence_number OR DELETE ON public.calendar_meetings
    FOR EACH ROW EXECUTE FUNCTION public.lock_calendar_series_occurrence();
CREATE TRIGGER lock_calendar_series_skip
    BEFORE INSERT OR UPDATE OR DELETE ON public.calendar_series_skips
    FOR EACH ROW EXECUTE FUNCTION public.lock_calendar_series_occurrence();
CREATE TRIGGER lock_calendar_series_conflict
    BEFORE INSERT OR UPDATE OR DELETE ON public.calendar_series_conflicts
    FOR EACH ROW EXECUTE FUNCTION public.lock_calendar_series_occurrence();

CREATE CONSTRAINT TRIGGER validate_calendar_series_meeting
    AFTER INSERT OR UPDATE OF series_id, series_sequence_number OR DELETE ON public.calendar_meetings
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_calendar_series_occurrence();
CREATE CONSTRAINT TRIGGER validate_calendar_series_skip
    AFTER INSERT OR UPDATE OR DELETE ON public.calendar_series_skips
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_calendar_series_occurrence();
CREATE CONSTRAINT TRIGGER validate_calendar_series_conflict
    AFTER INSERT OR UPDATE OR DELETE ON public.calendar_series_conflicts
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_calendar_series_occurrence();
