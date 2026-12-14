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

-- Receipts and markers are written by the authorized payment commands in the
-- same transaction as the payment. They carry the actor and command identity.
CREATE FUNCTION public.audit_payment_creation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO public.change_audit_entries(entity_type, entity_id, actor_type, author_staff_id,
        command_id, operation, changed_fields)
    VALUES ('payment', NEW.payment_id, 'staff', NEW.author_staff_id, NEW.payment_id, 'payment.created',
        jsonb_build_object(
            'serviceId', jsonb_build_object('after', NEW.service_id),
            'paymentQuantity', jsonb_build_object('after', NEW.quantity),
            'paymentUnitPrice', jsonb_build_object('after', NEW.unit_price),
            'paymentAmount', jsonb_build_object('after', NEW.amount),
            'paidAt', jsonb_build_object('after', NEW.paid_at)));
    RETURN NEW;
END;
$$;

CREATE TRIGGER audit_payment_creation
    AFTER INSERT ON public.payment_create_receipts
    FOR EACH ROW EXECUTE FUNCTION public.audit_payment_creation();

CREATE FUNCTION public.audit_payment_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    fields jsonb;
BEGIN
    IF NEW.operation = 'payment.deleted' THEN
        fields := jsonb_build_object(
            'serviceId', jsonb_build_object('before', NEW.before_service_id),
            'paymentQuantity', jsonb_build_object('before', NEW.before_quantity),
            'paymentUnitPrice', jsonb_build_object('before', NEW.before_unit_price),
            'paymentAmount', jsonb_build_object('before', NEW.before_amount),
            'paidAt', jsonb_build_object('before', NEW.before_paid_at));
    ELSE
        SELECT coalesce(jsonb_object_agg(field, delta), '{}'::jsonb) INTO fields
        FROM (VALUES
            ('serviceId', 'serviceId', jsonb_build_object('before', NEW.before_service_id, 'after', NEW.after_service_id)),
            ('quantity', 'paymentQuantity', jsonb_build_object('before', NEW.before_quantity, 'after', NEW.after_quantity)),
            ('unitPrice', 'paymentUnitPrice', jsonb_build_object('before', NEW.before_unit_price, 'after', NEW.after_unit_price)),
            ('amount', 'paymentAmount', jsonb_build_object('before', NEW.before_amount, 'after', NEW.after_amount)),
            ('paidAt', 'paidAt', jsonb_build_object('before', NEW.before_paid_at, 'after', NEW.after_paid_at)),
            ('clientId', 'clientChanged', 'true'::jsonb),
            ('comment', 'commentChanged', 'true'::jsonb)
        ) AS changes(source_field, field, delta)
        WHERE source_field = ANY(NEW.changed_fields);
        IF fields = '{}'::jsonb THEN
            RETURN NEW;
        END IF;
    END IF;

    INSERT INTO public.change_audit_entries(entity_type, entity_id, actor_type, author_staff_id,
        command_id, operation, changed_fields)
    VALUES ('payment', NEW.payment_id, 'staff', NEW.author_staff_id, NEW.entry_id, NEW.operation, fields);
    RETURN NEW;
END;
$$;

CREATE TRIGGER audit_payment_mutation
    AFTER INSERT ON public.payment_audit_markers
    FOR EACH ROW EXECUTE FUNCTION public.audit_payment_mutation();

-- A missing side denotes creation/deletion. An explicit JSON null denotes
-- an unset value on an existing side, e.g. an expense without a category.
CREATE FUNCTION public.audit_field_delta(before_value jsonb, after_value jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN before_value IS DISTINCT FROM after_value THEN
        CASE WHEN before_value IS NULL THEN jsonb_build_object('after', after_value)
             WHEN after_value IS NULL THEN jsonb_build_object('before', before_value)
             ELSE jsonb_build_object('before', before_value, 'after', after_value)
        END
    END
$$;

CREATE FUNCTION public.audit_expense_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    fields jsonb;
    action text := CASE WHEN NEW.before_description IS NULL THEN 'expense.created'
        WHEN NEW.after_description IS NULL THEN 'expense.deleted' ELSE 'expense.corrected' END;
BEGIN
    fields := jsonb_strip_nulls(jsonb_build_object(
        'expenseAmount', public.audit_field_delta(to_jsonb(NEW.before_amount), to_jsonb(NEW.after_amount)),
        'expenseDate', public.audit_field_delta(to_jsonb(NEW.before_date), to_jsonb(NEW.after_date)),
        'descriptionChanged', CASE WHEN action = 'expense.corrected'
            AND NEW.before_description IS DISTINCT FROM NEW.after_description THEN true END));
    IF NEW.before_category_id IS DISTINCT FROM NEW.after_category_id THEN
        fields := fields || jsonb_build_object('categoryId', public.audit_field_delta(
            CASE WHEN NEW.before_description IS NOT NULL THEN coalesce(to_jsonb(NEW.before_category_id), 'null'::jsonb) END,
            CASE WHEN NEW.after_description IS NOT NULL THEN coalesce(to_jsonb(NEW.after_category_id), 'null'::jsonb) END));
    END IF;
    IF fields <> '{}'::jsonb THEN
        INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,author_staff_id,command_id,operation,changed_fields)
        VALUES ('expense',NEW.expense_id,'staff',NEW.author_staff_id,NEW.command_id,action,fields);
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER audit_expense_change AFTER INSERT ON public.expense_changes
    FOR EACH ROW EXECUTE FUNCTION public.audit_expense_change();

CREATE FUNCTION public.audit_balance_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,author_staff_id,command_id,operation,changed_fields)
    VALUES ('balance_transfer',NEW.id,'staff',NEW.author_staff_id,NEW.id,'balance_transfer.created',
        jsonb_build_object('transferAmount',jsonb_build_object('after',NEW.amount),
            'sourceServiceId',jsonb_build_object('after',NEW.source_service_id),
            'targetServiceId',jsonb_build_object('after',NEW.target_service_id),
            'sourceClientId',jsonb_build_object('after',NEW.client_id),
            'targetClientId',jsonb_build_object('after',NEW.target_client_id),
            'betweenClients',jsonb_build_object('after',NEW.client_id <> NEW.target_client_id))
        || CASE WHEN NEW.quantity IS NOT NULL THEN jsonb_build_object(
            'paymentQuantity',jsonb_build_object('after',NEW.quantity),
            'paymentUnitPrice',jsonb_build_object('after',NEW.unit_price)) ELSE '{}'::jsonb END);
    RETURN NEW;
END;
$$;
CREATE TRIGGER audit_balance_transfer AFTER INSERT ON public.balance_transfers
    FOR EACH ROW EXECUTE FUNCTION public.audit_balance_transfer();

CREATE FUNCTION public.audit_vacation_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    fields jsonb;
BEGIN
    fields := jsonb_strip_nulls(jsonb_build_object(
        'vacationStart',public.audit_field_delta(to_jsonb(NEW.before_starts_at),to_jsonb(NEW.after_starts_at)),
        'vacationEnd',public.audit_field_delta(to_jsonb(NEW.before_ends_at),to_jsonb(NEW.after_ends_at))));
    IF nullif(current_setting('melodytrack.audit.changed_fields',true),'')::jsonb -> 'commentChanged' = 'true'::jsonb THEN
        fields := fields || '{"commentChanged":true}'::jsonb;
    END IF;
    IF NEW.action = 'request-edited' AND fields = '{}'::jsonb THEN
        RETURN NEW;
    END IF;
    IF NEW.request_id IS NOT NULL THEN
        fields := fields || jsonb_build_object('requestId',jsonb_build_object('after',NEW.request_id));
    END IF;
    IF fields <> '{}'::jsonb THEN
        INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,author_staff_id,command_id,operation,changed_fields)
        VALUES ('vacation',coalesce(NEW.vacation_id,NEW.request_id),'staff',NEW.actor_staff_id,
            NEW.command_id,'vacation.' || NEW.action,fields);
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER audit_vacation_change AFTER INSERT ON public.vacation_history
    FOR EACH ROW EXECUTE FUNCTION public.audit_vacation_change();

CREATE FUNCTION public.audit_working_schedule_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    fields jsonb := CASE WHEN NEW.before_schedule IS DISTINCT FROM NEW.after_schedule
        THEN '{"scheduleChanged":true}'::jsonb ELSE '{}'::jsonb END;
BEGIN
    IF nullif(current_setting('melodytrack.audit.changed_fields',true),'')::jsonb -> 'commentChanged' = 'true'::jsonb THEN
        fields := fields || '{"commentChanged":true}'::jsonb;
    END IF;
    IF NEW.action = 'request_edited' AND fields = '{}'::jsonb THEN
        RETURN NEW;
    END IF;
    IF NEW.request_id IS NOT NULL THEN
        fields := fields || jsonb_build_object('requestId',jsonb_build_object('after',NEW.request_id));
    END IF;
    IF fields <> '{}'::jsonb THEN
        INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,author_staff_id,command_id,operation,changed_fields)
        VALUES ('working_schedule',NEW.staff_id,'staff',NEW.actor_staff_id,NEW.command_id,'working_schedule.' || NEW.action,fields);
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER audit_working_schedule_change AFTER INSERT ON public.working_schedule_history
    FOR EACH ROW EXECUTE FUNCTION public.audit_working_schedule_change();

CREATE FUNCTION public.audit_policy_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    fields jsonb;
BEGIN
    IF (NEW.before_allowed,NEW.before_data_scope,NEW.before_time_scope)
        IS NOT DISTINCT FROM (NEW.after_allowed,NEW.after_data_scope,NEW.after_time_scope) THEN
        RETURN NEW;
    END IF;
    fields := jsonb_build_object(
        'permission',jsonb_build_object('after',NEW.permission),
        'allowed',jsonb_build_object('before',NEW.before_allowed,'after',NEW.after_allowed),
        'dataScope',jsonb_build_object('before',NEW.before_data_scope,'after',NEW.after_data_scope),
        'timeScope',jsonb_build_object('before',NEW.before_time_scope,'after',NEW.after_time_scope));
    IF NEW.target_role IS NOT NULL THEN
        fields := fields || jsonb_build_object('targetRole',jsonb_build_object('after',NEW.target_role));
    END IF;
    INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,author_staff_id,command_id,operation,changed_fields)
    VALUES ('policy',coalesce(NEW.target_staff_id,NEW.command_id),'staff',NEW.author_staff_id,
        NEW.command_id,'policy.changed',fields);
    RETURN NEW;
END;
$$;
CREATE TRIGGER audit_policy_change AFTER INSERT ON public.staff_policy_commands
    FOR EACH ROW EXECUTE FUNCTION public.audit_policy_change();

CREATE FUNCTION public.audit_access_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME = 'client_access_commands' THEN
        INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,author_staff_id,command_id,operation,changed_fields)
        VALUES ('access',NEW.client_id,'staff',NEW.author_staff_id,NEW.command_id,
            'access.client_' || NEW.operation,'{"accessEvent":true}');
    ELSIF NEW.author_staff_id IS NOT NULL THEN
        INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,author_staff_id,command_id,operation,changed_fields)
        VALUES ('access',coalesce(NEW.target_staff_id,NEW.id),'staff',NEW.author_staff_id,NEW.id,
            'access.staff_' || NEW.operation,'{"accessEvent":true}');
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER audit_client_access AFTER INSERT ON public.client_access_commands
    FOR EACH ROW EXECUTE FUNCTION public.audit_access_event();
CREATE TRIGGER audit_staff_access AFTER INSERT ON public.staff_security_events
    FOR EACH ROW EXECUTE FUNCTION public.audit_access_event();

CREATE FUNCTION public.audit_client_note() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,author_staff_id,command_id,operation,changed_fields)
    VALUES ('client',NEW.client_id,'staff',NEW.author_staff_id,NEW.id,'client.notes_changed','{"notesChanged":true}');
    RETURN NEW;
END;
$$;
CREATE TRIGGER audit_client_note AFTER INSERT ON public.client_notes_history
    FOR EACH ROW EXECUTE FUNCTION public.audit_client_note();

CREATE FUNCTION public.audit_profile_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    fields jsonb;
BEGIN
    IF TG_TABLE_NAME = 'staff_profile_changes' THEN
        fields := nullif(current_setting('melodytrack.audit.changed_fields',true),'')::jsonb;
        IF fields IS NOT NULL AND fields <> '{}'::jsonb THEN
            INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,author_staff_id,command_id,operation,changed_fields)
            VALUES ('staff',NEW.target_staff_id,'staff',NEW.author_staff_id,NEW.command_id,'staff.profile_changed',fields);
        END IF;
    ELSE
        fields := CASE NEW.operation
            WHEN 'create' THEN '{"cardChanged":true}'::jsonb
            WHEN 'restore' THEN '{"clientArchived":{"before":true,"after":false}}'::jsonb
            WHEN 'update' THEN nullif(current_setting('melodytrack.audit.changed_fields',true),'')::jsonb
        END;
        IF fields IS NOT NULL AND fields <> '{}'::jsonb THEN
            INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,author_staff_id,command_id,operation,changed_fields)
            VALUES ('client',NEW.client_id,'staff',NEW.author_staff_id,NEW.command_id,'client.' || NEW.operation,fields);
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER audit_client_profile AFTER INSERT ON public.client_card_commands
    FOR EACH ROW EXECUTE FUNCTION public.audit_profile_change();
CREATE TRIGGER audit_staff_profile AFTER INSERT ON public.staff_profile_changes
    FOR EACH ROW EXECUTE FUNCTION public.audit_profile_change();

CREATE FUNCTION public.audit_catalogue_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    action text := nullif(current_setting('melodytrack.audit.operation',true),'');
    module_prefix text;
    entity uuid;
    before_fields jsonb;
    after_fields jsonb;
    fields jsonb;
BEGIN
    module_prefix := CASE TG_TABLE_NAME
        WHEN 'client_sources' THEN 'client-source'
        WHEN 'contact_kinds' THEN 'contact-kind'
        WHEN 'expense_categories' THEN 'expense-category'
        ELSE 'service'
    END;
    -- Imports and fixtures also write these tables outside catalogue commands.
    IF action IS NULL OR split_part(action,'.',1) <> module_prefix THEN
        RETURN NULL;
    END IF;
    IF TG_TABLE_NAME = 'service_prices' THEN
        entity := NEW.service_id;
        after_fields := jsonb_build_object('effectiveFrom',NEW.effective_from,'paymentUnitPrice',NEW.amount);
        action := 'service.price';
    ELSE
        entity := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
        IF TG_OP <> 'INSERT' THEN
            before_fields := jsonb_build_object('catalogueName',OLD.name,'catalogueArchived',OLD.is_archived);
            IF TG_TABLE_NAME = 'contact_kinds' THEN
                before_fields := before_fields || jsonb_build_object('contactFormat',OLD.format,
                    'contactIcon',OLD.icon,'conversion',OLD.conversion);
            ELSIF TG_TABLE_NAME = 'services' THEN
                before_fields := before_fields || jsonb_build_object('publicName',OLD.public_name,
                    'durationMinutes',OLD.duration_minutes,'isConsultation',OLD.is_consultation);
            END IF;
        END IF;
        IF TG_OP <> 'DELETE' THEN
            after_fields := jsonb_build_object('catalogueName',NEW.name,'catalogueArchived',NEW.is_archived);
            IF TG_TABLE_NAME = 'contact_kinds' THEN
                after_fields := after_fields || jsonb_build_object('contactFormat',NEW.format,
                    'contactIcon',NEW.icon,'conversion',NEW.conversion);
            ELSIF TG_TABLE_NAME = 'services' THEN
                after_fields := after_fields || jsonb_build_object('publicName',NEW.public_name,
                    'durationMinutes',NEW.duration_minutes,'isConsultation',NEW.is_consultation);
            END IF;
        END IF;
    END IF;
    SELECT jsonb_object_agg(coalesce(b.key,a.key),public.audit_field_delta(b.value,a.value)) INTO fields
    FROM jsonb_each(before_fields) b FULL JOIN jsonb_each(after_fields) a USING (key)
    WHERE b.value IS DISTINCT FROM a.value;
    IF fields IS NOT NULL THEN
        INSERT INTO public.change_audit_entries(entity_type,entity_id,actor_type,author_staff_id,
            system_actor,command_id,operation,reason_code,changed_fields)
        VALUES ('catalogue',entity,current_setting('melodytrack.audit.actor_type'),
            nullif(current_setting('melodytrack.audit.author_id'),'')::uuid,
            nullif(current_setting('melodytrack.audit.system_actor'),''),
            current_setting('melodytrack.audit.command_id')::uuid,action,
            nullif(current_setting('melodytrack.audit.reason_code'),''),fields);
    END IF;
    RETURN NULL;
END;
$$;
CREATE TRIGGER audit_client_sources AFTER INSERT OR UPDATE OR DELETE ON public.client_sources
    FOR EACH ROW EXECUTE FUNCTION public.audit_catalogue_change();
CREATE TRIGGER audit_contact_kinds AFTER INSERT OR UPDATE OR DELETE ON public.contact_kinds
    FOR EACH ROW EXECUTE FUNCTION public.audit_catalogue_change();
CREATE TRIGGER audit_expense_categories AFTER INSERT OR UPDATE OR DELETE ON public.expense_categories
    FOR EACH ROW EXECUTE FUNCTION public.audit_catalogue_change();
CREATE TRIGGER audit_services AFTER INSERT OR UPDATE OR DELETE ON public.services
    FOR EACH ROW EXECUTE FUNCTION public.audit_catalogue_change();
CREATE TRIGGER audit_service_prices AFTER INSERT ON public.service_prices
    FOR EACH ROW EXECUTE FUNCTION public.audit_catalogue_change();
