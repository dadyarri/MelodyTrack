CREATE TABLE public.notification_publication_receipts (
    id uuid PRIMARY KEY,
    fingerprint bytea NOT NULL
);

CREATE FUNCTION public.notification_publication_fingerprint(
    recipient_type text, staff_id uuid, client_id uuid, event_kind text, subject_id uuid,
    related_id uuid, previous_start timestamptz, current_start timestamptz, topic_ids uuid[],
    created_at timestamptz, moved_count integer, transferred_count integer, assigned_count integer,
    cancelled_count integer
) RETURNS bytea
LANGUAGE sql STABLE
AS $$
    SELECT sha256(convert_to(jsonb_build_array(
        recipient_type, staff_id, client_id, event_kind, subject_id, related_id,
        extract(epoch FROM previous_start), extract(epoch FROM current_start), topic_ids,
        extract(epoch FROM created_at), moved_count, transferred_count, assigned_count, cancelled_count
    )::text, 'UTF8'));
$$;

CREATE FUNCTION public.reserve_notification_publication() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    INSERT INTO public.notification_publication_receipts (id, fingerprint)
    VALUES (NEW.id, public.notification_publication_fingerprint(
        NEW.recipient_type, NEW.recipient_staff_id, NEW.recipient_client_id, NEW.event_kind, NEW.subject_id,
        NEW.related_id, NEW.previous_start, NEW.current_start, NEW.topic_ids, NEW.created_at,
        NEW.moved_count, NEW.transferred_count, NEW.assigned_count, NEW.cancelled_count))
    ON CONFLICT (id) DO NOTHING;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER reserve_notification_publication
    BEFORE INSERT ON public.notifications
    FOR EACH ROW EXECUTE FUNCTION public.reserve_notification_publication();

INSERT INTO public.notification_publication_receipts (id, fingerprint)
SELECT id, public.notification_publication_fingerprint(
    recipient_type, recipient_staff_id, recipient_client_id, event_kind, subject_id,
    related_id, previous_start, current_start, topic_ids, created_at,
    moved_count, transferred_count, assigned_count, cancelled_count)
FROM public.notifications;

CREATE INDEX ix_notifications_staff_read_age ON public.notifications (read_at, id)
    WHERE recipient_type = 'staff' AND read_at IS NOT NULL;

CREATE INDEX ix_notifications_staff_read_order ON public.notifications (recipient_staff_id, created_at DESC, id DESC)
    WHERE recipient_type = 'staff' AND read_at IS NOT NULL;
