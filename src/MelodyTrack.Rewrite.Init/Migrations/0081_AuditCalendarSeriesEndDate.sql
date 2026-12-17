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
                    AND changed_fields - ARRAY['weeklyHours','staffId','roomId','endsOn'] = '{}'::jsonb)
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

CREATE FUNCTION public.audit_calendar_series_end_date() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO public.change_audit_entries(entity_type, entity_id, actor_type, author_staff_id,
        command_id, operation, changed_fields)
    VALUES ('appointment', NEW.id, 'staff',
        nullif(current_setting('melodytrack.audit.author_id', true), '')::uuid,
        nullif(current_setting('melodytrack.audit.command_id', true), '')::uuid,
        'appointment.series_plan_edited',
        jsonb_build_object('endsOn', public.audit_field_delta(to_jsonb(OLD.ends_on), to_jsonb(NEW.ends_on))));
    RETURN NEW;
END;
$$;

CREATE TRIGGER audit_calendar_series_end_date
    AFTER UPDATE OF ends_on ON public.calendar_series
    FOR EACH ROW WHEN (OLD.ends_on IS DISTINCT FROM NEW.ends_on)
    EXECUTE FUNCTION public.audit_calendar_series_end_date();
