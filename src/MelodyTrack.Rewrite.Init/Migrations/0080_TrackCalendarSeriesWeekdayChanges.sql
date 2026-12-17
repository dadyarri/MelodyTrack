ALTER TABLE public.calendar_series
    ADD COLUMN original_weekly_hours smallint[];

CREATE TABLE public.calendar_series_weekday_changes (
    series_id uuid NOT NULL REFERENCES public.calendar_series(id),
    original_weekday integer NOT NULL CHECK (original_weekday BETWEEN 0 AND 6),
    from_sequence_number bigint NOT NULL CHECK (from_sequence_number > 0),
    target_weekday integer NOT NULL CHECK (target_weekday BETWEEN 0 AND 6),
    PRIMARY KEY (series_id, original_weekday, from_sequence_number)
);
