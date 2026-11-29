ALTER TABLE public.services
    DROP CONSTRAINT services_duration_minutes_check,
    ADD CONSTRAINT services_duration_minutes_check
        CHECK (duration_minutes BETWEEN 5 AND 120 AND duration_minutes % 5 = 0);
