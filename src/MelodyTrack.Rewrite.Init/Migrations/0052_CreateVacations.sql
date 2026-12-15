CREATE TABLE public.vacations (
    id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'::uuid),
    subject_type text NOT NULL CHECK (subject_type IN ('client', 'staff')),
    client_id uuid REFERENCES public.clients(id) ON DELETE RESTRICT,
    staff_id uuid REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    comment text,
    request_id uuid,
    is_deleted boolean NOT NULL DEFAULT false,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (ends_at > starts_at),
    CHECK ((subject_type = 'client' AND client_id IS NOT NULL AND staff_id IS NULL)
        OR (subject_type = 'staff' AND staff_id IS NOT NULL AND client_id IS NULL))
);

CREATE INDEX ix_vacations_client_period ON public.vacations(client_id, starts_at, ends_at)
    WHERE subject_type = 'client' AND NOT is_deleted;
CREATE INDEX ix_vacations_staff_period ON public.vacations(staff_id, starts_at, ends_at)
    WHERE subject_type = 'staff' AND NOT is_deleted;

CREATE TABLE public.vacation_requests (
    id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'::uuid),
    staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    target_vacation_id uuid REFERENCES public.vacations(id) ON DELETE RESTRICT,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    comment text NOT NULL,
    decision_comment text,
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected', 'withdrawn')),
    deletes_target boolean NOT NULL DEFAULT false,
    result_vacation_id uuid REFERENCES public.vacations(id) ON DELETE RESTRICT,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (ends_at > starts_at),
    CHECK (NOT deletes_target OR target_vacation_id IS NOT NULL),
    CHECK ((state = 'approved') = (result_vacation_id IS NOT NULL))
);

CREATE INDEX ix_vacation_requests_staff ON public.vacation_requests(staff_id, created_at DESC, id DESC);
CREATE INDEX ix_vacation_requests_pending ON public.vacation_requests(created_at, id) WHERE state = 'pending';

ALTER TABLE public.vacations ADD CONSTRAINT fk_vacations_request
    FOREIGN KEY (request_id) REFERENCES public.vacation_requests(id) ON DELETE RESTRICT;

CREATE TABLE public.vacation_commands (
    command_id uuid PRIMARY KEY CHECK (command_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    operation text NOT NULL,
    target_id uuid NOT NULL,
    fingerprint bytea NOT NULL CHECK (octet_length(fingerprint) = 32),
    applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE public.vacation_history (
    sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    command_id uuid NOT NULL REFERENCES public.vacation_commands(command_id) ON DELETE RESTRICT,
    actor_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    vacation_id uuid REFERENCES public.vacations(id) ON DELETE RESTRICT,
    request_id uuid REFERENCES public.vacation_requests(id) ON DELETE RESTRICT,
    action text NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    before_starts_at timestamptz,
    before_ends_at timestamptz,
    after_starts_at timestamptz,
    after_ends_at timestamptz,
    comment text,
    decision_comment text,
    CHECK (vacation_id IS NOT NULL OR request_id IS NOT NULL),
    CHECK ((before_starts_at IS NULL) = (before_ends_at IS NULL)),
    CHECK ((after_starts_at IS NULL) = (after_ends_at IS NULL)),
    CHECK (before_ends_at IS NULL OR before_ends_at > before_starts_at),
    CHECK (after_ends_at IS NULL OR after_ends_at > after_starts_at)
);

CREATE INDEX ix_vacation_history_vacation ON public.vacation_history(vacation_id, sequence)
    WHERE vacation_id IS NOT NULL;
CREATE INDEX ix_vacation_history_request ON public.vacation_history(request_id, sequence)
    WHERE request_id IS NOT NULL;

CREATE FUNCTION public.reject_vacation_history_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Vacation history is append-only' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER trg_vacation_history_immutable
    BEFORE UPDATE OR DELETE ON public.vacation_history
    FOR EACH ROW EXECUTE FUNCTION public.reject_vacation_history_mutation();

CREATE FUNCTION public.reject_vacation_command_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Vacation command receipts are immutable' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER trg_vacation_commands_immutable
    BEFORE UPDATE OR DELETE ON public.vacation_commands
    FOR EACH ROW EXECUTE FUNCTION public.reject_vacation_command_mutation();
