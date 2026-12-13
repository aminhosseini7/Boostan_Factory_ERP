BEGIN;
SET LOCAL lock_timeout='10s';
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS correction_version integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS is_voided boolean NOT NULL DEFAULT false;
ALTER TABLE public.factory_fixed_assets ADD COLUMN IF NOT EXISTS correction_version integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS is_voided boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS public.manager_document_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), entity_type text NOT NULL, entity_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES public.users(id), action text NOT NULL, reason text NOT NULL,
 before_data jsonb NOT NULL, after_data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.manager_document_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.manager_document_audit FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.manager_document_audit TO service_role;
CREATE OR REPLACE FUNCTION public.boostan_correct_expense(p_id uuid,p_actor uuid,p_action text,p_expected integer,p_payload jsonb,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e public.expenses%ROWTYPE; a public.expenses%ROWTYPE; f public.financial_entries%ROWTYPE; cnt integer; before_fin jsonb; after_fin jsonb; v_amount numeric; v_type text; v_months integer; v_date date;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.users WHERE id=p_actor AND role='MANAGER' AND is_active) THEN RAISE EXCEPTION 'فقط مدیر مجاز است'; END IF;
 IF p_action NOT IN ('EDIT','VOID','DATE') OR p_expected IS NULL OR length(btrim(coalesce(p_reason,''))) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'نسخه سند و علت معتبر الزامی است'; END IF;
 SELECT * INTO e FROM public.expenses WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR e.is_voided OR e.correction_version<>p_expected THEN RAISE EXCEPTION 'هزینه تغییر کرده یا ابطال شده است؛ صفحه را تازه کنید'; END IF;
 PERFORM 1 FROM public.financial_entries WHERE source_type='EXPENSE' AND source_id=p_id FOR UPDATE;
 SELECT count(*),coalesce(jsonb_agg(to_jsonb(x)),'[]') INTO cnt,before_fin FROM public.financial_entries x WHERE source_type='EXPENSE' AND source_id=p_id;
 SELECT * INTO f FROM public.financial_entries WHERE source_type='EXPENSE' AND source_id=p_id LIMIT 1;
 IF cnt>1 OR (cnt=0 AND e.amount<>0) OR (cnt=1 AND (f.entry_kind<>'FACTORY_EXPENSE' OR f.direction<>'OUT' OR NOT f.cash_effect OR f.amount<>e.amount)) THEN RAISE EXCEPTION 'سند مالی هزینه مغایرت دارد؛ اصلاح متوقف شد'; END IF;
 IF p_action='VOID' THEN
  UPDATE public.expenses SET is_voided=true,amount=0,correction_version=correction_version+1 WHERE id=p_id RETURNING * INTO a;
 ELSIF p_action='DATE' THEN
  v_date:=(p_payload->>'effectiveStartDate')::date;
  IF v_date IS NULL OR v_date>(now() AT TIME ZONE 'Asia/Tehran')::date THEN RAISE EXCEPTION 'تاریخ تعلق معتبر نیست'; END IF;
  UPDATE public.expenses SET effective_start_date=v_date,correction_version=correction_version+1 WHERE id=p_id RETURNING * INTO a;
 ELSE
  v_amount:=(p_payload->>'amount')::numeric; v_type:=p_payload->>'costType'; v_months:=(p_payload->>'allocationMonths')::int;v_date:=(p_payload->>'effectiveStartDate')::date;
  IF v_amount IS NULL OR v_amount::text IN ('NaN','Infinity','-Infinity') OR v_amount<0 OR v_amount<>round(v_amount,2) OR coalesce(v_type,'') NOT IN ('NORMAL','HEAVY') OR v_months IS NULL OR (v_type='NORMAL' AND v_months<>1) OR (v_type='HEAVY' AND v_months NOT BETWEEN 2 AND 120) OR length(btrim(coalesce(p_payload->>'title',''))) NOT BETWEEN 1 AND 200 OR coalesce(p_payload->>'category','') NOT IN ('SALARY','ELECTRICITY','WATER','OIL','REPAIR','PARTS','TRANSPORT','RENT','OTHER') OR v_date IS NULL OR v_date>(now() AT TIME ZONE 'Asia/Tehran')::date THEN RAISE EXCEPTION 'اطلاعات هزینه معتبر نیست'; END IF;
  UPDATE public.expenses SET title=btrim(p_payload->>'title'),amount=v_amount,category=p_payload->>'category',cost_type=v_type,allocation_months=v_months,effective_start_date=v_date,note=p_payload->>'note',correction_version=correction_version+1 WHERE id=p_id RETURNING * INTO a;
 END IF;
 IF p_action<>'DATE' THEN
  IF cnt=1 THEN UPDATE public.financial_entries SET amount=a.amount WHERE id=f.id;
  ELSIF a.amount>0 THEN INSERT INTO public.financial_entries(entry_kind,direction,amount,cash_effect,source_type,source_id,occurred_at,created_by,description) VALUES('FACTORY_EXPENSE','OUT',a.amount,true,'EXPENSE',p_id,e.expense_date,p_actor,a.title); END IF;
 END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') INTO after_fin FROM public.financial_entries x WHERE source_type='EXPENSE' AND source_id=p_id;
 INSERT INTO public.manager_document_audit(entity_type,entity_id,actor_id,action,reason,before_data,after_data) VALUES('EXPENSE',p_id,p_actor,p_action,p_reason,jsonb_build_object('document',to_jsonb(e),'finance',before_fin),jsonb_build_object('document',to_jsonb(a),'finance',after_fin));
 INSERT INTO public.activity_logs(user_id,action,entity_type,entity_id,details) VALUES(p_actor,'CORRECT_EXPENSE','EXPENSE',p_id,jsonb_build_object('action',p_action,'reason',p_reason));
 RETURN to_jsonb(a);
END $$;
CREATE OR REPLACE FUNCTION public.boostan_correct_asset(p_id uuid,p_actor uuid,p_action text,p_expected integer,p_payload jsonb,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.factory_fixed_assets%ROWTYPE; b public.factory_fixed_assets%ROWTYPE; v_cost numeric; v_residual numeric;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.users WHERE id=p_actor AND role='MANAGER' AND is_active) THEN RAISE EXCEPTION 'فقط مدیر مجاز است'; END IF;
 IF p_action NOT IN ('EDIT','VOID') OR p_expected IS NULL OR length(btrim(coalesce(p_reason,''))) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'نسخه سند و علت معتبر الزامی است'; END IF;
 SELECT * INTO a FROM public.factory_fixed_assets WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR a.is_voided OR a.correction_version<>p_expected THEN RAISE EXCEPTION 'دارایی تغییر کرده یا ابطال شده است؛ صفحه را تازه کنید'; END IF;
 IF p_action='VOID' THEN UPDATE public.factory_fixed_assets SET is_voided=true,correction_version=correction_version+1 WHERE id=p_id RETURNING * INTO b;
 ELSE
  v_cost:=(p_payload->>'cost')::numeric;v_residual:=(p_payload->>'residual')::numeric;
  IF v_cost IS NULL OR v_residual IS NULL OR v_cost::text IN ('NaN','Infinity','-Infinity') OR v_residual::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'مبلغ معتبر نیست'; END IF;
  UPDATE public.factory_fixed_assets SET code=btrim(p_payload->>'code'),name=btrim(p_payload->>'name'),acquisition_cost=v_cost,residual_value=v_residual,in_service_date=(p_payload->>'inServiceDate')::date,useful_months=(p_payload->>'months')::int,note=p_payload->>'note',correction_version=correction_version+1 WHERE id=p_id RETURNING * INTO b;
 END IF;
 INSERT INTO public.manager_document_audit(entity_type,entity_id,actor_id,action,reason,before_data,after_data) VALUES('FIXED_ASSET',p_id,p_actor,p_action,p_reason,to_jsonb(a),to_jsonb(b));
 INSERT INTO public.activity_logs(user_id,action,entity_type,entity_id,details) VALUES(p_actor,'CORRECT_ASSET','FIXED_ASSET',p_id,jsonb_build_object('action',p_action,'reason',p_reason));
 RETURN to_jsonb(b);
END $$;
REVOKE ALL ON FUNCTION public.boostan_correct_expense(uuid,uuid,text,integer,jsonb,text),public.boostan_correct_asset(uuid,uuid,text,integer,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.boostan_correct_expense(uuid,uuid,text,integer,jsonb,text),public.boostan_correct_asset(uuid,uuid,text,integer,jsonb,text) TO service_role;
COMMIT;
