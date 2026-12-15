ALTER TABLE public.catalogue_commands
    DROP CONSTRAINT catalogue_commands_operation_check;

ALTER TABLE public.catalogue_commands
    ADD CONSTRAINT catalogue_commands_operation_check CHECK (operation IN (
        'client-source.create', 'client-source.rename', 'client-source.delete',
        'contact-kind.create', 'contact-kind.update', 'contact-kind.archive', 'contact-kind.restore', 'contact-kind.delete',
        'expense-category.create', 'expense-category.rename', 'expense-category.delete',
        'service.create', 'service.metadata', 'service.price', 'service.restore'
    ));
