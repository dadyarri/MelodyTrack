-- The writable family views keep their operation column bound to the original
-- value. This preserves replay comparisons and the existing key scope.
ALTER TABLE public.command_receipts RENAME COLUMN operation TO replay_operation;

ALTER TABLE public.command_receipts
    ADD COLUMN operation text GENERATED ALWAYS AS (
        CASE family
            WHEN 'vacation' THEN CASE replay_operation
                WHEN 'staff-vacation-created' THEN 'vacation.create-staff'
                WHEN 'client-vacation-created' THEN 'vacation.create-client'
                WHEN 'request-created' THEN 'vacation-request.create'
                WHEN 'change-request-created' THEN 'vacation-request.create'
                WHEN 'deletion-request-created' THEN 'vacation-request.create'
                ELSE replay_operation
            END
            WHEN 'working_schedule' THEN CASE replay_operation
                WHEN 'CreateRequest' THEN 'working-schedule-request.create'
                WHEN 'EditRequest' THEN 'working-schedule-request.edit'
                WHEN 'WithdrawRequest' THEN 'working-schedule-request.withdraw'
                WHEN 'RejectRequest' THEN 'working-schedule-request.reject'
                WHEN 'ApproveRequest' THEN 'working-schedule-request.approve'
                WHEN 'ApplyDirect' THEN 'working-schedule.apply-direct'
                ELSE replay_operation
            END
            ELSE replay_operation
        END
    ) STORED NOT NULL;

COMMENT ON COLUMN public.command_receipts.operation IS
    'Canonical operation code for reporting. Codes without a confirmed mapping are preserved.';
COMMENT ON COLUMN public.command_receipts.replay_operation IS
    'Original operation code exposed by the writable family views for command replay.';
