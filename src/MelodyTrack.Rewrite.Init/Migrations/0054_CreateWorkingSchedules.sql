-- D-604: administrators and teachers may prepare only their own schedule.
-- Personal overrides are intentionally preserved.
UPDATE public.role_permission_policy
SET allowed = true, data_scope = 'own', time_scope = 'any'
WHERE role IN ('administrator', 'teacher') AND permission = 'working_schedule_prepare';

CREATE TABLE public.working_schedules (
    staff_id uuid PRIMARY KEY REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    schedule jsonb NOT NULL CHECK (jsonb_typeof(schedule) = 'object'),
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE public.working_schedule_requests (
    id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'::uuid),
    staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    schedule jsonb NOT NULL CHECK (jsonb_typeof(schedule) = 'object'),
    comment text NOT NULL,
    decision_comment text,
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected', 'withdrawn')),
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX ux_working_schedule_requests_pending_staff
    ON public.working_schedule_requests(staff_id) WHERE state = 'pending';
CREATE INDEX ix_working_schedule_requests_staff
    ON public.working_schedule_requests(staff_id, created_at DESC, id DESC);
CREATE INDEX ix_working_schedule_requests_pending
    ON public.working_schedule_requests(created_at, id) WHERE state = 'pending';

CREATE TABLE public.working_schedule_commands (
    command_id uuid PRIMARY KEY CHECK (command_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    operation text NOT NULL,
    target_id uuid NOT NULL,
    fingerprint bytea NOT NULL CHECK (octet_length(fingerprint) = 32),
    applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE public.working_schedule_history (
    sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    command_id uuid NOT NULL REFERENCES public.working_schedule_commands(command_id) ON DELETE RESTRICT,
    actor_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    request_id uuid REFERENCES public.working_schedule_requests(id) ON DELETE RESTRICT,
    action text NOT NULL CHECK (action IN ('request_created', 'request_edited', 'request_withdrawn', 'request_rejected')),
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    before_schedule jsonb,
    after_schedule jsonb,
    comment text,
    decision_comment text,
    CHECK (before_schedule IS NULL OR jsonb_typeof(before_schedule) = 'object'),
    CHECK (after_schedule IS NULL OR jsonb_typeof(after_schedule) = 'object')
);
CREATE INDEX ix_working_schedule_history_staff ON public.working_schedule_history(staff_id, sequence);
CREATE INDEX ix_working_schedule_history_request ON public.working_schedule_history(request_id, sequence)
    WHERE request_id IS NOT NULL;

CREATE FUNCTION public.reject_working_schedule_history_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Working schedule history is append-only' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER trg_working_schedule_history_immutable
    BEFORE UPDATE OR DELETE ON public.working_schedule_history
    FOR EACH ROW EXECUTE FUNCTION public.reject_working_schedule_history_mutation();
CREATE FUNCTION public.reject_working_schedule_command_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Working schedule command receipts are immutable' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER trg_working_schedule_commands_immutable
    BEFORE UPDATE OR DELETE ON public.working_schedule_commands
    FOR EACH ROW EXECUTE FUNCTION public.reject_working_schedule_command_mutation();
