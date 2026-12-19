-- Additive cloud upgrade for base 2adf318. No historical business rows are changed.
-- Apply only this migration after backup and local acceptance; do not replay old migrations.
BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL search_path=public,pg_temp;
DO $$ BEGIN
 IF has_schema_privilege('anon','public','CREATE') OR has_schema_privilege('authenticated','public','CREATE') THEN
  RAISE EXCEPTION 'Unsafe CREATE permission on public schema';
 END IF;
END $$;

-- Critical: widening the role constraint alone would bypass the old
-- OPERATOR-only shift and sale guards. Patch the live function bodies in place,
-- preserving all existing costing/stock/duplicate logic. Fail closed on drift.
DO $migration$
DECLARE sig regprocedure; def text; old_pattern text; new_pattern text; replacement text; expected int; already_expected int; actual int;
BEGIN
 FOR sig,old_pattern,new_pattern,replacement,expected,already_expected IN VALUES
  ('public.boostan_start_shift(uuid,uuid,numeric,timestamptz,text)'::regprocedure,
   $re$\mv_role\M\s*=\s*'OPERATOR'$re$, $re$\mv_role\M\s*<>\s*'MANAGER'$re$, 'v_role<>''MANAGER''',2,2),
  ('public.boostan_create_sale(jsonb,uuid)'::regprocedure,
   $re$\mv_actor_role\M\s*=\s*'OPERATOR'$re$, $re$\mv_actor_role\M\s*<>\s*'MANAGER'$re$, 'v_actor_role<>''MANAGER''',1,2)
 LOOP
  def:=pg_get_functiondef(sig);
  SELECT count(*) INTO actual FROM regexp_matches(def,old_pattern,'gi');
  IF actual=expected THEN
   EXECUTE regexp_replace(def,old_pattern,replacement,'gi');
  ELSIF actual=0 AND (SELECT count(*) FROM regexp_matches(def,new_pattern,'gi'))=already_expected THEN
   NULL; -- already hardened
  ELSE
   RAISE EXCEPTION 'Unexpected operator role guard in %; inspect live definition before deploying',sig;
  END IF;
 END LOOP;
END $migration$;
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE public.users ADD CONSTRAINT users_role_check CHECK(role IN ('MANAGER','OPERATOR','SENIOR_OPERATOR'));

CREATE TABLE IF NOT EXISTS public.operator_collection_requests (
 id uuid PRIMARY KEY,
 submitted_by uuid NOT NULL REFERENCES public.users(id),
 customer_id uuid NOT NULL REFERENCES public.customers(id),
 amount numeric(18,2) NOT NULL CHECK(amount>=0 AND amount<=9007199254740991),
 discount_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK(discount_amount>=0 AND discount_amount<=9007199254740991),
 payment_method text NOT NULL CHECK(payment_method IN ('CASH','CARD','BANK_TRANSFER','CHECK','OTHER')),
 note text NOT NULL DEFAULT '' CHECK(length(note)<=2000),
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','REJECTED')),
 submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 decided_by uuid REFERENCES public.users(id),
 decided_at timestamptz,
 decision_note text CHECK(length(decision_note)<=2000),
 payment_id uuid UNIQUE REFERENCES public.payments(id),
 discount_id uuid UNIQUE REFERENCES public.settlement_discounts(id),
 CHECK(amount+discount_amount>0),
 CHECK((status='PENDING' AND decided_by IS NULL AND decided_at IS NULL AND decision_note IS NULL AND payment_id IS NULL AND discount_id IS NULL)
    OR (status='REJECTED' AND decided_by IS NOT NULL AND decided_at IS NOT NULL AND payment_id IS NULL AND discount_id IS NULL)
    OR (status='APPROVED' AND decided_by IS NOT NULL AND decided_at IS NOT NULL
       AND ((amount>0)=(payment_id IS NOT NULL)) AND ((discount_amount>0)=(discount_id IS NOT NULL))))
);
CREATE INDEX IF NOT EXISTS idx_collection_submitter ON public.operator_collection_requests(submitted_by,submitted_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_collection_pending ON public.operator_collection_requests(customer_id,submitted_by) WHERE status='PENDING';
CREATE TABLE IF NOT EXISTS public.manager_notifications (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK(kind IN ('SHIFT_START','SHIFT_END','SALE','COLLECTION')),
 sender_id uuid NOT NULL REFERENCES public.users(id),
 source_id uuid NOT NULL,
 collection_id uuid UNIQUE REFERENCES public.operator_collection_requests(id),
 note text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((kind='COLLECTION' AND collection_id IS NOT NULL AND collection_id=source_id) OR (kind<>'COLLECTION' AND collection_id IS NULL AND length(btrim(note))>0))
);
CREATE INDEX IF NOT EXISTS idx_manager_notifications_time ON public.manager_notifications(created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS public.manager_notification_reads (
 manager_id uuid NOT NULL REFERENCES public.users(id),
 notification_id uuid NOT NULL REFERENCES public.manager_notifications(id),
 read_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(manager_id,notification_id)
);
ALTER TABLE public.operator_collection_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.manager_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.manager_notification_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.operator_collection_requests,public.manager_notifications,public.manager_notification_reads FROM PUBLIC,anon,authenticated,service_role;
-- Service role has execute on narrow entry points below, not direct table writes/reads.

CREATE OR REPLACE FUNCTION public.boostan_require_role(p_actor uuid,p_roles text[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM 1 FROM public.users WHERE id=p_actor AND is_active AND role=ANY(p_roles) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'دسترسی مجاز نیست' USING ERRCODE='42501'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.boostan_edit_user_access(p_actor uuid,p_target uuid,p_role text,p_active boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE old_row public.users%ROWTYPE; new_row public.users%ROWTYPE;
BEGIN
 -- Serialize role and activation changes; never remove the active caller's manager access.
 PERFORM pg_advisory_xact_lock(hashtextextended('boostan:user-access',0));
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER']);
 IF p_target IS NULL OR (p_role IS NULL AND p_active IS NULL) OR
    (p_role IS NOT NULL AND p_role NOT IN ('MANAGER','OPERATOR','SENIOR_OPERATOR')) THEN
  RAISE EXCEPTION 'نقش یا وضعیت کاربر معتبر نیست';
 END IF;
 SELECT * INTO old_row FROM public.users WHERE id=p_target FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'کاربر پیدا نشد'; END IF;
 IF p_target=p_actor AND (coalesce(p_role,'MANAGER')<>'MANAGER' OR p_active IS FALSE) THEN
  RAISE EXCEPTION 'نقش یا وضعیت مدیر فعلی قابل محدودسازی نیست';
 END IF;
 UPDATE public.users SET role=coalesce(p_role,role),is_active=coalesce(p_active,is_active),updated_at=clock_timestamp()
 WHERE id=p_target RETURNING * INTO new_row;
 IF old_row.role IS DISTINCT FROM new_row.role OR old_row.is_active IS DISTINCT FROM new_row.is_active THEN
  INSERT INTO public.activity_logs(user_id,action,entity_type,entity_id,details)
  VALUES(p_actor,'EDIT_USER_ACCESS','USER',p_target,jsonb_build_object('oldRole',old_row.role,'newRole',new_row.role,'oldActive',old_row.is_active,'newActive',new_row.is_active));
 END IF;
 RETURN jsonb_build_object('id',new_row.id,'username',new_row.username,'fullName',new_row.full_name,'role',new_row.role,'isActive',new_row.is_active);
END $$;

-- Store only a request and notification. In particular: no payment, discount,
-- ledger movement or balance check against the requested amount at submission.
CREATE OR REPLACE FUNCTION public.boostan_submit_collection(p_actor uuid,p_request uuid,p_customer uuid,p_amount numeric,p_discount numeric,p_method text,p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.operator_collection_requests%ROWTYPE; v_note text:=btrim(coalesce(p_note,''));
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['SENIOR_OPERATOR']);
 IF p_request IS NULL OR p_customer IS NULL OR p_amount IS NULL OR p_discount IS NULL OR
    p_amount::text IN ('NaN','Infinity','-Infinity') OR p_discount::text IN ('NaN','Infinity','-Infinity') OR
    p_amount<0 OR p_discount<0 OR trunc(p_amount)<>p_amount OR trunc(p_discount)<>p_discount OR
    p_amount+p_discount<=0 OR p_amount+p_discount>9007199254740991 OR
    p_method IS NULL OR p_method NOT IN ('CASH','CARD','BANK_TRANSFER','CHECK','OTHER') OR length(v_note)>2000 THEN
  RAISE EXCEPTION 'اطلاعات درخواست وصول معتبر نیست';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('boostan:collection:'||p_request::text,0));
 SELECT * INTO r FROM public.operator_collection_requests WHERE id=p_request;
 IF FOUND THEN
  IF r.submitted_by<>p_actor OR r.customer_id<>p_customer OR r.amount<>p_amount OR r.discount_amount<>p_discount OR r.payment_method<>p_method OR r.note<>v_note THEN
   RAISE EXCEPTION 'شناسه درخواست معتبر نیست';
  END IF;
  RETURN jsonb_build_object('id',r.id,'status',r.status);
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('boostan:collection-pending:'||p_actor::text||':'||p_customer::text,0));
 -- Expose only eligibility, never a numeric debt amount or comparison to the submitted amount.
 IF NOT EXISTS(SELECT 1 FROM public.v_customer_balances WHERE customer_id=p_customer AND balance>0) THEN
  RAISE EXCEPTION 'مشتری در فهرست بدهکاران فعال نیست؛ فهرست را تازه کنید';
 END IF;
 IF EXISTS(SELECT 1 FROM public.operator_collection_requests WHERE submitted_by=p_actor AND customer_id=p_customer
   AND status='PENDING' AND amount=p_amount AND discount_amount=p_discount AND payment_method=p_method AND note=v_note) THEN
  RAISE EXCEPTION 'درخواست مشابه در انتظار بررسی است؛ ابتدا وضعیت آن را بررسی کنید';
 END IF;
 INSERT INTO public.operator_collection_requests(id,submitted_by,customer_id,amount,discount_amount,payment_method,note)
 VALUES(p_request,p_actor,p_customer,p_amount,p_discount,p_method,v_note);
 INSERT INTO public.manager_notifications(kind,sender_id,source_id,collection_id,note)
 VALUES('COLLECTION',p_actor,p_request,p_request,v_note);
 INSERT INTO public.activity_logs(user_id,action,entity_type,entity_id,details)
 VALUES(p_actor,'SUBMIT_COLLECTION','COLLECTION_REQUEST',p_request,jsonb_build_object('customerId',p_customer,'amount',p_amount,'discountAmount',p_discount,'paymentMethod',p_method));
 RETURN jsonb_build_object('id',p_request,'status','PENDING');
END $$;

-- Row lock and the existing payment routine share one transaction; a repeat
-- approval cannot post again and a failed validation stays PENDING.
CREATE OR REPLACE FUNCTION public.boostan_decide_collection(p_actor uuid,p_request uuid,p_decision text,p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r public.operator_collection_requests%ROWTYPE; v_result jsonb; v_note text:=btrim(coalesce(p_note,''));
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER']);
 IF p_request IS NULL OR p_decision IS NULL OR p_decision NOT IN ('APPROVED','REJECTED') OR length(v_note)>2000 THEN
  RAISE EXCEPTION 'تصمیم معتبر نیست';
 END IF;
 SELECT * INTO r FROM public.operator_collection_requests WHERE id=p_request FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'درخواست پیدا نشد'; END IF;
 IF r.status<>'PENDING' THEN
  IF r.status<>p_decision THEN RAISE EXCEPTION 'این درخواست قبلاً تعیین تکلیف شده است'; END IF;
  RETURN jsonb_build_object('id',r.id,'status',r.status,'paymentId',r.payment_id,'discountId',r.discount_id);
 END IF;
 IF r.submitted_by=p_actor AND p_decision='APPROVED' THEN RAISE EXCEPTION 'تأیید درخواست خود مجاز نیست'; END IF;
 IF p_decision='APPROVED' THEN
  -- This existing routine validates the actual current balance under the customer lock.
  -- Posting timestamp is the approval time, as in the existing manager collection flow.
  v_result:=public.boostan_payment_with_discount(r.customer_id,r.amount,r.discount_amount,r.payment_method,p_actor,nullif(r.note,''));
  UPDATE public.operator_collection_requests SET status=p_decision,decided_by=p_actor,decided_at=clock_timestamp(),
   decision_note=nullif(v_note,''),payment_id=(v_result->>'paymentId')::uuid,discount_id=(v_result->>'discountId')::uuid
  WHERE id=r.id RETURNING * INTO r;
 ELSE
  UPDATE public.operator_collection_requests SET status=p_decision,decided_by=p_actor,decided_at=clock_timestamp(),decision_note=nullif(v_note,'')
  WHERE id=r.id RETURNING * INTO r;
 END IF;
 INSERT INTO public.activity_logs(user_id,action,entity_type,entity_id,details)
 VALUES(p_actor,'DECIDE_COLLECTION','COLLECTION_REQUEST',r.id,jsonb_build_object('status',r.status,'submittedBy',r.submitted_by,'paymentId',r.payment_id,'discountId',r.discount_id,'decisionNote',r.decision_note));
 RETURN jsonb_build_object('id',r.id,'status',r.status,'paymentId',r.payment_id,'discountId',r.discount_id);
END $$;

-- Minimal projections for the senior role: debtor identity and their OWN receipts.
CREATE OR REPLACE FUNCTION public.boostan_collection_debtors(p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_rows jsonb;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['SENIOR_OPERATOR']);
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'phone',c.phone) ORDER BY c.name,c.id),'[]'::jsonb)
 INTO v_rows FROM public.customers c JOIN public.v_customer_balances b ON b.customer_id=c.id WHERE c.is_active AND b.balance>0;
 RETURN v_rows;
END $$;
CREATE OR REPLACE FUNCTION public.boostan_my_collections(p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_rows jsonb;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['SENIOR_OPERATOR']);
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'customerName',r.customer_name,'amount',r.amount,'discountAmount',r.discount_amount,
  'paymentMethod',r.payment_method,'status',r.status,'submittedAt',r.submitted_at) ORDER BY r.submitted_at DESC,r.id DESC),'[]'::jsonb) INTO v_rows
 FROM (SELECT q.*,c.name AS customer_name FROM public.operator_collection_requests q JOIN public.customers c ON c.id=q.customer_id
       WHERE q.submitted_by=p_actor ORDER BY q.submitted_at DESC,q.id DESC LIMIT 50) r;
 RETURN v_rows;
END $$;

-- Notes are captured from the actual successful user input in the SAME transaction,
-- not inferred from copied inventory notes (which may duplicate/overwrite a shift note).
CREATE OR REPLACE FUNCTION public.boostan_emit_operator_note(p_actor uuid,p_kind text,p_source uuid,p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_source IS NOT NULL AND length(btrim(coalesce(p_note,'')))>0 AND EXISTS
  (SELECT 1 FROM public.users WHERE id=p_actor AND is_active AND role IN ('OPERATOR','SENIOR_OPERATOR')) THEN
  INSERT INTO public.manager_notifications(kind,sender_id,source_id,note) VALUES(p_kind,p_actor,p_source,btrim(p_note));
 END IF;
END $$;
CREATE OR REPLACE FUNCTION public.boostan_start_shift_with_message(p_actor uuid,p_product uuid,p_counter numeric,p_at timestamptz,p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER','OPERATOR','SENIOR_OPERATOR']);
 result:=public.boostan_start_shift(p_actor,p_product,p_counter,p_at,p_note);
 PERFORM public.boostan_emit_operator_note(p_actor,'SHIFT_START',(result->>'id')::uuid,p_note);
 RETURN result;
END $$;
CREATE OR REPLACE FUNCTION public.boostan_end_shift_with_message(p_actor uuid,p_defects numeric,p_cleaning_done boolean,p_at timestamptz,p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER','OPERATOR','SENIOR_OPERATOR']);
 result:=public.boostan_end_shift_with_cleaning(p_actor,p_defects,p_cleaning_done,p_at,p_note);
 PERFORM public.boostan_emit_operator_note(p_actor,'SHIFT_END',(result->>'id')::uuid,p_note);
 RETURN result;
END $$;
CREATE OR REPLACE FUNCTION public.boostan_create_sale_with_message(p_payload jsonb,p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER','OPERATOR','SENIOR_OPERATOR']);
 result:=public.boostan_create_sale(p_payload,p_actor);
 IF NOT coalesce((result->>'duplicateRequest')::boolean,false) THEN
  PERFORM public.boostan_emit_operator_note(p_actor,'SALE',(result->>'id')::uuid,p_payload->>'note');
 END IF;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.boostan_message_count(p_actor uuid)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_count bigint;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER']);
 SELECT count(*) INTO v_count FROM public.manager_notifications m WHERE NOT EXISTS
  (SELECT 1 FROM public.manager_notification_reads r WHERE r.manager_id=p_actor AND r.notification_id=m.id);
 RETURN v_count;
END $$;
CREATE OR REPLACE FUNCTION public.boostan_manager_messages(p_actor uuid,p_pending boolean,p_before_at timestamptz,p_before_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_rows jsonb;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER']);
 IF (p_before_at IS NULL)<>(p_before_id IS NULL) THEN RAISE EXCEPTION 'نشانگر صفحه معتبر نیست'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'id',m.id,'kind',m.kind,'senderName',u.full_name,'senderUsername',u.username,'sourceId',m.source_id,'note',m.note,'createdAt',m.created_at,
  'isRead',rd.notification_id IS NOT NULL,
  'collection',CASE WHEN q.id IS NOT NULL THEN jsonb_build_object('id',q.id,'customerId',q.customer_id,'customerName',c.name,
   'amount',q.amount,'discountAmount',q.discount_amount,'paymentMethod',q.payment_method,'status',q.status,
   'currentBalance',b.balance,'decidedAt',q.decided_at,'decidedByName',d.full_name,'decisionNote',q.decision_note) ELSE NULL END)
  ORDER BY m.created_at DESC,m.id DESC),'[]'::jsonb) INTO v_rows
 FROM (SELECT n.* FROM public.manager_notifications n
       LEFT JOIN public.operator_collection_requests rq ON rq.id=n.collection_id
       WHERE (NOT coalesce(p_pending,false) OR rq.status='PENDING')
       AND (p_before_at IS NULL OR (n.created_at,n.id)<(p_before_at,p_before_id))
       ORDER BY n.created_at DESC,n.id DESC LIMIT 50) m
 JOIN public.users u ON u.id=m.sender_id
 LEFT JOIN public.manager_notification_reads rd ON rd.notification_id=m.id AND rd.manager_id=p_actor
 LEFT JOIN public.operator_collection_requests q ON q.id=m.collection_id
 LEFT JOIN public.customers c ON c.id=q.customer_id
 LEFT JOIN public.v_customer_balances b ON b.customer_id=q.customer_id
 LEFT JOIN public.users d ON d.id=q.decided_by;
 RETURN v_rows;
END $$;
CREATE OR REPLACE FUNCTION public.boostan_read_messages(p_actor uuid,p_ids uuid[])
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER']);
 IF p_ids IS NULL OR cardinality(p_ids)>50 THEN RAISE EXCEPTION 'فهرست پیام معتبر نیست'; END IF;
 INSERT INTO public.manager_notification_reads(manager_id,notification_id)
 SELECT p_actor,m.id FROM public.manager_notifications m WHERE m.id=ANY(p_ids)
 ON CONFLICT(manager_id,notification_id) DO NOTHING;
 RETURN public.boostan_message_count(p_actor);
END $$;

-- All new routines are service-side only. Helpers remain private even to service_role.
DO $$ DECLARE f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure AS sig,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND p.proname IN ('boostan_require_role','boostan_emit_operator_note','boostan_edit_user_access',
 'boostan_submit_collection','boostan_decide_collection','boostan_collection_debtors','boostan_my_collections',
 'boostan_start_shift_with_message','boostan_end_shift_with_message','boostan_create_sale_with_message',
 'boostan_message_count','boostan_manager_messages','boostan_read_messages') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',f.sig);
  IF f.proname NOT IN ('boostan_require_role','boostan_emit_operator_note') THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f.sig);
  END IF;
 END LOOP;
END $$;
NOTIFY pgrst,'reload schema';
COMMIT;
