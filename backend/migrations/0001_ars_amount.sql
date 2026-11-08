-- No fixed numeric scale: reject fractional cents instead of silently rounding them.
-- Positivity and nullability belong to each future product/payment/expense column.
CREATE DOMAIN sgci.ars_amount AS numeric
  CHECK (VALUE NOT IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
    AND scale(VALUE) <= 2);
