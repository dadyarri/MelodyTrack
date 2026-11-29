ALTER TABLE public.contact_kinds
    DROP CONSTRAINT ck_contact_kinds_icon,
    ADD CONSTRAINT ck_contact_kinds_icon
        CHECK (icon IN ('telegram', 'vk', 'whatsapp', 'instagram', 'phone', 'mail', 'viber', 'link', 'message', 'max'));

UPDATE public.contact_kinds
SET icon = 'max'
WHERE id = '00000000-0000-7000-8000-000000000033'::uuid
    AND lower(btrim(name)) = 'max'
    AND icon = 'message';
