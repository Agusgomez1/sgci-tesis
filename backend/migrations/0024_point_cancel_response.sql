-- NULL preserves unclassified historical and unfinished cancellation attempts.
ALTER TABLE sgci.external_command_attempts ADD COLUMN point_cancel_saw_202 boolean
  CHECK (point_cancel_saw_202 IS NULL OR (kind = 'CANCEL' AND finished_at IS NOT NULL));
