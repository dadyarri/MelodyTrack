ALTER TABLE public.import_id_map
    DROP CONSTRAINT import_id_map_source_table_check;

ALTER TABLE public.import_id_map
    ADD CONSTRAINT import_id_map_source_table_check CHECK (
        source_table IN ('ClientSources', 'Clients', 'ClientContacts', 'ExpenseCategories')
    );

-- Preserves known usage before the corresponding legacy expenses are imported.
ALTER TABLE public.expense_categories
    ADD COLUMN has_been_used boolean NOT NULL DEFAULT false;

UPDATE public.expense_categories category
SET has_been_used = true
WHERE EXISTS (SELECT 1 FROM public.expenses expense WHERE expense.category_id = category.id)
    OR EXISTS (SELECT 1 FROM public.expense_changes change
        WHERE change.before_category_id = category.id OR change.after_category_id = category.id);
