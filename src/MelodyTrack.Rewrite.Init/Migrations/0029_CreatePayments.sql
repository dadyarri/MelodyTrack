CREATE TABLE public.payments (
    id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'::uuid),
    client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
    service_id uuid NOT NULL REFERENCES public.services(id) ON DELETE RESTRICT,
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    quantity integer NOT NULL CHECK (quantity > 0),
    unit_price numeric NOT NULL CHECK (unit_price >= 0 AND unit_price = trunc(unit_price, 2)),
    amount numeric NOT NULL CHECK (amount >= 0 AND amount = trunc(amount, 2)),
    paid_at timestamptz NOT NULL,
    recorded_at timestamptz NOT NULL,
    protected_comment text,
    protected_request_fingerprint text NOT NULL,
    CHECK (amount = unit_price * quantity)
);

CREATE INDEX ix_payments_client_service_date
    ON public.payments(client_id, service_id, paid_at, id);

CREATE FUNCTION public.keep_payment_audit_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.author_staff_id IS DISTINCT FROM OLD.author_staff_id OR NEW.recorded_at IS DISTINCT FROM OLD.recorded_at THEN
        RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'payments_audit_immutable',
            MESSAGE = 'Payment author and recording time are immutable.';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER keep_payment_audit_immutable
    BEFORE UPDATE OF author_staff_id, recorded_at ON public.payments
    FOR EACH ROW EXECUTE FUNCTION public.keep_payment_audit_immutable();
