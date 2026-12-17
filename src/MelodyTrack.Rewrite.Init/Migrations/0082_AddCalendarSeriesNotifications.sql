ALTER TABLE public.notifications DROP CONSTRAINT notifications_event_kind_check;
ALTER TABLE public.notifications DROP CONSTRAINT ck_notifications_event_shape;

ALTER TABLE public.notifications
    ADD CONSTRAINT notifications_event_kind_check CHECK (event_kind IN (
        'courseAssigned', 'homeworkAssigned', 'topicsOpened',
        'appointmentCreated', 'appointmentMoved', 'appointmentCancelled',
        'vacationRequestChanged', 'vacationChanged', 'workingScheduleChanged',
        'workingScheduleRequestCreated', 'calendarSeriesChanged'
    ));

ALTER TABLE public.notifications
    ADD CONSTRAINT ck_notifications_event_shape CHECK (
        (event_kind = 'courseAssigned' AND recipient_type = 'client' AND related_id IS NULL
            AND previous_start IS NULL AND current_start IS NULL AND cardinality(topic_ids) = 0)
        OR (event_kind = 'homeworkAssigned' AND recipient_type = 'client' AND related_id IS NOT NULL
            AND previous_start IS NULL AND current_start IS NULL AND cardinality(topic_ids) = 0)
        OR (event_kind = 'topicsOpened' AND recipient_type = 'client' AND related_id IS NULL
            AND previous_start IS NULL AND current_start IS NULL)
        OR (event_kind = 'appointmentCreated' AND recipient_type = 'staff' AND related_id IS NULL
            AND previous_start IS NULL AND current_start IS NULL AND cardinality(topic_ids) = 0)
        OR (event_kind = 'appointmentMoved' AND recipient_type = 'staff' AND related_id IS NULL
            AND previous_start IS NOT NULL AND current_start IS NOT NULL AND cardinality(topic_ids) = 0)
        OR (event_kind = 'appointmentCancelled' AND recipient_type = 'staff' AND related_id IS NULL
            AND previous_start IS NULL AND current_start IS NULL AND cardinality(topic_ids) = 0)
        OR (event_kind = 'calendarSeriesChanged' AND recipient_type = 'staff' AND related_id IS NOT NULL
            AND (previous_start IS NULL) = (current_start IS NULL) AND cardinality(topic_ids) = 0)
        OR (event_kind IN ('vacationRequestChanged', 'vacationChanged', 'workingScheduleChanged',
                          'workingScheduleRequestCreated')
            AND recipient_type = 'staff' AND related_id IS NOT NULL
            AND previous_start IS NULL AND current_start IS NULL AND cardinality(topic_ids) = 0)
    );

ALTER TABLE public.notifications
    ADD COLUMN moved_count integer,
    ADD COLUMN transferred_count integer,
    ADD COLUMN assigned_count integer,
    ADD COLUMN cancelled_count integer,
    ADD CONSTRAINT ck_notifications_series_summary CHECK (
        (event_kind = 'calendarSeriesChanged'
            AND moved_count IS NOT NULL AND transferred_count IS NOT NULL
            AND assigned_count IS NOT NULL AND cancelled_count IS NOT NULL
            AND moved_count >= 0 AND transferred_count >= 0 AND assigned_count >= 0 AND cancelled_count >= 0
            AND GREATEST(moved_count, transferred_count, assigned_count, cancelled_count) > 0
            AND (previous_start IS NULL OR moved_count > 0))
        OR (event_kind <> 'calendarSeriesChanged'
            AND moved_count IS NULL AND transferred_count IS NULL
            AND assigned_count IS NULL AND cancelled_count IS NULL)
    );
