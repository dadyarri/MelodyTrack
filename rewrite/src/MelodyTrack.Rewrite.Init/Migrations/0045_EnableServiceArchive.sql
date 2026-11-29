ALTER TABLE public.catalogue_commands
    DROP CONSTRAINT catalogue_commands_operation_check;

ALTER TABLE public.catalogue_commands
    ADD CONSTRAINT catalogue_commands_operation_check CHECK (operation IN (
        'client-source.create', 'client-source.rename', 'client-source.delete',
        'client-source.archive', 'client-source.restore',
        'contact-kind.create', 'contact-kind.update', 'contact-kind.archive', 'contact-kind.restore', 'contact-kind.delete',
        'expense-category.create', 'expense-category.rename', 'expense-category.delete',
        'expense-category.archive', 'expense-category.restore',
        'service.create', 'service.metadata', 'service.price', 'service.archive', 'service.restore'
    ));
