ALTER TABLE public.contact_kinds
    ADD COLUMN conversion text NOT NULL DEFAULT 'link';

UPDATE public.contact_kinds
SET conversion = format::text;

ALTER TABLE public.contact_kinds
    ALTER COLUMN conversion DROP DEFAULT,
    ADD CONSTRAINT ck_contact_kinds_conversion CHECK (
        conversion IN ('phone', 'email', 'link', 'telegram', 'vk', 'whatsapp', 'instagram', 'viber')
        AND CASE format
            WHEN 'phone' THEN conversion IN ('phone', 'telegram', 'whatsapp', 'viber')
            WHEN 'email' THEN conversion = 'email'
            WHEN 'link' THEN conversion IN ('link', 'telegram', 'vk', 'whatsapp', 'instagram', 'viber')
        END
    );

-- Imported Telegram/VK fields have known semantics. Other existing types keep
-- the format-based backfill, including their selected icon and archive state.
UPDATE public.contact_kinds kind
SET conversion = CASE mapping.source_field WHEN 'Telegram' THEN 'telegram' WHEN 'Vk' THEN 'vk' END
FROM public.import_contact_kinds mapping
WHERE mapping.kind_id = kind.id
  AND mapping.source_field IN ('Telegram', 'Vk')
  AND kind.format = 'link';

DO $$
DECLARE
    seed record;
    target_id uuid;
    candidates integer;
BEGIN
    FOR seed IN
        SELECT * FROM (VALUES
            ('Phone', 'Телефон', 'phone', 'phone', 'phone', '00000000-0000-7000-8000-000000000025'::uuid),
            ('Email', 'Email', 'email', 'mail', 'email', '00000000-0000-7000-8000-000000000026'::uuid),
            ('Telegram', 'Telegram', 'link', 'telegram', 'telegram', '00000000-0000-7000-8000-000000000027'::uuid),
            ('Vk', 'VK', 'link', 'vk', 'vk', '00000000-0000-7000-8000-000000000028'::uuid),
            (NULL, 'WhatsApp', 'phone', 'whatsapp', 'whatsapp', '00000000-0000-7000-8000-000000000029'::uuid),
            (NULL, 'Instagram', 'link', 'instagram', 'instagram', '00000000-0000-7000-8000-000000000030'::uuid),
            (NULL, 'Viber', 'phone', 'viber', 'viber', '00000000-0000-7000-8000-000000000031'::uuid),
            (NULL, 'Ссылка', 'link', 'link', 'link', '00000000-0000-7000-8000-000000000032'::uuid)
        ) AS defaults(source_field, name, format, icon, conversion, stable_id)
    LOOP
        target_id := NULL;

        IF seed.source_field IS NOT NULL THEN
            SELECT kind_id INTO target_id
            FROM public.import_contact_kinds
            WHERE source_field = seed.source_field;
        END IF;

        IF target_id IS NULL THEN
            SELECT count(*), (array_agg(kind.id ORDER BY kind.id))[1] INTO candidates, target_id
            FROM public.contact_kinds kind
            WHERE lower(btrim(kind.name)) = lower(seed.name)
              AND kind.format::text = seed.format
              AND NOT EXISTS (
                  SELECT 1 FROM public.import_contact_kinds mapping WHERE mapping.kind_id = kind.id
              );
            IF candidates <> 1 THEN
                target_id := seed.stable_id;
            ELSE
                UPDATE public.contact_kinds SET conversion = seed.conversion WHERE id = target_id;
            END IF;
        END IF;

        INSERT INTO public.contact_kinds(id, name, format, icon, conversion)
        VALUES (target_id, seed.name, seed.format::public.contact_format, seed.icon, seed.conversion)
        ON CONFLICT (id) DO NOTHING;

    END LOOP;
END;
$$;
