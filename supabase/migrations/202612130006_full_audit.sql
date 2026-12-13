BEGIN;
CREATE OR REPLACE FUNCTION public.boostan_full_audit_counts() RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
WITH g AS (
 SELECT r.id,r.total_weight,r.labor_cost,coalesce((SELECT sum(t.quantity_kg) FROM public.material_transactions t WHERE t.reference_type='GRINDING' AND t.reference_id=r.id AND t.transaction_type='GRINDING_OUT'),0) AS scrap_out,
 coalesce((SELECT sum(t.quantity_kg) FROM public.material_transactions t WHERE t.reference_type='GRINDING' AND t.reference_id=r.id AND t.transaction_type='GRINDING_IN'),0) AS raw_in,
 coalesce((SELECT sum(f.amount) FROM public.financial_entries f WHERE f.source_type='GRINDING' AND f.source_id=r.id AND f.entry_kind='GRINDING_COST' AND f.direction='OUT'),0) AS financial
 FROM public.grinding_records r WHERE NOT r.is_voided
), p AS (
 SELECT r.id,r.quantity,coalesce((SELECT sum(i.quantity) FROM public.inventory_transactions i WHERE i.reference_type='SHIFT_RUN' AND i.reference_id=r.shift_run_id AND i.transaction_type='PRODUCTION'),0) AS posted FROM public.production_records r WHERE r.shift_run_id IS NOT NULL
), s AS (
 SELECT r.id,r.total_amount,coalesce((SELECT sum(f.amount) FROM public.financial_entries f WHERE f.source_type='SALE' AND f.source_id=r.id AND f.entry_kind='SALE_REVENUE'),0) AS posted FROM public.sales r
), pay AS (
 SELECT r.id,r.amount,coalesce((SELECT sum(f.amount) FROM public.financial_entries f WHERE f.source_type='PAYMENT' AND f.source_id=r.id AND f.entry_kind='CUSTOMER_RECEIPT'),0) AS posted FROM public.payments r
)
 , sale_lines AS (
 SELECT sale_id,product_id,sum(quantity) qty FROM public.sale_items GROUP BY 1,2
 ), sale_moves AS (
 SELECT reference_id sale_id,product_id,sum(quantity) qty FROM public.inventory_transactions WHERE reference_type='SALE' AND transaction_type='SALE' GROUP BY 1,2
 ), line_errors AS (
 SELECT coalesce(a.sale_id,b.sale_id) sale_id FROM sale_lines a FULL JOIN sale_moves b USING(sale_id,product_id) WHERE coalesce(a.qty,0)<>coalesce(b.qty,0)
 )
SELECT jsonb_build_object('sale_stock_line_mismatches',(SELECT count(*) FROM line_errors),'grinding_mismatches' ,(SELECT count(*) FROM g WHERE total_weight<>scrap_out OR total_weight<>raw_in OR labor_cost<>financial),'production_stock_mismatches',(SELECT count(*) FROM p WHERE quantity<>posted),'sales_revenue_mismatches',(SELECT count(*) FROM s WHERE total_amount<>posted),'payment_ledger_mismatches',(SELECT count(*) FROM pay WHERE amount<>posted),'negative_product_stocks',(SELECT count(*) FROM public.v_inventory_stock WHERE stock<0),'negative_material_stocks',(SELECT count(*) FROM public.v_material_stock WHERE stock_kg<0),'negative_customer_balances',(SELECT count(*) FROM public.v_customer_balances WHERE balance<0),'possible_duplicate_grind_pairs',(SELECT count(*) FROM public.grinding_records a JOIN public.grinding_records b ON a.id<b.id AND NOT a.is_voided AND NOT b.is_voided AND a.bag_count=b.bag_count AND a.bag_weight_kg=b.bag_weight_kg AND a.labor_cost=b.labor_cost AND abs(extract(epoch FROM (a.ground_at-b.ground_at)))<=600));
$$;
REVOKE ALL ON FUNCTION public.boostan_full_audit_counts() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.boostan_full_audit_counts() TO service_role;
COMMIT;
