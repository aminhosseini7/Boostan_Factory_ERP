-- Read-only reporting routine. No changes to sales, returns, stock or financial postings.
BEGIN;
SET LOCAL lock_timeout='10s';

CREATE OR REPLACE FUNCTION public.boostan_dashboard_hourly_sales(p_actor uuid,p_from date,p_to date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 v_rows jsonb;
 v_start timestamptz;
 v_end timestamptz;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER']);
 IF p_from IS NULL OR p_to IS NULL OR p_from>p_to OR p_to>(clock_timestamp() AT TIME ZONE 'Asia/Tehran')::date THEN
  RAISE EXCEPTION 'بازه زمانی گزارش معتبر نیست' USING ERRCODE='22023';
 END IF;
 v_start:=p_from::timestamp AT TIME ZONE 'Asia/Tehran';
 v_end:=(p_to+1)::timestamp AT TIME ZONE 'Asia/Tehran';

 -- A sale belongs to its actual recorder and original local sale hour.
 -- Returns are attributed to that same original invoice, through report end only.
 -- Keep the existing dashboard event-date financial figures unchanged.
 WITH invoices AS (
  SELECT s.id,s.entered_by AS seller_id,u.full_name AS seller_name,
    extract(hour FROM s.sold_at AT TIME ZONE 'Asia/Tehran')::integer AS hour,
    s.total_amount-coalesce(r.amount,0) AS net_amount,
    coalesce(i.quantity,0)-coalesce(ri.quantity,0) AS net_quantity,
    coalesce(r.cancelled,false) AS cancelled
  FROM public.sales s
  JOIN public.users u ON u.id=s.entered_by
  LEFT JOIN LATERAL (
    SELECT sum(si.quantity) AS quantity FROM public.sale_items si WHERE si.sale_id=s.id
  ) i ON true
  LEFT JOIN LATERAL (
    SELECT sum(sr.amount_reduction) AS amount,bool_or(sr.return_type='CANCEL') AS cancelled
    FROM public.sale_returns sr WHERE sr.sale_id=s.id AND sr.returned_at<v_end
  ) r ON true
  LEFT JOIN LATERAL (
    SELECT sum(sri.quantity) AS quantity
    FROM public.sale_items si
    JOIN public.sale_return_items sri ON sri.sale_item_id=si.id
    JOIN public.sale_returns sr ON sr.id=sri.sale_return_id AND sr.sale_id=s.id
    WHERE si.sale_id=s.id AND sr.returned_at<v_end
  ) ri ON true
  WHERE s.sold_at>=v_start AND s.sold_at<v_end
 ), grouped AS (
   SELECT seller_id,seller_name,hour,sum(net_amount) AS net_amount,sum(net_quantity) AS net_quantity,
     count(*) FILTER (WHERE net_quantity>0 AND NOT cancelled) AS invoice_count
   FROM invoices GROUP BY seller_id,seller_name,hour
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'sellerId',seller_id,'sellerName',seller_name,'hour',hour,
  'netAmount',net_amount,'netQuantity',net_quantity,'invoiceCount',invoice_count
 ) ORDER BY hour,seller_id),'[]'::jsonb) INTO v_rows FROM grouped;
 RETURN v_rows;
END $$;

REVOKE ALL ON FUNCTION public.boostan_dashboard_hourly_sales(uuid,date,date) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.boostan_dashboard_hourly_sales(uuid,date,date) TO service_role;
COMMIT;
