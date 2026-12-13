-- ONE result; read-only. Export as JSON/CSV. Do not send private customer records.
SELECT jsonb_build_object(
 'expense_date_column', EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='expenses' AND column_name='effective_start_date' AND data_type='date'),
 'grinding_correction_function', to_regprocedure('public.boostan_manager_change_grinding(uuid,text,jsonb,uuid,text)') IS NOT NULL,
 'grinding_audit_table', to_regclass('public.grinding_change_audit') IS NOT NULL,
 'grinding_void_column', EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='grinding_records' AND column_name='is_voided'),
 'public_create_anon',has_schema_privilege('anon','public','CREATE'),
 'public_create_authenticated',has_schema_privilege('authenticated','public','CREATE'),
 'open_shifts',(SELECT count(*) FROM public.shift_runs WHERE status<>'FINALIZED'),
 'open_previous_runs',(SELECT count(*) FROM public.shift_runs WHERE status<>'FINALIZED' AND end_counter IS NOT NULL),
 'counts',jsonb_build_object('sales',(SELECT count(*) FROM public.sales),'payments',(SELECT count(*) FROM public.payments),'inventory_transactions',(SELECT count(*) FROM public.inventory_transactions),'material_transactions',(SELECT count(*) FROM public.material_transactions),'financial_entries',(SELECT count(*) FROM public.financial_entries),'expenses',(SELECT count(*) FROM public.expenses),'grinding_records',(SELECT count(*) FROM public.grinding_records),'production_records',(SELECT count(*) FROM public.production_records)),
 'rls',(SELECT jsonb_agg(jsonb_build_object('table',c.relname,'rls',c.relrowsecurity,'anon_select',has_table_privilege('anon',c.oid,'SELECT'),'authenticated_select',has_table_privilege('authenticated',c.oid,'SELECT')) ORDER BY c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') ),
 'standard_cost_view',pg_get_viewdef('public.v_final_product_standard_cost'::regclass,true)
) AS preflight;
