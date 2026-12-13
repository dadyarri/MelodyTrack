CREATE TABLE public.calendar_deletions (
    meeting_id uuid PRIMARY KEY REFERENCES public.calendar_meetings(id) ON DELETE RESTRICT,
    command_id uuid NOT NULL UNIQUE CHECK (command_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TRIGGER protect_calendar_deletions
    BEFORE UPDATE OR DELETE ON public.calendar_deletions
    FOR EACH ROW EXECUTE FUNCTION public.protect_calendar_audit_entries();

CREATE VIEW public.calendar_visible_meetings AS
SELECT meeting.*
FROM public.calendar_meetings meeting
WHERE NOT EXISTS (
    SELECT 1 FROM public.calendar_deletions deletion WHERE deletion.meeting_id=meeting.id
);
