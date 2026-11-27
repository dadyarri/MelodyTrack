SELECT pg_advisory_xact_lock(5572151795415338320);

ALTER TABLE public.import_id_map
    DROP CONSTRAINT import_id_map_source_table_check,
    ADD CONSTRAINT import_id_map_source_table_check CHECK (
        source_table IN ('ClientSources', 'Clients', 'ClientContacts', 'ExpenseCategories',
            'Services', 'ServicePriceHistory', 'Payments', 'ContactKinds')
    ),
    ADD CONSTRAINT import_id_map_contact_kind_key CHECK (
        source_table <> 'ContactKinds' OR (
            source_id = decode(repeat('00', 16), 'hex')
            AND part IN ('Phone', 'Email', 'Telegram', 'Vk')
        )
    ),
    ADD COLUMN contact_kind_id uuid GENERATED ALWAYS AS (
        CASE WHEN source_table = 'ContactKinds' THEN target_id END
    ) STORED REFERENCES public.contact_kinds(id) ON DELETE RESTRICT;

INSERT INTO public.import_id_map(source_table, source_id, part, target_id)
SELECT 'ContactKinds', decode(repeat('00', 16), 'hex'), source_field, kind_id
FROM public.import_contact_kinds;

DROP TABLE public.import_contact_kinds;
