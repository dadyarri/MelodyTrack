ALTER TABLE public.catalogue_commands
    DROP CONSTRAINT catalogue_commands_operation_check;

ALTER TABLE public.catalogue_commands
    ADD CONSTRAINT catalogue_commands_operation_check CHECK (operation IN (
        'client-source.create', 'client-source.rename', 'client-source.delete',
        'client-source.archive', 'client-source.restore',
        'contact-kind.create', 'contact-kind.update', 'contact-kind.archive', 'contact-kind.restore', 'contact-kind.delete',
        'expense-category.create', 'expense-category.rename', 'expense-category.delete',
        'expense-category.archive', 'expense-category.restore',
        'service.create', 'service.metadata', 'service.price', 'service.archive', 'service.restore',
        'room.create', 'room.update', 'room.delete', 'room.archive', 'room.restore'
    ));

ALTER TABLE public.catalogue_commands
    ALTER COLUMN author_staff_id DROP NOT NULL,
    ADD COLUMN actor_type text NOT NULL DEFAULT 'staff' CHECK (actor_type IN ('staff','system')),
    ADD COLUMN system_actor text,
    ADD COLUMN reason_code text CHECK (reason_code IS NULL OR reason_code IN ('init_migration','scheduled_maintenance')),
    ADD CONSTRAINT catalogue_commands_actor_check CHECK (
        (actor_type = 'staff' AND author_staff_id IS NOT NULL AND system_actor IS NULL)
        OR (actor_type = 'system' AND author_staff_id IS NULL AND system_actor IS NOT NULL AND system_actor IN ('init','background'))
    );

CREATE TABLE public.rooms (
    id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'::uuid),
    name text NOT NULL CHECK (length(btrim(name)) > 0),
    comment text,
    has_been_used boolean NOT NULL DEFAULT false,
    is_archived boolean NOT NULL DEFAULT false
);

CREATE UNIQUE INDEX rooms_active_name_unique
    ON public.rooms (lower(btrim(name))) WHERE NOT is_archived;

CREATE TABLE public.change_audit_entries (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    entity_type text NOT NULL CHECK (length(entity_type) > 0),
    entity_id uuid NOT NULL CHECK (entity_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    actor_type text NOT NULL CHECK (actor_type IN ('staff','system')),
    author_staff_id uuid REFERENCES public.staff_access_state(staff_id) ON DELETE RESTRICT,
    system_actor text,
    command_id uuid NOT NULL CHECK (command_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    operation text NOT NULL,
    reason_code text CHECK (reason_code IS NULL OR reason_code IN ('init_migration','scheduled_maintenance')),
    changed_fields jsonb NOT NULL CHECK (
        jsonb_typeof(changed_fields) = 'object'
        AND changed_fields <> '{}'::jsonb
        AND changed_fields - ARRAY['name','commentChanged','isArchived']::text[] = '{}'::jsonb
    ),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (
        (actor_type = 'staff' AND author_staff_id IS NOT NULL AND system_actor IS NULL)
        OR (actor_type = 'system' AND author_staff_id IS NULL AND system_actor IS NOT NULL AND system_actor IN ('init','background'))
    )
);

CREATE INDEX ix_change_audit_entity_time
    ON public.change_audit_entries (entity_type, entity_id, recorded_at, id);

CREATE FUNCTION public.audit_room_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    author_value uuid;
    command_value uuid;
    actor_type_value text;
    system_actor_value text;
    operation_value text;
    reason_code_value text;
    target_value uuid;
    changed jsonb := '{}'::jsonb;
BEGIN
    IF TG_OP = 'UPDATE'
       AND OLD.name IS NOT DISTINCT FROM NEW.name
       AND OLD.comment IS NOT DISTINCT FROM NEW.comment
       AND OLD.is_archived IS NOT DISTINCT FROM NEW.is_archived THEN
        RETURN NEW;
    END IF;

    BEGIN
        author_value := nullif(current_setting('melodytrack.audit.author_id', true), '')::uuid;
        command_value := nullif(current_setting('melodytrack.audit.command_id', true), '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'rooms_audit_context_required',
            MESSAGE = 'Valid room audit context is required.';
    END;
    actor_type_value := nullif(current_setting('melodytrack.audit.actor_type', true), '');
    system_actor_value := nullif(current_setting('melodytrack.audit.system_actor', true), '');
    operation_value := nullif(current_setting('melodytrack.audit.operation', true), '');
    reason_code_value := nullif(current_setting('melodytrack.audit.reason_code', true), '');
    target_value := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;

    IF command_value IS NULL OR actor_type_value IS NULL OR operation_value IS NULL
       OR (reason_code_value IS NOT NULL AND reason_code_value NOT IN ('init_migration','scheduled_maintenance'))
       OR (actor_type_value = 'staff' AND (author_value IS NULL OR system_actor_value IS NOT NULL))
       OR (actor_type_value = 'system' AND (author_value IS NOT NULL OR system_actor_value IS NULL
            OR system_actor_value NOT IN ('init','background')))
       OR actor_type_value NOT IN ('staff','system')
       OR (TG_OP = 'INSERT' AND operation_value <> 'room.create')
       OR (TG_OP = 'DELETE' AND operation_value <> 'room.delete')
       OR (TG_OP = 'UPDATE' AND operation_value NOT IN ('room.update','room.archive','room.restore'))
       OR NOT EXISTS (
           SELECT 1 FROM public.catalogue_commands command
           WHERE command.command_id = command_value
             AND command.actor_type = actor_type_value
             AND command.author_staff_id IS NOT DISTINCT FROM author_value
             AND command.system_actor IS NOT DISTINCT FROM system_actor_value
             AND command.operation = operation_value
             AND command.target_id = target_value
             AND command.reason_code IS NOT DISTINCT FROM reason_code_value
       ) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'rooms_audit_context_required',
            MESSAGE = 'Valid room audit context is required.';
    END IF;

    IF TG_OP = 'INSERT' THEN
        changed := jsonb_build_object('name', jsonb_build_object('after', NEW.name));
        IF NEW.comment IS NOT NULL THEN changed := changed || jsonb_build_object('commentChanged', true); END IF;
    ELSIF TG_OP = 'DELETE' THEN
        changed := jsonb_build_object('name', jsonb_build_object('before', OLD.name));
        IF OLD.comment IS NOT NULL THEN changed := changed || jsonb_build_object('commentChanged', true); END IF;
    ELSE
        IF OLD.name IS DISTINCT FROM NEW.name THEN
            changed := changed || jsonb_build_object('name', jsonb_build_object('before', OLD.name, 'after', NEW.name));
        END IF;
        IF OLD.comment IS DISTINCT FROM NEW.comment THEN changed := changed || jsonb_build_object('commentChanged', true); END IF;
        IF OLD.is_archived IS DISTINCT FROM NEW.is_archived THEN
            changed := changed || jsonb_build_object('isArchived', jsonb_build_object('before', OLD.is_archived, 'after', NEW.is_archived));
        END IF;
    END IF;

    INSERT INTO public.change_audit_entries(entity_type, entity_id, actor_type, author_staff_id,
        system_actor, command_id, operation, reason_code, changed_fields)
    VALUES ('room', target_value, actor_type_value, author_value, system_actor_value,
        command_value, operation_value, reason_code_value, changed);
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER audit_rooms_insert_update_delete
    AFTER INSERT OR UPDATE OR DELETE ON public.rooms
    FOR EACH ROW EXECUTE FUNCTION public.audit_room_change();

CREATE FUNCTION public.reject_used_room_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.has_been_used THEN
        RAISE EXCEPTION USING ERRCODE = '23503', CONSTRAINT = 'rooms_used_delete_restricted',
            MESSAGE = 'A room that has been used cannot be deleted.';
    END IF;
    RETURN OLD;
END;
$$;

CREATE TRIGGER reject_used_room_delete
    BEFORE DELETE ON public.rooms
    FOR EACH ROW EXECUTE FUNCTION public.reject_used_room_delete();

CREATE FUNCTION public.protect_room_identity_and_usage() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.id IS DISTINCT FROM NEW.id THEN
        RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'rooms_id_immutable',
            MESSAGE = 'Room identity is immutable.';
    END IF;
    IF OLD.has_been_used AND NOT NEW.has_been_used THEN
        RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'rooms_usage_is_sticky',
            MESSAGE = 'Room usage cannot be cleared.';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER protect_room_identity_and_usage
    BEFORE UPDATE ON public.rooms
    FOR EACH ROW EXECUTE FUNCTION public.protect_room_identity_and_usage();

CREATE FUNCTION public.keep_room_audit_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'room_audit_immutable',
        MESSAGE = 'Room audit entries are immutable.';
END;
$$;

CREATE TRIGGER keep_room_audit_immutable
    BEFORE UPDATE OR DELETE ON public.change_audit_entries
    FOR EACH ROW EXECUTE FUNCTION public.keep_room_audit_immutable();
