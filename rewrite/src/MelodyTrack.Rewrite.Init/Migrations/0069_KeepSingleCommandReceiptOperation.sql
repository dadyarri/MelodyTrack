-- Keep the writable column that the views, key scope and checks already use.
-- Copy only the codes that 0068 resolved, leaving all fingerprints intact.
ALTER TABLE public.command_receipts DISABLE TRIGGER keep_command_receipts_immutable;

UPDATE public.command_receipts
SET replay_operation = operation
WHERE replay_operation <> operation;

ALTER TABLE public.command_receipts ENABLE TRIGGER keep_command_receipts_immutable;

ALTER TABLE public.command_receipts DROP COLUMN operation;
ALTER TABLE public.command_receipts RENAME COLUMN replay_operation TO operation;

COMMENT ON COLUMN public.command_receipts.operation IS
    'Canonical operation code. Codes without a confirmed mapping are preserved.';
