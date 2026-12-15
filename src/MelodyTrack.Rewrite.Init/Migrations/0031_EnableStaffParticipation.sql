ALTER TABLE public.staff_access_state
    ADD COLUMN participates_in_scheduling boolean NOT NULL DEFAULT false;
