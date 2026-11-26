CREATE TABLE public.services (
    id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'::uuid),
    name text NOT NULL CHECK (length(btrim(name)) > 0),
    public_name text CHECK (public_name IS NULL OR length(btrim(public_name)) > 0),
    duration_minutes smallint NOT NULL CHECK (duration_minutes IN (30, 45, 60, 90, 120)),
    is_consultation boolean NOT NULL,
    is_archived boolean NOT NULL DEFAULT false,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0)
);

CREATE TABLE public.service_prices (
    service_id uuid NOT NULL REFERENCES public.services(id) ON DELETE RESTRICT,
    effective_from timestamptz NOT NULL,
    amount numeric NOT NULL CHECK (amount >= 0 AND amount = trunc(amount, 2)),
    PRIMARY KEY (service_id, effective_from)
);

CREATE TABLE public.service_catalogue_commands (
    command_id uuid PRIMARY KEY CHECK (command_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    operation text NOT NULL CHECK (operation IN ('create', 'metadata', 'price')),
    target_id uuid NOT NULL,
    request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint) = 32),
    occurred_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX ix_service_prices_effective ON public.service_prices(service_id, effective_from DESC);
