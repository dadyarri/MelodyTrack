ALTER TABLE public.import_id_map
    DROP CONSTRAINT import_id_map_source_table_check;

ALTER TABLE public.import_id_map
    ADD CONSTRAINT import_id_map_source_table_check CHECK (
        source_table IN ('ClientSources', 'Clients', 'ClientContacts', 'ExpenseCategories', 'Services', 'ServicePriceHistory', 'Payments')
    );

CREATE TABLE public.imported_payments (
    id uuid PRIMARY KEY REFERENCES public.import_id_map(target_id) ON DELETE RESTRICT,
    client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
    service_id uuid REFERENCES public.services(id) ON DELETE RESTRICT,
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    amount numeric NOT NULL CHECK (amount >= 0 AND amount = trunc(amount, 2)),
    paid_at timestamptz NOT NULL,
    imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    protected_comment text NOT NULL
);

CREATE INDEX ix_imported_payments_client_paid_at_id
    ON public.imported_payments(client_id, paid_at DESC, id DESC);
