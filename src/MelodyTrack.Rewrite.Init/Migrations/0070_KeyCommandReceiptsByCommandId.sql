LOCK TABLE public.command_receipts, public.vacation_history, public.working_schedule_history
    IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (
        SELECT command_id
        FROM public.command_receipts
        GROUP BY command_id
        HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'Cannot use a global command receipt key while command IDs are duplicated'
            USING ERRCODE = '23505';
    END IF;
END;
$$;

ALTER TABLE public.vacation_history DROP CONSTRAINT vacation_history_command_id_fkey;
ALTER TABLE public.working_schedule_history DROP CONSTRAINT working_schedule_history_command_id_fkey;

ALTER TABLE public.command_receipts DROP CONSTRAINT command_receipts_pkey;
ALTER TABLE public.command_receipts
    DROP COLUMN uniqueness_scope,
    ADD PRIMARY KEY (command_id),
    ADD CONSTRAINT command_receipts_family_command_key UNIQUE (family, command_id);

DROP INDEX public.ix_command_receipts_family_command;

-- Keep both history tables restricted to receipts of their own family.
ALTER TABLE public.vacation_history
    ADD CONSTRAINT vacation_history_command_id_fkey FOREIGN KEY (command_scope, command_id)
        REFERENCES public.command_receipts(family, command_id) ON DELETE RESTRICT;
ALTER TABLE public.working_schedule_history
    ADD CONSTRAINT working_schedule_history_command_id_fkey FOREIGN KEY (command_scope, command_id)
        REFERENCES public.command_receipts(family, command_id) ON DELETE RESTRICT;
