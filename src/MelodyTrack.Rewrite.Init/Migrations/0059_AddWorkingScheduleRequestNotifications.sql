ALTER TABLE public.notifications DROP CONSTRAINT notifications_event_kind_check;
ALTER TABLE public.notifications DROP CONSTRAINT ck_notifications_event_shape;

ALTER TABLE public.notifications
    ADD CONSTRAINT notifications_event_kind_check CHECK (event_kind IN (
        'courseAssigned', 'homeworkAssigned', 'topicsOpened',
        'appointmentCreated', 'appointmentMoved', 'appointmentCancelled',
        'vacationRequestChanged', 'vacationChanged', 'workingScheduleChanged',
        'workingScheduleRequestCreated'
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
        OR (event_kind IN ('vacationRequestChanged', 'vacationChanged', 'workingScheduleChanged',
                          'workingScheduleRequestCreated')
            AND recipient_type = 'staff' AND related_id IS NOT NULL
            AND previous_start IS NULL AND current_start IS NULL AND cardinality(topic_ids) = 0)
    );
