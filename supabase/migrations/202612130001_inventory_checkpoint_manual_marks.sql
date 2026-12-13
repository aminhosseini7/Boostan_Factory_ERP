-- Boostan: additive, no historical stock or financial restatement.
BEGIN;
SET LOCAL lock_timeout='10s';
CREATE TABLE IF NOT EXISTS public.sale_manual_marks (
 sale_id uuid PRIMARY KEY REFERENCES public.sales(id) ON DELETE CASCADE,
 marked boolean NOT NULL DEFAULT false,
 marked_by uuid NOT NULL REFERENCES public.users(id),
 marked_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.inventory_stocktake_checkpoints (
 id uuid PRIMARY KEY,
 product_id uuid NOT NULL REFERENCES public.products(id),
 shift_run_id uuid REFERENCES public.shift_runs(id),
 counter_at_count numeric(18,0), defects_at_count numeric(18,0),
 pending_good numeric(18,3) NOT NULL CHECK(pending_good>=0),
 posted_stock numeric(18,3) NOT NULL,
 counted_stock numeric(18,3) NOT NULL CHECK(counted_stock>=0),
 delta numeric(18,3) NOT NULL,
 movement_id uuid REFERENCES public.inventory_transactions(id),
 actor uuid NOT NULL REFERENCES public.users(id), note text NOT NULL,
 request_payload jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(delta=counted_stock-posted_stock-pending_good)
);
CREATE INDEX IF NOT EXISTS idx_stocktake_run ON public.inventory_stocktake_checkpoints(shift_run_id,created_at DESC);
ALTER TABLE public.sale_manual_marks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_stocktake_checkpoints ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sale_manual_marks,public.inventory_stocktake_checkpoints FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.sale_manual_marks,public.inventory_stocktake_checkpoints TO service_role;
CREATE OR REPLACE FUNCTION public.boostan_mark_sale_manual(p_sale uuid,p_customer uuid,p_marked boolean,p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.users WHERE id=p_actor AND role='MANAGER' AND is_active) THEN RAISE EXCEPTION 'فقط مدیر مجاز است'; END IF;
 IF p_marked IS NULL OR NOT EXISTS (SELECT 1 FROM public.sales WHERE id=p_sale AND customer_id=p_customer) THEN RAISE EXCEPTION 'فاکتور معتبر نیست'; END IF;
 INSERT INTO public.sale_manual_marks(sale_id,marked,marked_by,marked_at) VALUES(p_sale,p_marked,p_actor,clock_timestamp())
 ON CONFLICT(sale_id) DO UPDATE SET marked=excluded.marked,marked_by=excluded.marked_by,marked_at=excluded.marked_at;
 INSERT INTO public.activity_logs(user_id,action,entity_type,entity_id,details) VALUES(p_actor,'MANUAL_SALE_MARK','SALE',p_sale,jsonb_build_object('marked',p_marked));
 RETURN jsonb_build_object('id',p_sale,'manualSettled',p_marked);
END; $$;
-- Context includes *all* unfinalized runs for the product. An older unfinished
-- run with a closing counter is deliberately blocked until finalized.
CREATE OR REPLACE FUNCTION public.boostan_stocktake_context(p_product uuid,p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.shift_runs%ROWTYPE; v_stock numeric; v_count bigint; v_pending int; v_last jsonb; v_signature text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.users WHERE id=p_actor AND role='MANAGER' AND is_active) THEN RAISE EXCEPTION 'فقط مدیر مجاز است'; END IF;
 SELECT stock INTO v_stock FROM public.v_inventory_stock WHERE product_id=p_product;
 IF NOT FOUND THEN RAISE EXCEPTION 'محصول فعال پیدا نشد'; END IF;
 SELECT count(*) INTO v_pending FROM public.shift_runs WHERE product_id=p_product AND status<>'FINALIZED';
 SELECT * INTO r FROM public.shift_runs WHERE product_id=p_product AND status<>'FINALIZED' ORDER BY started_at DESC,id DESC LIMIT 1;
 SELECT count(*),md5(coalesce(string_agg(id::text||':'||transaction_type||':'||quantity::text,',' ORDER BY id),'')) INTO v_count,v_signature FROM public.inventory_transactions WHERE product_id=p_product;
 SELECT jsonb_build_object('id',id,'counter',counter_at_count,'defects',defects_at_count,'good',pending_good,'countedStock',counted_stock,'countedAt',created_at) INTO v_last FROM public.inventory_stocktake_checkpoints WHERE shift_run_id=r.id ORDER BY created_at DESC,id DESC LIMIT 1;
 RETURN jsonb_build_object('productId',p_product,'postedStock',v_stock,'ledgerCount',v_count,'ledgerSignature',v_signature,'runId',r.id,'startCounter',r.start_counter,'recordedDefects',r.defects,'lastCheckpoint',v_last,'blocked',v_pending>1 OR (v_pending=1 AND (r.end_counter IS NOT NULL OR r.production_record_id IS NOT NULL)));
END; $$;
CREATE OR REPLACE FUNCTION public.boostan_stocktake_checkpoint(p_payload jsonb,p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_id uuid:=(p_payload->>'requestId')::uuid; v_product uuid:=(p_payload->>'productId')::uuid; v_run uuid; v_actual numeric:=(p_payload->>'actualStock')::numeric; v_counter numeric; v_defects numeric; v_good numeric:=0; v_delta numeric; v_stock numeric; v_context jsonb; v_last jsonb; v_move uuid; v_note text:=trim(coalesce(p_payload->>'note','')); old public.inventory_stocktake_checkpoints%ROWTYPE;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.users WHERE id=p_actor AND role='MANAGER' AND is_active) THEN RAISE EXCEPTION 'فقط مدیر مجاز است'; END IF;
 IF v_id IS NULL OR v_product IS NULL OR v_actual IS NULL OR v_actual::text IN ('NaN','Infinity','-Infinity') OR v_actual<0 OR trunc(v_actual)<>v_actual OR v_actual>999999999999999 OR v_note='' THEN RAISE EXCEPTION 'شمارش و شناسه درخواست معتبر الزامی است'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('stocktake:'||v_id::text,0));
 SELECT * INTO old FROM public.inventory_stocktake_checkpoints WHERE id=v_id;
 IF FOUND THEN
  IF old.actor<>p_actor OR old.request_payload<>p_payload THEN RAISE EXCEPTION 'شناسه درخواست قبلاً استفاده شده است'; END IF;
  RETURN jsonb_build_object('id',old.id,'difference',old.delta,'actualStock',old.counted_stock,'pendingGood',old.pending_good,'duplicate',true);
 END IF;
 -- Block shift writes and inventory postings briefly; no stale stock calculation.
 -- Concurrent conflicting transactions can fail safely and must be retried.
 PERFORM set_config('lock_timeout','5s',true);
 LOCK TABLE public.shift_runs IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.inventory_transactions IN SHARE ROW EXCLUSIVE MODE;
 v_context:=public.boostan_stocktake_context(v_product,p_actor);
 IF (v_context->>'blocked')::boolean THEN RAISE EXCEPTION 'شیفت قبلی این محصول هنوز نهایی نشده است؛ ابتدا آن را تکمیل کنید'; END IF;
 IF p_payload->'context' IS DISTINCT FROM v_context THEN RAISE EXCEPTION 'موجودی یا وضعیت شیفت تغییر کرده؛ شمارش و کانتر را دوباره کنترل کنید'; END IF;
 v_run:=(v_context->>'runId')::uuid; v_stock:=(v_context->>'postedStock')::numeric;
 IF v_run IS NOT NULL THEN
  IF coalesce(p_payload->>'counter','') !~ '^[0-9]{7}$' OR coalesce(p_payload->>'defects','') !~ '^[0-9]{1,7}$' THEN RAISE EXCEPTION 'کانتر هفت رقمی و تعداد معیوب تجمعی الزامی است'; END IF;
  v_counter:=(p_payload->>'counter')::numeric; v_defects:=(p_payload->>'defects')::numeric;
  IF (v_context->>'recordedDefects') IS NOT NULL AND v_defects>(v_context->>'recordedDefects')::numeric THEN RAISE EXCEPTION 'معیوب شمارش از معیوب ثبت‌شده پایان شیفت بیشتر است'; END IF;
  v_good:=v_counter-(v_context->>'startCounter')::numeric-v_defects;
  IF v_good<0 OR v_counter-(v_context->>'startCounter')::numeric>99999 THEN RAISE EXCEPTION 'کانتر یا تعداد معیوب نامعتبر است'; END IF;
  v_last:=v_context->'lastCheckpoint';
  IF v_last IS NOT NULL AND v_last<>'null'::jsonb AND (v_counter<(v_last->>'counter')::numeric OR v_defects<(v_last->>'defects')::numeric OR v_good<(v_last->>'good')::numeric) THEN RAISE EXCEPTION 'کانتر، معیوب یا تولید سالم از نقطه کنترل قبلی کمتر است'; END IF;
 END IF;
 v_delta:=v_actual-v_stock-v_good;
 IF v_delta<>0 THEN
  INSERT INTO public.inventory_transactions(product_id,transaction_type,quantity,reference_type,reference_id,operator_id,occurred_at,note)
  VALUES(v_product,CASE WHEN v_delta>0 THEN 'ADJUSTMENT_IN' ELSE 'ADJUSTMENT_OUT' END,abs(v_delta),'STOCKTAKE',v_id,p_actor,clock_timestamp(),v_note) RETURNING id INTO v_move;
 END IF;
 INSERT INTO public.inventory_stocktake_checkpoints(id,product_id,shift_run_id,counter_at_count,defects_at_count,pending_good,posted_stock,counted_stock,delta,movement_id,actor,note,request_payload)
 VALUES(v_id,v_product,v_run,v_counter,v_defects,v_good,v_stock,v_actual,v_delta,v_move,p_actor,v_note,p_payload);
 INSERT INTO public.activity_logs(user_id,action,entity_type,entity_id,details) VALUES(p_actor,'STOCKTAKE_CHECKPOINT','INVENTORY',v_id,jsonb_build_object('productId',v_product,'shiftRunId',v_run,'countedStock',v_actual,'pendingGood',v_good,'difference',v_delta));
 RETURN jsonb_build_object('id',v_id,'difference',v_delta,'actualStock',v_actual,'pendingGood',v_good,'postedStockAfter',v_stock+v_delta);
END; $$;
-- Prevent contradictory closing counters / defect totals before full production posts.
CREATE OR REPLACE FUNCTION public.boostan_validate_stocktake_close() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.inventory_stocktake_checkpoints%ROWTYPE;
BEGIN
 SELECT * INTO c FROM public.inventory_stocktake_checkpoints WHERE shift_run_id=OLD.id ORDER BY created_at DESC,id DESC LIMIT 1;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF NEW.product_id<>OLD.product_id OR NEW.start_counter<>OLD.start_counter OR (NEW.end_counter IS NOT NULL AND NEW.end_counter<c.counter_at_count) OR (NEW.defects IS NOT NULL AND NEW.defects<c.defects_at_count) OR (NEW.end_counter IS NOT NULL AND NEW.defects IS NOT NULL AND NEW.end_counter-NEW.start_counter-NEW.defects<c.pending_good) THEN RAISE EXCEPTION 'کانتر یا معیوب پایان شیفت با شمارش میان‌شیفت سازگار نیست؛ مدیر بررسی کند'; END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS trg_boostan_validate_stocktake_close ON public.shift_runs;
CREATE TRIGGER trg_boostan_validate_stocktake_close BEFORE UPDATE ON public.shift_runs FOR EACH ROW EXECUTE FUNCTION public.boostan_validate_stocktake_close();
REVOKE ALL ON FUNCTION public.boostan_mark_sale_manual(uuid,uuid,boolean,uuid),public.boostan_stocktake_context(uuid,uuid),public.boostan_stocktake_checkpoint(jsonb,uuid),public.boostan_validate_stocktake_close() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.boostan_mark_sale_manual(uuid,uuid,boolean,uuid),public.boostan_stocktake_context(uuid,uuid),public.boostan_stocktake_checkpoint(jsonb,uuid) TO service_role;
COMMIT;
