-- The summary filters by confirmation, independently of the registration listing.
CREATE INDEX sales_confirmed_period ON sgci.sales (confirmed_at)
  WHERE state='CONFIRMADA';
