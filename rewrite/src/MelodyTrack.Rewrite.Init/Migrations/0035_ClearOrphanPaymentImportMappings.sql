SELECT pg_advisory_xact_lock(5572151795415338320);

DELETE FROM public.import_id_map AS mapping
WHERE mapping.source_table = 'Payments'
  AND NOT EXISTS (
      SELECT 1
      FROM public.payments AS payment
      WHERE payment.id = mapping.target_id
  );
