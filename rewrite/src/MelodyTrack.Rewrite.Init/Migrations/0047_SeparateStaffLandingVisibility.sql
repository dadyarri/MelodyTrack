ALTER TABLE public.staff_access_state
    ADD COLUMN is_listed_on_landing boolean NOT NULL DEFAULT false;
