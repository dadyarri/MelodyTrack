INSERT INTO public.role_permission_policy(role, permission, allowed, data_scope, time_scope)
VALUES ('administrator', 'balance_transfer', true, 'available', 'any'),
       ('teacher', 'balance_transfer', false, 'available', 'any');

CREATE TABLE public.balance_transfers (
    id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'::uuid),
    client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
    source_service_id uuid NOT NULL REFERENCES public.services(id) ON DELETE RESTRICT,
    target_service_id uuid NOT NULL REFERENCES public.services(id) ON DELETE RESTRICT,
    quantity integer NOT NULL CHECK (quantity > 0),
    unit_price numeric(12,2) NOT NULL CHECK (unit_price > 0),
    amount numeric(14,2) NOT NULL CHECK (amount > 0 AND amount = quantity * unit_price),
    transferred_at timestamptz NOT NULL,
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    protected_comment text,
    protected_request_fingerprint text NOT NULL,
    CHECK (source_service_id <> target_service_id)
);

CREATE INDEX ix_balance_transfers_client_time
    ON public.balance_transfers(client_id, transferred_at DESC, id DESC);

CREATE FUNCTION public.keep_balance_transfer_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'balance_transfer_immutable',
        MESSAGE = 'Balance transfers are immutable.';
END;
$$;

CREATE TRIGGER keep_balance_transfer_immutable
    BEFORE UPDATE OR DELETE ON public.balance_transfers
    FOR EACH ROW EXECUTE FUNCTION public.keep_balance_transfer_immutable();
