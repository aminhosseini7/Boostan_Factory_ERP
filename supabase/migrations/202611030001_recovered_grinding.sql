-- Function body recovered verbatim from live pg_get_functiondef export.
-- Table bootstrap is reconstructed from that function's contract, not a full live DDL dump.
BEGIN;
ALTER TABLE public.grinding_records ADD COLUMN IF NOT EXISTS is_voided boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS voided_at timestamptz,
 ADD COLUMN IF NOT EXISTS voided_by uuid REFERENCES public.users(id),
 ADD COLUMN IF NOT EXISTS void_reason text,
 ADD COLUMN IF NOT EXISTS void_snapshot jsonb;
CREATE TABLE IF NOT EXISTS public.grinding_change_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), grinding_id uuid NOT NULL REFERENCES public.grinding_records(id),
 action text NOT NULL CHECK(action IN ('EDIT','VOID')), actor_id uuid NOT NULL REFERENCES public.users(id), reason text NOT NULL,
 before_grinding jsonb NOT NULL, after_grinding jsonb NOT NULL,
 before_material_transactions jsonb NOT NULL, before_financial_entries jsonb NOT NULL,
 after_material_transactions jsonb NOT NULL, after_financial_entries jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.grinding_change_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.grinding_change_audit FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.grinding_change_audit TO service_role;
CREATE OR REPLACE FUNCTION public.boostan_manager_change_grinding(p_grinding uuid, p_action text, p_payload jsonb, p_actor uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_old public.grinding_records%rowtype;
  v_new public.grinding_records%rowtype;
  v_before_material jsonb;
  v_before_finance jsonb;
  v_after_material jsonb;
  v_after_finance jsonb;
  v_material_count integer;
  v_finance_count integer;
  v_count integer;
  v_weight_each numeric;
  v_weight numeric;
  v_daily numeric;
  v_perkg numeric;
  v_cost numeric;
  v_mode text;
  v_action text := upper(btrim(coalesce(p_action,'')));
  v_reason text := btrim(coalesce(p_reason,''));
  v_id uuid;
  v_expected_weight numeric;
  v_expected_cost numeric;
BEGIN
  IF p_grinding IS NULL OR p_actor IS NULL OR v_action NOT IN ('EDIT','VOID') THEN
    RAISE EXCEPTION 'شناسه آسیاب یا نوع عملیات معتبر نیست';
  END IF;
  IF length(v_reason) NOT BETWEEN 6 AND 500 THEN
    RAISE EXCEPTION 'برای اصلاح یا ابطال دلیل ۶ تا ۵۰۰ حرفی ثبت کنید';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.users u WHERE u.id=p_actor AND u.is_active=true AND u.role='MANAGER'
  ) THEN RAISE EXCEPTION 'فقط مدیر فعال مجاز به اصلاح سوابق آسیاب است'; END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_grinding::text));
  SELECT * INTO v_old FROM public.grinding_records WHERE id=p_grinding FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'سابقه آسیاب یافت نشد'; END IF;
  IF v_old.is_voided THEN RAISE EXCEPTION 'این آسیاب قبلاً ابطال شده است'; END IF;
  IF v_old.input_material_id IS NULL OR v_old.output_material_id IS NULL THEN
    RAISE EXCEPTION 'شناسه مواد مرتبط ناقص است؛ برای جلوگیری از مغایرت، تغییر متوقف شد';
  END IF;

  IF p_payload IS NULL OR NOT (p_payload ? 'expectedTotalWeightKg') OR NOT (p_payload ? 'expectedTotalCost') THEN
    RAISE EXCEPTION 'اطلاعات نسخه اولیه رکورد برای کنترل همزمانی الزامی است';
  END IF;
  v_expected_weight := (p_payload->>'expectedTotalWeightKg')::numeric;
  v_expected_cost := (p_payload->>'expectedTotalCost')::numeric;
  IF v_old.total_weight IS DISTINCT FROM v_expected_weight OR v_old.labor_cost IS DISTINCT FROM v_expected_cost THEN
    RAISE EXCEPTION 'رکورد پس از بارگذاری صفحه تغییر کرده؛ صفحه را تازه‌سازی کنید';
  END IF;

  PERFORM 1 FROM public.material_transactions
    WHERE reference_type='GRINDING' AND reference_id=p_grinding FOR UPDATE;
  SELECT count(*),coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id),'[]'::jsonb)
    INTO v_material_count,v_before_material
    FROM public.material_transactions t
    WHERE t.reference_type='GRINDING' AND t.reference_id=p_grinding;
  IF v_material_count<>2 OR NOT EXISTS (
      SELECT 1 FROM public.material_transactions t WHERE t.reference_type='GRINDING' AND t.reference_id=p_grinding
        AND t.transaction_type='GRINDING_OUT' AND t.material_id=v_old.input_material_id AND t.quantity_kg=v_old.total_weight
    ) OR NOT EXISTS (
      SELECT 1 FROM public.material_transactions t WHERE t.reference_type='GRINDING' AND t.reference_id=p_grinding
        AND t.transaction_type='GRINDING_IN' AND t.material_id=v_old.output_material_id AND t.quantity_kg=v_old.total_weight
    ) THEN
    RAISE EXCEPTION 'تراکنش‌های مواد این آسیاب مغایرت دارند؛ اصلاح خودکار متوقف شد';
  END IF;

  PERFORM 1 FROM public.financial_entries WHERE source_type='GRINDING' AND source_id=p_grinding FOR UPDATE;
  SELECT count(*),coalesce(jsonb_agg(to_jsonb(f) ORDER BY f.id),'[]'::jsonb)
    INTO v_finance_count,v_before_finance
    FROM public.financial_entries f WHERE f.source_type='GRINDING' AND f.source_id=p_grinding;
  IF (v_old.labor_cost>0 AND v_finance_count<>1) OR (v_old.labor_cost=0 AND v_finance_count<>0)
     OR EXISTS (SELECT 1 FROM public.financial_entries f WHERE f.source_type='GRINDING' AND f.source_id=p_grinding
       AND (f.entry_kind<>'GRINDING_COST' OR f.direction<>'OUT' OR f.amount<>v_old.labor_cost)) THEN
    RAISE EXCEPTION 'سند مالی این آسیاب مغایرت دارد؛ اصلاح خودکار متوقف شد';
  END IF;

  IF v_action='VOID' THEN
    -- Remove only the verified postings belonging to this erroneous source.
    -- Original document survives as a tombstone; exact postings survive in the audit snapshot.
    DELETE FROM public.material_transactions WHERE reference_type='GRINDING' AND reference_id=p_grinding;
    DELETE FROM public.financial_entries WHERE source_type='GRINDING' AND source_id=p_grinding;
    -- Neutralize the tombstone monetary and material values as well: existing SQL
    -- costing views sum grinding_records directly and do not know is_voided.
    -- Original values remain in void_snapshot and immutable audit snapshots.
    UPDATE public.grinding_records SET
      is_voided=true,voided_at=now(),voided_by=p_actor,void_reason=v_reason,
      void_snapshot=to_jsonb(v_old),
      defective_count=0,approx_weight_each=0,bag_count=0,bag_weight_kg=0,
      labor_cost=0,daily_cost=0,cost_per_kg=0
      WHERE id=p_grinding RETURNING * INTO v_new;
  ELSE
    IF p_payload->>'bagCount' IS NULL OR p_payload->>'bagWeightKg' IS NULL THEN
      RAISE EXCEPTION 'تعداد گونی و وزن الزامی است';
    END IF;
    v_count := (p_payload->>'bagCount')::integer;
    v_weight_each := (p_payload->>'bagWeightKg')::numeric;
    v_mode := upper(coalesce(p_payload->>'costMode',''));
    v_daily := coalesce(nullif(p_payload->>'dailyCost','')::numeric,0);
    v_perkg := coalesce(nullif(p_payload->>'costPerKg','')::numeric,0);
    IF v_count<1 OR v_count>1000000 OR v_weight_each<=0 OR v_weight_each>1000000
       OR v_weight_each<>round(v_weight_each,3) THEN
      RAISE EXCEPTION 'تعداد گونی یا وزن هر گونی معتبر نیست؛ وزن حداکثر ۳ رقم اعشار دارد';
    END IF;
    IF v_mode NOT IN ('DAILY','PER_KG') OR v_daily<0 OR v_perkg<0 THEN
      RAISE EXCEPTION 'روش یا نرخ هزینه آسیاب معتبر نیست';
    END IF;
    IF v_daily<>round(v_daily,2) OR v_perkg<>round(v_perkg,2) THEN
      RAISE EXCEPTION 'مبلغ هزینه حداکثر ۲ رقم اعشار دارد';
    END IF;
    v_weight := v_count*v_weight_each;
    v_cost := round(CASE WHEN v_mode='PER_KG' THEN v_weight*v_perkg ELSE v_daily END,2);
    IF v_cost<0 OR v_cost>=10000000000000000 THEN
      RAISE EXCEPTION 'مبلغ نهایی آسیاب معتبر نیست';
    END IF;

    UPDATE public.grinding_records SET
      defective_count=v_count,approx_weight_each=v_weight_each,
      bag_count=v_count,bag_weight_kg=v_weight_each,
      cost_mode=v_mode,
      daily_cost=CASE WHEN v_mode='DAILY' THEN v_daily ELSE 0 END,
      cost_per_kg=CASE WHEN v_mode='PER_KG' THEN v_perkg ELSE 0 END,
      labor_cost=v_cost,
      note=nullif(btrim(coalesce(p_payload->>'note','')),'')
      WHERE id=p_grinding RETURNING * INTO v_new;
    -- Update the original transfer in place: preserve the event timestamp and chain of cost calculations.
    UPDATE public.material_transactions SET quantity_kg=v_new.total_weight
      WHERE reference_type='GRINDING' AND reference_id=p_grinding;
    IF v_cost>0 AND v_finance_count=1 THEN
      UPDATE public.financial_entries SET amount=v_cost
      WHERE source_type='GRINDING' AND source_id=p_grinding;
    ELSIF v_cost=0 AND v_finance_count=1 THEN
      DELETE FROM public.financial_entries WHERE source_type='GRINDING' AND source_id=p_grinding;
    ELSIF v_cost>0 AND v_finance_count=0 THEN
      INSERT INTO public.financial_entries(
        entry_kind,direction,amount,cash_effect,source_type,source_id,occurred_at,created_by,description
      ) VALUES('GRINDING_COST','OUT',v_cost,true,'GRINDING',p_grinding,v_old.ground_at,p_actor,'هزینه آسیاب – اصلاح مدیریتی');
    END IF;
  END IF;

  SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id),'[]'::jsonb) INTO v_after_material
    FROM public.material_transactions t WHERE t.reference_type='GRINDING' AND t.reference_id=p_grinding;
  SELECT coalesce(jsonb_agg(to_jsonb(f) ORDER BY f.id),'[]'::jsonb) INTO v_after_finance
    FROM public.financial_entries f WHERE f.source_type='GRINDING' AND f.source_id=p_grinding;

  INSERT INTO public.grinding_change_audit(
    grinding_id,action,actor_id,reason,before_grinding,after_grinding,
    before_material_transactions,before_financial_entries,after_material_transactions,after_financial_entries
  ) VALUES(
    p_grinding,v_action,p_actor,v_reason,to_jsonb(v_old),to_jsonb(v_new),
    v_before_material,v_before_finance,v_after_material,v_after_finance
  ) RETURNING id INTO v_id;

  INSERT INTO public.activity_logs(user_id,action,entity_type,entity_id,details)
  VALUES(p_actor,CASE WHEN v_action='VOID' THEN 'VOID_GRINDING' ELSE 'EDIT_GRINDING' END,
    'GRINDING',p_grinding,
    jsonb_build_object('auditId',v_id,'reason',v_reason,
      'oldWeightKg',v_old.total_weight,'newWeightKg',CASE WHEN v_action='VOID' THEN 0 ELSE v_new.total_weight END,
      'oldCost',v_old.labor_cost,'newCost',CASE WHEN v_action='VOID' THEN 0 ELSE v_new.labor_cost END));

  RETURN jsonb_build_object('id',p_grinding,'action',v_action,'auditId',v_id,
    'isVoided',v_new.is_voided,'oldWeightKg',v_old.total_weight,
    'newWeightKg',CASE WHEN v_action='VOID' THEN 0 ELSE v_new.total_weight END,
    'oldCost',v_old.labor_cost,
    'newCost',CASE WHEN v_action='VOID' THEN 0 ELSE v_new.labor_cost END);
END;
$function$;
REVOKE ALL ON FUNCTION public.boostan_manager_change_grinding(uuid,text,jsonb,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.boostan_manager_change_grinding(uuid,text,jsonb,uuid,text) TO service_role;
COMMIT;
