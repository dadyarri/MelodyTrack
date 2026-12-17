CREATE OR REPLACE FUNCTION public.validate_calendar_series_occurrence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    series uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.series_id ELSE NEW.series_id END;
    number bigint := CASE WHEN TG_OP = 'DELETE' THEN OLD.series_sequence_number ELSE NEW.series_sequence_number END;
    has_meeting boolean;
    has_skip boolean;
    has_active_participant boolean;
    conflict_resolution text;
BEGIN
    IF series IS NULL THEN RETURN NULL; END IF;
    SELECT EXISTS (SELECT 1 FROM public.calendar_meetings
        WHERE series_id = series AND series_sequence_number = number),
        EXISTS (SELECT 1 FROM public.calendar_series_skips
        WHERE series_id = series AND series_sequence_number = number),
        EXISTS (SELECT 1 FROM public.calendar_meetings m
            JOIN public.calendar_meeting_participants p ON p.meeting_id=m.id
            WHERE m.series_id=series AND m.series_sequence_number=number AND p.status<>'cancelled'),
        (SELECT resolution FROM public.calendar_series_conflicts
        WHERE series_id = series AND series_sequence_number = number)
    INTO has_meeting, has_skip, has_active_participant, conflict_resolution;

    IF (has_skip AND has_active_participant)
        OR (conflict_resolution IN ('pending','expired') AND (has_meeting OR has_skip))
        OR (conflict_resolution = 'created' AND NOT has_meeting)
        OR (conflict_resolution = 'skipped' AND NOT has_skip) THEN
        RAISE EXCEPTION 'Invalid combination of series occurrence facts'
            USING ERRCODE = '23514', CONSTRAINT = 'calendar_series_occurrence_facts';
    END IF;
    RETURN NULL;
END; $$;
