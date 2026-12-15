ALTER TABLE public.change_audit_entries
    DROP CONSTRAINT change_audit_entries_changed_fields_check,
    ADD CONSTRAINT change_audit_entries_changed_fields_check CHECK (
        jsonb_typeof(changed_fields) = 'object' AND changed_fields <> '{}'::jsonb AND (
            (entity_type = 'room' AND changed_fields - ARRAY['name','commentChanged','isArchived'] = '{}'::jsonb)
            OR (entity_type = 'appointment' AND (
                (operation = 'appointment.edit' AND changed_fields - ARRAY['startsAt','staffId','roomId'] = '{}'::jsonb)
                OR (operation = 'appointment.delete' AND changed_fields - 'deletedAt' = '{}'::jsonb)
                OR (operation = 'appointment.create'
                    AND changed_fields - ARRAY['startsAt','durationMinutes','staffId','serviceId','roomId','clientIds'] = '{}'::jsonb)
                OR (operation = 'appointment.room_detach' AND changed_fields - 'roomId' = '{}'::jsonb)
                OR (operation = 'appointment.series_plan_edited'
                    AND changed_fields - ARRAY['weeklyHours','staffId','roomId'] = '{}'::jsonb)
                OR (operation = 'appointment.series_skipped'
                    AND changed_fields - ARRAY['seriesSequenceNumber','startsAt','commentChanged'] = '{}'::jsonb)
                OR (operation = 'appointment.series_conflict_resolved'
                    AND changed_fields - ARRAY['seriesSequenceNumber','startsAt','conflictResolution'] = '{}'::jsonb)
                OR (operation IN ('appointment.result_set','appointment.result_retracted')
                    AND changed_fields - ARRAY['status','amount','debtAmount'] = '{}'::jsonb)
            ))
            OR (entity_type = 'payment' AND operation IN ('payment.created','payment.corrected','payment.deleted')
                AND changed_fields - ARRAY['serviceId','paymentQuantity','paymentUnitPrice','paymentAmount',
                    'paidAt','clientChanged','commentChanged'] = '{}'::jsonb)
            OR (entity_type = 'expense' AND changed_fields - ARRAY['expenseAmount','expenseDate','categoryId','descriptionChanged'] = '{}'::jsonb)
            OR (entity_type = 'balance_transfer' AND changed_fields - ARRAY['sourceServiceId','targetServiceId','sourceClientId','targetClientId',
                'transferAmount','paymentQuantity','paymentUnitPrice','betweenClients'] = '{}'::jsonb)
            OR (entity_type = 'vacation' AND changed_fields - ARRAY['vacationStart','vacationEnd','requestId','commentChanged'] = '{}'::jsonb)
            OR (entity_type = 'working_schedule' AND changed_fields - ARRAY['scheduleChanged','requestId','commentChanged'] = '{}'::jsonb)
            OR (entity_type = 'client' AND changed_fields - ARRAY['cardChanged','contactsChanged','sourceId','clientArchived','notesChanged'] = '{}'::jsonb)
            OR (entity_type = 'staff' AND changed_fields - ARRAY['nameChanged','contactsChanged','staffRole',
                'participatesInScheduling','isListedOnLanding'] = '{}'::jsonb)
            OR (entity_type = 'policy' AND changed_fields - ARRAY['targetRole','permission','allowed','dataScope','timeScope'] = '{}'::jsonb)
            OR (entity_type = 'access' AND changed_fields = '{"accessEvent":true}'::jsonb)
            OR (entity_type = 'catalogue' AND changed_fields - ARRAY['catalogueName','catalogueArchived','contactFormat',
                'contactIcon','conversion','publicName','durationMinutes','isConsultation','effectiveFrom','paymentUnitPrice'] = '{}'::jsonb)
        )
    );

CREATE FUNCTION public.audit_calendar_series_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    series uuid;
    action text;
    fields jsonb;
    actor text := nullif(current_setting('melodytrack.audit.actor_type', true), '');
    author uuid := nullif(current_setting('melodytrack.audit.author_id', true), '')::uuid;
    system_actor_name text := nullif(current_setting('melodytrack.audit.system_actor', true), '');
    command uuid := nullif(current_setting('melodytrack.audit.command_id', true), '')::uuid;
    expected_author uuid;
    previous_resolution text;
BEGIN
    IF TG_TABLE_NAME = 'calendar_series' THEN
        series := NEW.id;
        action := 'appointment.series_plan_edited';
        SELECT jsonb_object_agg(field, delta) INTO fields
        FROM (VALUES
            ('weeklyHours', public.audit_field_delta(to_jsonb(OLD.weekly_hours), to_jsonb(NEW.weekly_hours))),
            ('staffId', public.audit_field_delta(to_jsonb(OLD.staff_id), to_jsonb(NEW.staff_id))),
            ('roomId', public.audit_field_delta(
                coalesce(to_jsonb(OLD.room_id), 'null'::jsonb),
                coalesce(to_jsonb(NEW.room_id), 'null'::jsonb)))
        ) AS changes(field, delta)
        WHERE delta IS NOT NULL;
    ELSIF TG_TABLE_NAME = 'calendar_series_skips' THEN
        series := NEW.series_id;
        action := 'appointment.series_skipped';
        expected_author := NEW.author_staff_id;
        fields := jsonb_build_object(
            'seriesSequenceNumber', jsonb_build_object('after', NEW.series_sequence_number),
            'startsAt', jsonb_build_object('after', NEW.starts_at));
        IF NEW.protected_reason IS NOT NULL THEN
            fields := fields || '{"commentChanged":true}'::jsonb;
        END IF;
    ELSE
        IF TG_OP = 'UPDATE' THEN
            previous_resolution := OLD.resolution;
        END IF;
        series := NEW.series_id;
        action := 'appointment.series_conflict_resolved';
        expected_author := NEW.resolved_by_staff_id;
        fields := jsonb_build_object(
            'seriesSequenceNumber', jsonb_build_object('after', NEW.series_sequence_number),
            'startsAt', jsonb_build_object('after', NEW.desired_start),
            'conflictResolution', public.audit_field_delta(to_jsonb(previous_resolution), to_jsonb(NEW.resolution)));
        IF NEW.resolution = 'expired'
            AND (actor IS DISTINCT FROM 'system' OR system_actor_name IS DISTINCT FROM 'background') THEN
            RAISE EXCEPTION 'Series conflict expiration requires background audit context' USING ERRCODE = '23514';
        END IF;
    END IF;

    IF expected_author IS NOT NULL AND (actor IS DISTINCT FROM 'staff' OR author IS DISTINCT FROM expected_author) THEN
        RAISE EXCEPTION 'Series audit context does not match the author' USING ERRCODE = '23514';
    END IF;

    INSERT INTO public.change_audit_entries(entity_type, entity_id, actor_type, author_staff_id,
        system_actor, command_id, operation, changed_fields)
    VALUES ('appointment', series, actor, author, system_actor_name, command, action, fields);
    RETURN NEW;
END;
$$;

CREATE TRIGGER audit_calendar_series_plan
    AFTER UPDATE OF weekly_hours, staff_id, room_id ON public.calendar_series
    FOR EACH ROW WHEN ((OLD.weekly_hours, OLD.staff_id, OLD.room_id)
        IS DISTINCT FROM (NEW.weekly_hours, NEW.staff_id, NEW.room_id))
    EXECUTE FUNCTION public.audit_calendar_series_change();

CREATE TRIGGER audit_calendar_series_skip
    AFTER INSERT ON public.calendar_series_skips
    FOR EACH ROW EXECUTE FUNCTION public.audit_calendar_series_change();

CREATE TRIGGER audit_calendar_series_conflict_insert
    AFTER INSERT ON public.calendar_series_conflicts
    FOR EACH ROW WHEN (NEW.resolution <> 'pending')
    EXECUTE FUNCTION public.audit_calendar_series_change();

CREATE TRIGGER audit_calendar_series_conflict_resolution
    AFTER UPDATE OF resolution ON public.calendar_series_conflicts
    FOR EACH ROW WHEN (NEW.resolution <> 'pending' AND OLD.resolution IS DISTINCT FROM NEW.resolution)
    EXECUTE FUNCTION public.audit_calendar_series_change();
