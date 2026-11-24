ALTER TABLE public.staff_access_state
    ADD COLUMN first_name text,
    ADD COLUMN last_name text;

CREATE TABLE public.staff_contacts (
    id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'::uuid),
    staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE CASCADE,
    kind_id uuid NOT NULL REFERENCES public.contact_kinds(id) ON DELETE RESTRICT,
    protected_value text NOT NULL CHECK (btrim(protected_value) <> ''),
    protected_comment text,
    is_primary boolean NOT NULL DEFAULT false
);

CREATE INDEX ix_staff_contacts_staff_kind ON public.staff_contacts(staff_id, kind_id);
CREATE INDEX ix_staff_contacts_kind_id ON public.staff_contacts(kind_id);
CREATE UNIQUE INDEX ux_staff_contacts_primary
    ON public.staff_contacts(staff_id, kind_id) WHERE is_primary;

CREATE FUNCTION public.mark_staff_contact_kind_used() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE public.contact_kinds SET has_been_used = true WHERE id = NEW.kind_id;
    RETURN NEW;
END;
$$;

CREATE TRIGGER mark_staff_contact_kind_used
    BEFORE INSERT OR UPDATE OF kind_id ON public.staff_contacts
    FOR EACH ROW EXECUTE FUNCTION public.mark_staff_contact_kind_used();

CREATE FUNCTION public.assert_staff_contacts(owner_id uuid) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.staff_access_state WHERE staff_id = owner_id) THEN
        RETURN;
    END IF;
    IF EXISTS (
        SELECT 1 FROM public.staff_contacts
        WHERE staff_id = owner_id
        GROUP BY kind_id
        HAVING count(*) FILTER (WHERE is_primary) <> 1
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'ck_staff_contacts_primary_required',
            MESSAGE = 'Each contact kind must have exactly one primary contact.';
    END IF;
END;
$$;

CREATE FUNCTION public.check_staff_contacts() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN PERFORM public.assert_staff_contacts(OLD.staff_id); END IF;
    IF TG_OP <> 'DELETE' THEN PERFORM public.assert_staff_contacts(NEW.staff_id); END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER ck_staff_contacts_primary_required
    AFTER INSERT OR UPDATE OR DELETE ON public.staff_contacts
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION public.check_staff_contacts();

CREATE TABLE public.staff_profile_changes (
    command_id uuid PRIMARY KEY CHECK (command_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    author_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    target_staff_id uuid NOT NULL REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    occurred_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
