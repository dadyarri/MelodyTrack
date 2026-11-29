ALTER TABLE public.contact_kinds
    DROP CONSTRAINT ck_contact_kinds_conversion,
    ADD CONSTRAINT ck_contact_kinds_conversion CHECK (
        conversion IN ('phone', 'email', 'link', 'telegram', 'vk', 'whatsapp', 'instagram', 'viber', 'max')
        AND CASE format
            WHEN 'phone' THEN conversion IN ('phone', 'telegram', 'whatsapp', 'viber')
            WHEN 'email' THEN conversion = 'email'
            WHEN 'link' THEN conversion IN ('link', 'telegram', 'vk', 'whatsapp', 'instagram', 'viber', 'max')
        END
    );

UPDATE public.contact_kinds
SET conversion = 'max'
WHERE id = '00000000-0000-7000-8000-000000000033'::uuid
    AND lower(btrim(name)) = 'max'
    AND format = 'link'
    AND conversion = 'link';
