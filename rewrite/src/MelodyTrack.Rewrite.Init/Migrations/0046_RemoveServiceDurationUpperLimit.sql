ALTER TABLE public.services
    DROP CONSTRAINT services_duration_minutes_check,
    ALTER COLUMN duration_minutes TYPE integer USING duration_minutes::integer,
    ADD CONSTRAINT services_duration_minutes_check
        CHECK (duration_minutes >= 5 AND duration_minutes % 5 = 0);
