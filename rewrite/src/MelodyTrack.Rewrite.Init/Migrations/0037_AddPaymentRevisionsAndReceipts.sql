ALTER TABLE public.payments
    ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    ADD COLUMN is_deleted boolean NOT NULL DEFAULT false;

CREATE FUNCTION public.increment_payment_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.client_id IS DISTINCT FROM OLD.client_id OR NEW.service_id IS DISTINCT FROM OLD.service_id
       OR NEW.quantity IS DISTINCT FROM OLD.quantity OR NEW.unit_price IS DISTINCT FROM OLD.unit_price
       OR NEW.amount IS DISTINCT FROM OLD.amount OR NEW.paid_at IS DISTINCT FROM OLD.paid_at
       OR NEW.protected_comment IS DISTINCT FROM OLD.protected_comment OR NEW.is_deleted IS DISTINCT FROM OLD.is_deleted THEN
        NEW.version := OLD.version + 1;
    ELSE
        NEW.version := OLD.version;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER increment_payment_version
    BEFORE UPDATE ON public.payments
    FOR EACH ROW EXECUTE FUNCTION public.increment_payment_version();

INSERT INTO public.role_permission_policy(role, permission, allowed, data_scope, time_scope)
SELECT role, 'payment_delete', false, 'available', 'any'
FROM unnest(ARRAY['administrator', 'teacher']::public.staff_access_role[]) role;

ALTER TABLE public.role_permission_policy
    ADD CONSTRAINT role_payment_delete_denied CHECK (permission <> 'payment_delete' OR NOT allowed);

CREATE TABLE public.payment_create_receipts (
    payment_id uuid PRIMARY KEY REFERENCES public.payments(id) ON DELETE RESTRICT,
    client_id uuid NOT NULL,
    author_staff_id uuid NOT NULL,
    service_id uuid NOT NULL,
    quantity integer NOT NULL CHECK (quantity > 0),
    unit_price numeric NOT NULL CHECK (unit_price >= 0 AND unit_price = trunc(unit_price, 2)),
    amount numeric NOT NULL CHECK (amount >= 0 AND amount = trunc(amount, 2)),
    paid_at timestamptz NOT NULL,
    protected_comment text,
    protected_request_fingerprint text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (amount = unit_price * quantity)
);

INSERT INTO public.payment_create_receipts(payment_id, client_id, author_staff_id, service_id, quantity,
    unit_price, amount, paid_at, protected_comment, protected_request_fingerprint)
SELECT id, client_id, author_staff_id, service_id, quantity, unit_price, amount, paid_at,
    protected_comment, protected_request_fingerprint
FROM public.payments
WHERE quantity IS NOT NULL AND unit_price IS NOT NULL AND protected_request_fingerprint IS NOT NULL;

CREATE FUNCTION public.keep_payment_create_receipt_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'payment_create_receipt_immutable',
        MESSAGE = 'Payment create receipts are immutable.';
END;
$$;

CREATE TRIGGER keep_payment_create_receipt_immutable
    BEFORE UPDATE OR DELETE ON public.payment_create_receipts
    FOR EACH ROW EXECUTE FUNCTION public.keep_payment_create_receipt_immutable();

CREATE TABLE public.payment_audit_markers (
    entry_id uuid PRIMARY KEY,
    payment_id uuid NOT NULL REFERENCES public.payments(id) ON DELETE RESTRICT,
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    operation text NOT NULL CHECK (operation IN ('payment.corrected', 'payment.deleted')),
    changed_fields text[] NOT NULL,
    before_client_id uuid,
    after_client_id uuid,
    before_service_id uuid,
    after_service_id uuid,
    before_quantity integer,
    after_quantity integer,
    before_unit_price numeric,
    after_unit_price numeric,
    before_amount numeric,
    after_amount numeric,
    before_paid_at timestamptz,
    after_paid_at timestamptz,
    occurred_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE FUNCTION public.keep_payment_audit_marker_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'payment_audit_immutable',
        MESSAGE = 'Payment audit markers are immutable.';
END;
$$;

CREATE TRIGGER keep_payment_audit_immutable
    BEFORE UPDATE OR DELETE ON public.payment_audit_markers
    FOR EACH ROW EXECUTE FUNCTION public.keep_payment_audit_marker_immutable();

CREATE VIEW public.payment_audit_marker_view AS
SELECT entry_id, payment_id, author_staff_id, operation, changed_fields, before_client_id, after_client_id,
    before_service_id, after_service_id, before_quantity, after_quantity, before_unit_price, after_unit_price,
    before_amount, after_amount, before_paid_at, after_paid_at, occurred_at
FROM public.payment_audit_markers;

CREATE TABLE public.payment_mutation_receipts (
    command_id uuid PRIMARY KEY,
    payment_id uuid NOT NULL REFERENCES public.payments(id) ON DELETE RESTRICT,
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    operation text NOT NULL CHECK (operation IN ('correct', 'delete')),
    request_hash text NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    client_id uuid NOT NULL,
    service_id uuid NOT NULL,
    quantity integer,
    unit_price numeric,
    amount numeric NOT NULL,
    paid_at timestamptz NOT NULL,
    before_paid_at timestamptz NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE FUNCTION public.keep_payment_mutation_receipt_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'payment_mutation_receipt_immutable',
        MESSAGE = 'Payment mutation receipts are immutable.';
END;
$$;

CREATE TRIGGER keep_payment_mutation_receipt_immutable
    BEFORE UPDATE OR DELETE ON public.payment_mutation_receipts
    FOR EACH ROW EXECUTE FUNCTION public.keep_payment_mutation_receipt_immutable();
