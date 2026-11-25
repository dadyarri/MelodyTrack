ALTER TABLE public.contact_kinds
    ADD COLUMN icon text NOT NULL DEFAULT 'link';

UPDATE public.contact_kinds
SET icon = CASE format
    WHEN 'phone' THEN 'phone'
    WHEN 'email' THEN 'mail'
    WHEN 'link' THEN 'link'
END;

ALTER TABLE public.contact_kinds
    ADD CONSTRAINT ck_contact_kinds_icon
        CHECK (icon IN ('telegram', 'vk', 'whatsapp', 'instagram', 'phone', 'mail', 'viber', 'link')),
    ALTER COLUMN icon DROP DEFAULT;
