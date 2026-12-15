ALTER TABLE public.contact_kinds
    ADD COLUMN has_been_used boolean NOT NULL DEFAULT false;

UPDATE public.contact_kinds kind
SET has_been_used = true
WHERE EXISTS (
    SELECT 1
    FROM public.client_contacts contact
    WHERE contact.kind_id = kind.id
);

CREATE FUNCTION public.mark_contact_kind_used() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE public.contact_kinds
    SET has_been_used = true
    WHERE id = NEW.kind_id;
    RETURN NEW;
END;
$$;

CREATE TRIGGER mark_contact_kind_used
    BEFORE INSERT OR UPDATE OF kind_id ON public.client_contacts
    FOR EACH ROW EXECUTE FUNCTION public.mark_contact_kind_used();

CREATE TABLE public.catalogue_commands (
    command_id uuid PRIMARY KEY CHECK (command_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    operation text NOT NULL CHECK (operation IN (
        'client-source.create', 'client-source.rename', 'client-source.delete',
        'contact-kind.create', 'contact-kind.update', 'contact-kind.archive', 'contact-kind.restore', 'contact-kind.delete'
    )),
    target_id uuid NOT NULL CHECK (target_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    request_fingerprint bytea NOT NULL CHECK (octet_length(request_fingerprint) = 32),
    applied_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
