ALTER TABLE public.import_id_map
    DROP CONSTRAINT import_id_map_source_table_check;

ALTER TABLE public.import_id_map
    ADD CONSTRAINT import_id_map_source_table_check CHECK (
        source_table IN ('ClientSources', 'Clients', 'ClientContacts', 'ExpenseCategories', 'Services', 'ServicePriceHistory')
    );

CREATE TABLE public.service_import_provenance (
    service_id uuid PRIMARY KEY REFERENCES public.services(id) ON DELETE RESTRICT,
    description varchar(200)
);

CREATE TABLE public.service_price_import_provenance (
    import_mapping_id uuid PRIMARY KEY REFERENCES public.import_id_map(target_id) ON DELETE RESTRICT,
    service_id uuid NOT NULL,
    effective_from timestamptz NOT NULL,
    UNIQUE (service_id, effective_from),
    FOREIGN KEY (service_id, effective_from)
        REFERENCES public.service_prices(service_id, effective_from) ON DELETE RESTRICT
);
