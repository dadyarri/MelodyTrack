CREATE OR REPLACE FUNCTION public.validate_calendar_participants() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE meeting uuid;
DECLARE participant_count integer;
BEGIN
    -- Each trigger relation has a different record shape. Separate statements
    -- avoid resolving fields absent from that relation's NEW/OLD record.
    IF TG_TABLE_NAME = 'calendar_meetings' THEN
        meeting := NEW.id;
    ELSIF TG_OP = 'DELETE' THEN
        meeting := OLD.meeting_id;
    ELSE
        meeting := NEW.meeting_id;
    END IF;
    SELECT count(*) INTO participant_count FROM public.calendar_meeting_participants WHERE meeting_id=meeting;
    IF participant_count NOT BETWEEN 1 AND 2 THEN
        RAISE EXCEPTION 'Calendar meeting requires one or two participants' USING ERRCODE='23514', CONSTRAINT='calendar_participant_count';
    END IF;
    RETURN NULL;
END; $$;
