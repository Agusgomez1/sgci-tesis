-- Provisional: round once at document level. Distribute residual cents by
-- descending fractional remainder, then immutable product UUID.
CREATE OR REPLACE FUNCTION sgci.fiscal_amounts(target uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH amounts AS (
   SELECT product_id,product_code,product_name,quantity,unit_price,subtotal,
          (subtotal*100)::numeric AS gross
   FROM sgci.sale_lines WHERE revision_id=target
 ), allocation AS (
   SELECT *,trunc(gross*100/121) AS floor_net,
          row_number() OVER (ORDER BY mod(gross*100,121) DESC,product_id) AS priority,
          round(sum(gross) OVER ()*100/121)-sum(trunc(gross*100/121)) OVER () AS residual
   FROM amounts
 ), lines AS (
   SELECT *, floor_net + (priority<=residual)::int AS net FROM allocation
 )
 SELECT jsonb_build_object('policy','IVA21-documento-restos-v1','currency','ARS','rate','21',
    'gross',round(sum(gross)/100,2)::text,'base',round(sum(net)/100,2)::text,
    'vat',round(sum(gross-net)/100,2)::text,'lines',jsonb_agg(jsonb_build_object(
      'product',product_id,'code',product_code,'name',product_name,'quantity',quantity,'price',round(unit_price,2)::text,
      'gross',round(subtotal,2)::text,'base',round(net/100,2)::text,'vat',round((gross-net)/100,2)::text) ORDER BY product_id))
 FROM lines
$$;


REVOKE ALL ON FUNCTION sgci.fiscal_amounts(uuid) FROM PUBLIC;
