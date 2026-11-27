SELECT pg_advisory_xact_lock(5572151795415338320);

ALTER TABLE public.payments
    ALTER COLUMN quantity DROP NOT NULL,
    ALTER COLUMN unit_price DROP NOT NULL,
    ALTER COLUMN protected_request_fingerprint DROP NOT NULL,
    ADD CONSTRAINT payments_conditions_pair CHECK ((quantity IS NULL) = (unit_price IS NULL));

CREATE INDEX ix_payments_client_paid_at_id
    ON public.payments(client_id, paid_at DESC, id DESC);

DROP TABLE public.imported_payments;
DELETE FROM public.import_id_map WHERE source_table = 'Payments';
