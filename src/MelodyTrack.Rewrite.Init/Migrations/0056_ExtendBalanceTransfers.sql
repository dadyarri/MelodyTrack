ALTER TABLE public.balance_transfers
    ADD COLUMN target_client_id uuid REFERENCES public.clients(id) ON DELETE RESTRICT,
    ADD COLUMN custom_amount numeric(14,2);

DROP TRIGGER keep_balance_transfer_immutable ON public.balance_transfers;

UPDATE public.balance_transfers SET target_client_id = client_id;

DO $$
DECLARE
    constraint_name text;
BEGIN
    FOR constraint_name IN
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'public.balance_transfers'::regclass AND contype = 'c'
          AND (
              pg_get_constraintdef(oid) LIKE '%source_service_id%target_service_id%'
              OR (
                  SELECT attnum FROM pg_attribute
                  WHERE attrelid = 'public.balance_transfers'::regclass AND attname = 'amount'
              ) = ANY(conkey)
          )
    LOOP
        EXECUTE format('ALTER TABLE public.balance_transfers DROP CONSTRAINT %I', constraint_name);
    END LOOP;
END;
$$;

ALTER TABLE public.balance_transfers
    ALTER COLUMN target_client_id SET NOT NULL,
    ALTER COLUMN quantity DROP NOT NULL,
    ALTER COLUMN unit_price DROP NOT NULL,
    ADD CONSTRAINT balance_transfers_terms_check CHECK (
        (quantity IS NOT NULL AND quantity > 0 AND unit_price IS NOT NULL AND unit_price > 0
            AND custom_amount IS NULL AND amount = quantity * unit_price)
        OR
        (quantity IS NULL AND unit_price IS NULL AND custom_amount IS NOT NULL
            AND custom_amount > 0 AND amount = custom_amount)
    ),
    ADD CONSTRAINT balance_transfers_distinct_endpoints_check CHECK (
        client_id <> target_client_id OR source_service_id <> target_service_id
    );

CREATE INDEX ix_balance_transfers_target_client_time
    ON public.balance_transfers(target_client_id, transferred_at DESC, id DESC);

CREATE TRIGGER keep_balance_transfer_immutable
    BEFORE UPDATE OR DELETE ON public.balance_transfers
    FOR EACH ROW EXECUTE FUNCTION public.keep_balance_transfer_immutable();
