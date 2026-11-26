ALTER TABLE public.catalogue_commands
    DROP CONSTRAINT catalogue_commands_operation_check;

ALTER TABLE public.catalogue_commands
    ADD CONSTRAINT catalogue_commands_operation_check CHECK (operation IN (
        'client-source.create', 'client-source.rename', 'client-source.delete',
        'contact-kind.create', 'contact-kind.update', 'contact-kind.archive', 'contact-kind.restore', 'contact-kind.delete',
        'expense-category.create', 'expense-category.rename', 'expense-category.delete',
        'service.create', 'service.metadata', 'service.price'
    ));

INSERT INTO public.catalogue_commands
    (command_id, author_staff_id, operation, target_id, request_fingerprint, applied_at)
SELECT command_id, author_staff_id, 'service.' || operation, target_id, request_fingerprint, occurred_at
FROM public.service_catalogue_commands;

DROP TABLE public.service_catalogue_commands;

CREATE FUNCTION public.enforce_consultation_price() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (SELECT is_consultation FROM public.services WHERE id = NEW.service_id) AND NEW.amount <> 0 THEN
        RAISE EXCEPTION 'Consultations must be free'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_service_consultation_free';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER enforce_consultation_price
    BEFORE INSERT OR UPDATE OF amount, service_id ON public.service_prices
    FOR EACH ROW EXECUTE FUNCTION public.enforce_consultation_price();
