INSERT INTO public.contact_kinds(id, name, format, icon, conversion)
SELECT '00000000-0000-7000-8000-000000000033'::uuid, 'MAX', 'link', 'link', 'link'
WHERE NOT EXISTS (
    SELECT 1 FROM public.contact_kinds WHERE lower(btrim(name)) = 'max'
)
ON CONFLICT (id) DO NOTHING;
