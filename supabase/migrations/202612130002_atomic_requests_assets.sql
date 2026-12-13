-- Atomic idempotency for manager operations; separate non-posting asset register.
BEGIN;
SET LOCAL lock_timeout='10s';
DO $$ BEGIN IF has_schema_privilege('anon','public','CREATE') OR has_schema_privilege('authenticated','public','CREATE') THEN RAISE EXCEPTION 'Unsafe CREATE privilege on public schema; review before migration'; END IF; END; $$;
CREATE TABLE IF NOT EXISTS public.manager_operation_requests (
 request_id uuid PRIMARY KEY, actor uuid NOT NULL REFERENCES public.users(id),
 operation text NOT NULL, payload jsonb NOT NULL, result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.manager_operation_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.manager_operation_requests FROM PUBLIC,anon,authenticated;
-- Asset register is non-posting by design. Existing expense / cash records stay intact.
CREATE TABLE IF NOT EXISTS public.factory_fixed_assets (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL UNIQUE CHECK(length(trim(code)) BETWEEN 1 AND 80),
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 200),
 acquisition_cost numeric(18,2) NOT NULL CHECK(acquisition_cost>0),
 residual_value numeric(18,2) NOT NULL CHECK(residual_value>=0 AND residual_value<=acquisition_cost),
 in_service_date date NOT NULL, useful_months integer NOT NULL CHECK(useful_months BETWEEN 1 AND 600),
 note text, created_by uuid NOT NULL REFERENCES public.users(id), created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.factory_fixed_assets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.factory_fixed_assets FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.factory_fixed_assets TO service_role;
CREATE OR REPLACE FUNCTION public.boostan_register_asset(p_payload jsonb,p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.factory_fixed_assets%ROWTYPE;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.users WHERE id=p_actor AND role='MANAGER' AND is_active) THEN RAISE EXCEPTION 'فقط مدیر مجاز است'; END IF;
 INSERT INTO public.factory_fixed_assets(code,name,acquisition_cost,residual_value,in_service_date,useful_months,note,created_by)
 VALUES(trim(p_payload->>'code'),trim(p_payload->>'name'),(p_payload->>'cost')::numeric,(p_payload->>'residual')::numeric,(p_payload->>'inServiceDate')::date,(p_payload->>'months')::integer,p_payload->>'note',p_actor) RETURNING * INTO a;
 INSERT INTO public.activity_logs(user_id,action,entity_type,entity_id,details) VALUES(p_actor,'REGISTER_ASSET','FIXED_ASSET',a.id,to_jsonb(a));
 RETURN to_jsonb(a);
END; $$;
CREATE OR REPLACE FUNCTION public.boostan_manager_create_once(p_request uuid,p_operation text,p_payload jsonb,p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='public',pg_temp AS $$
DECLARE prior public.manager_operation_requests%ROWTYPE; v_result jsonb; e public.expenses%ROWTYPE; v_weight numeric; v_cost numeric; v_mode text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.users WHERE id=p_actor AND role='MANAGER' AND is_active) THEN RAISE EXCEPTION 'فقط مدیر مجاز است'; END IF;
 IF p_request IS NULL OR p_payload IS NULL OR p_operation NOT IN ('GRINDING','PURCHASE','PAYMENT','EXPENSE','RETURN','ASSET') THEN RAISE EXCEPTION 'درخواست معتبر الزامی است'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('manager-request:'||p_request::text,0));
 SELECT * INTO prior FROM public.manager_operation_requests WHERE request_id=p_request;
 IF FOUND THEN
  IF prior.actor<>p_actor OR prior.operation<>p_operation OR (CASE WHEN p_operation='GRINDING' THEN (prior.payload-'duplicateOverride')<>(p_payload-'duplicateOverride') ELSE prior.payload<>p_payload END) THEN RAISE EXCEPTION 'شناسه درخواست قبلاً برای عملیات دیگری استفاده شده است'; END IF;
  RETURN prior.result;
 END IF;
 CASE p_operation
 WHEN 'GRINDING' THEN
  v_mode:=upper(coalesce(p_payload->>'costMode','DAILY'));
  v_weight:=(p_payload->>'bagCount')::numeric*(p_payload->>'bagWeightKg')::numeric;
  v_cost:=round(CASE WHEN v_mode='PER_KG' THEN v_weight*coalesce((p_payload->>'costPerKg')::numeric,0) ELSE coalesce((p_payload->>'dailyCost')::numeric,0) END,2);
  -- Serialize all grinding creates across browsers. Same physical job requires explicit override.
  PERFORM pg_advisory_xact_lock(hashtextextended('boostan:grinding-create',0));
  IF NOT coalesce((p_payload->>'duplicateOverride')::boolean,false) AND EXISTS(SELECT 1 FROM public.grinding_records WHERE NOT is_voided AND ground_at>=clock_timestamp()-interval '10 minutes' AND bag_count=(p_payload->>'bagCount')::numeric AND bag_weight_kg=(p_payload->>'bagWeightKg')::numeric AND cost_mode=v_mode AND labor_cost=v_cost) THEN
   RAISE EXCEPTION 'ثبت مشابه آسیاب در ده دقیقه اخیر وجود دارد؛ سوابق را بررسی کنید و فقط برای آسیاب مستقل تأیید کنید';
  END IF;
  v_result:=public.boostan_create_grinding(p_payload,p_actor);
 WHEN 'PURCHASE' THEN v_result:=public.boostan_create_purchase(p_payload,p_actor);
 WHEN 'PAYMENT' THEN v_result:=public.boostan_payment_with_discount((p_payload->>'customerId')::uuid,(p_payload->>'amount')::numeric,(p_payload->>'discountAmount')::numeric,p_payload->>'paymentMethod',p_actor,p_payload->>'note');
 WHEN 'RETURN' THEN v_result:=public.boostan_return_sale(p_payload,p_actor);
 WHEN 'EXPENSE' THEN
  INSERT INTO public.expenses(title,amount,category,cost_type,allocation_months,expense_date,effective_start_date,note,created_by)
  VALUES(p_payload->>'title',(p_payload->>'amount')::numeric,p_payload->>'category',p_payload->>'costType',(p_payload->>'allocationMonths')::integer,now(),(p_payload->>'effectiveStartDate')::date,p_payload->>'note',p_actor) RETURNING * INTO e;
  INSERT INTO public.activity_logs(user_id,action,entity_type,entity_id,details) VALUES(p_actor,'CREATE_EXPENSE','EXPENSE',e.id,p_payload);
  v_result:=jsonb_build_object('id',e.id,'title',e.title,'amount',e.amount,'category',e.category,'costType',e.cost_type,'allocationMonths',e.allocation_months,'expenseDate',e.expense_date,'effectiveStartDate',e.effective_start_date,'note',e.note);
 WHEN 'ASSET' THEN v_result:=public.boostan_register_asset(p_payload,p_actor);
 END CASE;
 INSERT INTO public.manager_operation_requests(request_id,actor,operation,payload,result) VALUES(p_request,p_actor,p_operation,p_payload,v_result);
 RETURN v_result;
END; $$;
REVOKE ALL ON FUNCTION public.boostan_manager_create_once(uuid,text,jsonb,uuid),public.boostan_register_asset(jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.boostan_manager_create_once(uuid,text,jsonb,uuid) TO service_role;
COMMIT;
