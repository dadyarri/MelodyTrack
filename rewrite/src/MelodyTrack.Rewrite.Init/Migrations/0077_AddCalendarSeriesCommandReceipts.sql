ALTER TABLE public.command_receipts
    DROP CONSTRAINT command_receipts_family_check,
    ADD CONSTRAINT command_receipts_family_check
        CHECK (family IN ('catalogue','calendar','vacation','working_schedule','calendar_series'));
