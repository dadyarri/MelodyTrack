ALTER TABLE public.expense_categories
    ADD COLUMN is_archived boolean NOT NULL DEFAULT false;

ALTER TABLE public.catalogue_commands
    DROP CONSTRAINT catalogue_commands_operation_check;

ALTER TABLE public.catalogue_commands
    ADD CONSTRAINT catalogue_commands_operation_check CHECK (operation IN (
        'client-source.create', 'client-source.rename', 'client-source.delete',
        'contact-kind.create', 'contact-kind.update', 'contact-kind.archive', 'contact-kind.restore', 'contact-kind.delete',
        'expense-category.create', 'expense-category.rename', 'expense-category.delete',
        'expense-category.archive', 'expense-category.restore',
        'service.create', 'service.metadata', 'service.price', 'service.restore'
    ));

CREATE FUNCTION public.prevent_archived_expense_category_assignment() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    category_archived boolean;
BEGIN
    IF NEW.category_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.category_id IS NOT DISTINCT FROM OLD.category_id) THEN
        RETURN NEW;
    END IF;

    SELECT is_archived INTO category_archived
    FROM public.expense_categories WHERE id = NEW.category_id FOR SHARE;
    IF NOT FOUND THEN
        RETURN NEW;
    END IF;
    IF category_archived THEN
        RAISE EXCEPTION 'Archived expense category cannot be newly assigned'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_expenses_active_category';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER prevent_archived_expense_category_assignment
    BEFORE INSERT OR UPDATE OF category_id ON public.expenses
    FOR EACH ROW EXECUTE FUNCTION public.prevent_archived_expense_category_assignment();
