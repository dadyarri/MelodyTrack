CREATE TABLE public.notifications (
    id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'::uuid),
    recipient_type text NOT NULL CHECK (recipient_type IN ('staff', 'client')),
    recipient_staff_id uuid REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    recipient_client_id uuid REFERENCES public.clients(id) ON DELETE RESTRICT,
    event_kind text NOT NULL CHECK (event_kind IN (
        'courseAssigned', 'homeworkAssigned', 'topicsOpened',
        'appointmentCreated', 'appointmentMoved', 'appointmentCancelled'
    )),
    subject_id uuid NOT NULL CHECK (subject_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    related_id uuid CHECK (related_id IS NULL OR related_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    previous_start timestamptz,
    current_start timestamptz,
    topic_ids uuid[] NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL,
    read_at timestamptz,
    CHECK (
        (recipient_type = 'staff' AND recipient_staff_id IS NOT NULL AND recipient_client_id IS NULL)
        OR (recipient_type = 'client' AND recipient_client_id IS NOT NULL AND recipient_staff_id IS NULL)
    ),
    CHECK (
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
    )
);

CREATE INDEX ix_notifications_staff_inbox
    ON public.notifications (recipient_staff_id, created_at DESC, id DESC)
    WHERE recipient_type = 'staff';

CREATE INDEX ix_notifications_client_inbox
    ON public.notifications (recipient_client_id, created_at DESC, id DESC)
    WHERE recipient_type = 'client';
