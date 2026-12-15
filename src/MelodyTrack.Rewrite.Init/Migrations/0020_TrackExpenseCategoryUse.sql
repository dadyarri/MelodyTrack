ALTER TABLE public.catalogue_commands
    DROP CONSTRAINT catalogue_commands_operation_check;

ALTER TABLE public.catalogue_commands
    ADD CONSTRAINT catalogue_commands_operation_check CHECK (operation IN (
        'client-source.create', 'client-source.rename', 'client-source.delete',
        'contact-kind.create', 'contact-kind.update', 'contact-kind.archive', 'contact-kind.restore', 'contact-kind.delete',
        'expense-category.create', 'expense-category.rename', 'expense-category.delete'
    ));

CREATE FUNCTION public.lock_expense_category_history_references() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    category_id uuid;
BEGIN
    FOR category_id IN
        SELECT DISTINCT referenced.id
        FROM unnest(ARRAY[NEW.before_category_id, NEW.after_category_id]) AS referenced(id)
        WHERE referenced.id IS NOT NULL
        ORDER BY referenced.id
    LOOP
        PERFORM 1 FROM public.expense_categories WHERE id = category_id FOR KEY SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Expense category history reference does not exist'
                USING ERRCODE = 'foreign_key_violation';
        END IF;
    END LOOP;
    RETURN NEW;
END;
$$;

CREATE TRIGGER lock_expense_category_history_references
    BEFORE INSERT OR UPDATE OF before_category_id, after_category_id ON public.expense_changes
    FOR EACH ROW EXECUTE FUNCTION public.lock_expense_category_history_references();
