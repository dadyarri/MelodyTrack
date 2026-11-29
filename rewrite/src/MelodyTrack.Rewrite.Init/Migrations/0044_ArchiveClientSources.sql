ALTER TABLE public.client_sources
    ADD COLUMN is_archived boolean NOT NULL DEFAULT false;

ALTER TABLE public.catalogue_commands
    DROP CONSTRAINT catalogue_commands_operation_check;

ALTER TABLE public.catalogue_commands
    ADD CONSTRAINT catalogue_commands_operation_check CHECK (operation IN (
        'client-source.create', 'client-source.rename', 'client-source.delete',
        'client-source.archive', 'client-source.restore',
        'contact-kind.create', 'contact-kind.update', 'contact-kind.archive', 'contact-kind.restore', 'contact-kind.delete',
        'expense-category.create', 'expense-category.rename', 'expense-category.delete',
        'expense-category.archive', 'expense-category.restore',
        'service.create', 'service.metadata', 'service.price', 'service.restore'
    ));

CREATE FUNCTION public.prevent_archived_client_source_assignment() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    source_archived boolean;
BEGIN
    IF NEW.source_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.source_id IS NOT DISTINCT FROM OLD.source_id) THEN
        RETURN NEW;
    END IF;

    SELECT is_archived INTO source_archived
    FROM public.client_sources WHERE id = NEW.source_id FOR SHARE;
    IF NOT FOUND THEN
        RETURN NEW;
    END IF;
    IF source_archived THEN
        RAISE EXCEPTION 'Archived client source cannot be newly assigned'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_clients_active_source';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER prevent_archived_client_source_assignment
    BEFORE INSERT OR UPDATE OF source_id ON public.clients
    FOR EACH ROW EXECUTE FUNCTION public.prevent_archived_client_source_assignment();
