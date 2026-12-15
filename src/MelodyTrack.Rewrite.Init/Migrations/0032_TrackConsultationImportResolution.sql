ALTER TABLE public.service_import_provenance
    ADD COLUMN consultation_zero_effective_from timestamptz,
    ADD CONSTRAINT service_import_consultation_zero_price_fk
        FOREIGN KEY (service_id, consultation_zero_effective_from)
        REFERENCES public.service_prices(service_id, effective_from) ON DELETE RESTRICT;
