-- The dynamic code belongs to the original authenticated creation only.
ALTER TABLE sgci.external_adapter_state ADD COLUMN qr_data text
  CHECK (octet_length(qr_data) BETWEEN 1 AND 2048);
