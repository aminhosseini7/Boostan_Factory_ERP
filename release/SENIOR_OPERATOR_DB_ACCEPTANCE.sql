-- Run ONLY against the restored LOCAL test database (127.0.0.1:55432).
-- This script intentionally rolls back fixtures and every test operation.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=public,pg_temp;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $$ BEGIN
 IF current_database()<>'boostan_rc2_test' OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet OR inet_server_port()<>55432 THEN
  RAISE EXCEPTION 'This test is limited to the local boostan_rc2_test on 127.0.0.1:55432';
 END IF;
END $$;

DO $test$
DECLARE mgr uuid:=gen_random_uuid(); mgr2 uuid:=gen_random_uuid(); senior uuid:=gen_random_uuid(); op uuid:=gen_random_uuid();
 c uuid:=gen_random_uuid(); req uuid:=gen_random_uuid(); req2 uuid:=gen_random_uuid(); req3 uuid:=gen_random_uuid();
 product uuid:=gen_random_uuid(); sale_id uuid:=gen_random_uuid(); note_id uuid; payment uuid; disc uuid;
 baseline_ledger bigint; unread1 bigint; unread2 bigint; rejected boolean; answer jsonb; result2 jsonb; v_balance numeric;
 sh uuid; assigned_day date:=date '2000-01-01'; t timestamptz; run_id uuid; sale_request uuid:=gen_random_uuid(); current_shift uuid;
 today_tehran date:=(now() AT TIME ZONE 'Asia/Tehran')::date;
 sale_result jsonb; sale_payload jsonb;
BEGIN
 -- Rights metadata and an independent manager/ordinary/senior fixture.
 IF EXISTS(SELECT 1 FROM pg_class x JOIN pg_namespace n ON n.oid=x.relnamespace
   WHERE n.nspname='public' AND x.relname IN ('operator_collection_requests','manager_notifications','manager_notification_reads') AND NOT x.relrowsecurity) THEN
  RAISE EXCEPTION 'New tables lack RLS';
 END IF;
 IF has_table_privilege('anon','public.operator_collection_requests','SELECT') OR has_table_privilege('authenticated','public.manager_notifications','SELECT')
  OR has_table_privilege('service_role','public.operator_collection_requests','INSERT') OR has_table_privilege('service_role','public.manager_notification_reads','UPDATE')
  OR has_function_privilege('anon','public.boostan_decide_collection(uuid,uuid,text,text)','EXECUTE')
  OR has_function_privilege('authenticated','public.boostan_submit_collection(uuid,uuid,uuid,numeric,numeric,text,text)','EXECUTE')
  OR NOT has_function_privilege('service_role','public.boostan_decide_collection(uuid,uuid,text,text)','EXECUTE')
  OR has_function_privilege('service_role','public.boostan_emit_operator_note(uuid,text,uuid,text)','EXECUTE') THEN
  RAISE EXCEPTION 'Unexpected grants';
 END IF;
 INSERT INTO public.users(id,username,full_name,password_hash,role) VALUES
  (mgr,'test_mgr_'||left(mgr::text,8),'TEST Manager','not-a-login-password','MANAGER'),
  (mgr2,'test_m2_'||left(mgr2::text,8),'TEST Manager 2','not-a-login-password','MANAGER'),
  (senior,'test_sr_'||left(senior::text,8),'TEST Senior','not-a-login-password','OPERATOR'),
  (op,'test_op_'||left(op::text,8),'TEST Operator','not-a-login-password','OPERATOR');
 PERFORM public.boostan_edit_user_access(mgr,senior,'SENIOR_OPERATOR',NULL);
 IF (SELECT role FROM public.users WHERE id=senior)<>'SENIOR_OPERATOR' THEN RAISE EXCEPTION 'Role not updated'; END IF;
 rejected:=false;
 BEGIN PERFORM public.boostan_edit_user_access(mgr,mgr,'OPERATOR',NULL); EXCEPTION WHEN OTHERS THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Manager could demote self'; END IF;
 rejected:=false;
 BEGIN PERFORM public.boostan_edit_user_access(senior,op,'MANAGER',NULL); EXCEPTION WHEN insufficient_privilege THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Senior edited user role'; END IF;
 RAISE NOTICE 'PASS 01: role constraint, audited role change, caller protection and database grants';

 INSERT INTO public.customers(id,name) VALUES(c,'TEST debtor '||left(c::text,8));
 INSERT INTO public.sales(id,customer_id,operator_id,entered_by,subtotal,discount_amount,total_amount,payment_type,payment_amount,sold_at)
 VALUES(sale_id,c,mgr,mgr,100000,0,100000,'CREDIT',0,now());
 SELECT balance INTO v_balance FROM public.v_customer_balances WHERE customer_id=c;
 IF v_balance IS DISTINCT FROM 100000::numeric THEN RAISE EXCEPTION 'Fixture debt invalid: %',v_balance; END IF;
 SELECT count(*) INTO baseline_ledger FROM public.financial_entries;
 unread1:=public.boostan_message_count(mgr); unread2:=public.boostan_message_count(mgr2);
 rejected:=false;
 BEGIN PERFORM public.boostan_submit_collection(op,req,c,30000,5000,'CARD','TEST note'); EXCEPTION WHEN insufficient_privilege THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Ordinary operator submitted a collection'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(public.boostan_collection_debtors(senior)) x WHERE x->>'id'=c::text AND (x?'balance' OR x?'sales_total')) OR
    NOT EXISTS(SELECT 1 FROM jsonb_array_elements(public.boostan_collection_debtors(senior)) x WHERE x->>'id'=c::text) THEN RAISE EXCEPTION 'Debtor projection invalid'; END IF;

 answer:=public.boostan_submit_collection(senior,req,c,30000,5000,'CARD','TEST note');
 result2:=public.boostan_submit_collection(senior,req,c,30000,5000,'CARD','TEST note');
 IF answer IS DISTINCT FROM result2 OR answer->>'status'<>'PENDING' OR answer?'balance' THEN RAISE EXCEPTION 'Request retry/projection invalid'; END IF;
 IF (SELECT count(*) FROM public.operator_collection_requests WHERE id=req)<>1 OR
    (SELECT count(*) FROM public.manager_notifications WHERE collection_id=req)<>1 THEN RAISE EXCEPTION 'Duplicate request/message'; END IF;
 rejected:=false;
 BEGIN PERFORM public.boostan_submit_collection(senior,req,c,31000,5000,'CARD','TEST note'); EXCEPTION WHEN OTHERS THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Changed request ID payload accepted'; END IF;
 rejected:=false;
 BEGIN PERFORM public.boostan_submit_collection(senior,req2,c,30000,5000,'CARD','TEST note'); EXCEPTION WHEN OTHERS THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Duplicate pending request accepted'; END IF;
 IF EXISTS(SELECT 1 FROM public.payments WHERE customer_id=c) OR EXISTS(SELECT 1 FROM public.settlement_discounts WHERE customer_id=c)
    OR (SELECT count(*) FROM public.financial_entries)<>baseline_ledger OR (SELECT balance FROM public.v_customer_balances WHERE customer_id=c)<>100000 THEN
  RAISE EXCEPTION 'Submission incorrectly affected finances';
 END IF;
 RAISE NOTICE 'PASS 02: identity-only debtor list, no financial posting until approval, duplicate protection';

 SELECT id INTO note_id FROM public.manager_notifications WHERE collection_id=req;
 IF public.boostan_message_count(mgr)<>unread1+1 OR public.boostan_message_count(mgr2)<>unread2+1 THEN RAISE EXCEPTION 'Unread counts invalid'; END IF;
 IF public.boostan_read_messages(mgr,ARRAY[note_id])<>unread1 OR public.boostan_message_count(mgr2)<>unread2+1 THEN RAISE EXCEPTION 'Read receipts not manager-specific'; END IF;
 IF (SELECT status FROM public.operator_collection_requests WHERE id=req)<>'PENDING' OR EXISTS(SELECT 1 FROM public.payments WHERE customer_id=c) THEN RAISE EXCEPTION 'Reading approved a request'; END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(public.boostan_manager_messages(mgr,true,NULL,NULL)) x WHERE x->'collection'->>'id'=req::text) THEN RAISE EXCEPTION 'Read pending request disappeared'; END IF;
 rejected:=false;
 BEGIN PERFORM public.boostan_read_messages(senior,ARRAY[note_id]); EXCEPTION WHEN insufficient_privilege THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Senior marked manager messages read'; END IF;
 rejected:=false;
 BEGIN PERFORM public.boostan_decide_collection(senior,req,'APPROVED',''); EXCEPTION WHEN insufficient_privilege THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Senior approved own collection'; END IF;
 RAISE NOTICE 'PASS 03: per-manager unread receipt, pending stays pending, operator cannot read or approve';

 answer:=public.boostan_decide_collection(mgr,req,'APPROVED','checked');
 result2:=public.boostan_decide_collection(mgr2,req,'APPROVED','');
 IF answer IS DISTINCT FROM result2 OR answer->>'status'<>'APPROVED' THEN RAISE EXCEPTION 'Approval not idempotent'; END IF;
 payment:=(answer->>'paymentId')::uuid; disc:=(answer->>'discountId')::uuid;
 IF payment IS NULL OR disc IS NULL OR (SELECT count(*) FROM public.payments WHERE customer_id=c)<>1 OR
   (SELECT count(*) FROM public.settlement_discounts WHERE customer_id=c)<>1 OR
   (SELECT amount FROM public.payments WHERE id=payment)<>30000 OR (SELECT amount FROM public.settlement_discounts WHERE id=disc)<>5000 OR
   (SELECT balance FROM public.v_customer_balances WHERE customer_id=c)<>65000 OR
   (SELECT count(*) FROM public.financial_entries WHERE source_type='PAYMENT' AND source_id=payment AND entry_kind='CUSTOMER_RECEIPT' AND amount=30000 AND cash_effect)<>1 OR
   (SELECT count(*) FROM public.financial_entries WHERE source_type='SETTLEMENT_DISCOUNT' AND source_id=disc AND amount=5000 AND NOT cash_effect)<>1 THEN
  RAISE EXCEPTION 'Posted payment/discount/ledger/balance incorrect';
 END IF;
 RAISE NOTICE 'PASS 04: existing posting routine, exactly one payment and discount with matching ledger';

 -- An amount above the current balance is accepted as a proposal (no inference
 -- by the senior), but must fail approval. Rejection does not post anything.
 answer:=public.boostan_submit_collection(senior,req2,c,90000,0,'CASH','over-limit');
 IF answer->>'status'<>'PENDING' THEN RAISE EXCEPTION 'Proposal unexpectedly refused'; END IF;
 rejected:=false;
 BEGIN PERFORM public.boostan_decide_collection(mgr,req2,'APPROVED',''); EXCEPTION WHEN OTHERS THEN rejected:=true; END;
 IF NOT rejected OR (SELECT status FROM public.operator_collection_requests WHERE id=req2)<>'PENDING' THEN RAISE EXCEPTION 'Overpayment posted or request lost'; END IF;
 PERFORM public.boostan_decide_collection(mgr,req2,'REJECTED','not approved');
 IF (SELECT status FROM public.operator_collection_requests WHERE id=req2)<>'REJECTED' OR (SELECT count(*) FROM public.payments WHERE customer_id=c)<>1 OR
   (SELECT balance FROM public.v_customer_balances WHERE customer_id=c)<>65000 THEN RAISE EXCEPTION 'Rejected proposal changed account'; END IF;
 PERFORM public.boostan_edit_user_access(mgr,senior,NULL,false);
 rejected:=false;
 BEGIN PERFORM public.boostan_submit_collection(senior,req3,c,100,0,'CASH',''); EXCEPTION WHEN insufficient_privilege THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Disabled senior submitted request'; END IF;
 PERFORM public.boostan_edit_user_access(mgr,senior,NULL,true);
 RAISE NOTICE 'PASS 05: live balance validation, rejection and disabled user';

 -- Test actual sale and shift RPCs on SYNTHETIC fixtures in this LOCAL transaction.
 -- Temporarily isolate historical open runs so the new historical test shift
 -- cannot finalize an old run. Everything, including this status-only test
 -- setup, is rolled back; the live database must never be used.
 INSERT INTO public.products(id,code,name,unit,price,minimum_stock,weight_kg)
 VALUES(product,'TEST-'||left(product::text,8),'TEST Basket','عدد',1000,0,0);
 INSERT INTO public.inventory_transactions(product_id,transaction_type,quantity,reference_type,operator_id,note)
 VALUES(product,'OPENING',100,'PRODUCT',mgr,'TEST opening');
 SELECT id INTO sh FROM public.shifts WHERE code='MORNING' AND is_active;
 IF sh IS NULL THEN RAISE EXCEPTION 'Expected morning shift missing on test database'; END IF;
 SELECT (assigned_day+start_time) AT TIME ZONE 'Asia/Tehran' INTO t FROM public.shifts WHERE id=sh;
 INSERT INTO public.operator_shifts(user_id,shift_id,valid_from,valid_to,created_at) VALUES
  (senior,sh,assigned_day,assigned_day,clock_timestamp()-interval '1 second'),
  (op,sh,assigned_day,assigned_day,clock_timestamp());
 rejected:=false;
 BEGIN PERFORM public.boostan_start_shift_with_message(senior,product,100,t,'wrong-assignment'); EXCEPTION WHEN OTHERS THEN
  IF position('این شیفت متعلق به حساب شما نیست' IN SQLERRM)=0 THEN RAISE; END IF;
  rejected:=true;
 END;
 IF NOT rejected THEN RAISE EXCEPTION 'Senior bypassed assigned-shift guard'; END IF;
 UPDATE public.operator_shifts SET is_active=false WHERE user_id=op AND shift_id=sh AND valid_from=assigned_day;
 UPDATE public.shift_runs SET status='FINALIZED' WHERE status<>'FINALIZED';
 answer:=public.boostan_start_shift_with_message(senior,product,100,t,'TEST start note');
 run_id:=(answer->>'id')::uuid;
 PERFORM public.boostan_end_shift_with_message(senior,0,false,t+interval '1 hour','TEST end note');
 IF (SELECT count(*) FROM public.manager_notifications WHERE sender_id=senior AND source_id=run_id AND kind IN ('SHIFT_START','SHIFT_END'))<>2
 OR NOT EXISTS(SELECT 1 FROM public.manager_notifications WHERE source_id=run_id AND kind='SHIFT_START' AND note='TEST start note')
 OR NOT EXISTS(SELECT 1 FROM public.manager_notifications WHERE source_id=run_id AND kind='SHIFT_END' AND note='TEST end note') THEN RAISE EXCEPTION 'Shift notes lost'; END IF;

 current_shift:=public.boostan_shift_for_time(now());
 IF current_shift IS NULL THEN RAISE EXCEPTION 'No current shift in local test database'; END IF;
 INSERT INTO public.operator_shifts(user_id,shift_id,valid_from,created_at) VALUES(op,current_shift,today_tehran,clock_timestamp());
 IF public.boostan_operator_for_time(now()) IS DISTINCT FROM op THEN RAISE EXCEPTION 'Unexpected current shift assignment; inspect local fixture'; END IF;
 sale_payload:=jsonb_build_object('requestId',sale_request,'paymentType','CASH','paymentMethod','CASH','customerPayableAmount',1000,'note','TEST sale note',
 'items',jsonb_build_array(jsonb_build_object('productId',product,'quantity',1)));
 rejected:=false;
 BEGIN PERFORM public.boostan_create_sale_with_message(sale_payload,senior); EXCEPTION WHEN OTHERS THEN
  IF position('زمان ثبت فروش خارج از شیفت شماست' IN SQLERRM)=0 THEN RAISE; END IF;
  rejected:=true;
 END;
 IF NOT rejected THEN RAISE EXCEPTION 'Senior bypassed sale shift guard'; END IF;
 sale_result:=public.boostan_create_sale_with_message(sale_payload,op);
 PERFORM public.boostan_create_sale_with_message(sale_payload,op);
 IF (SELECT count(*) FROM public.manager_notifications WHERE kind='SALE' AND source_id=(sale_result->>'id')::uuid AND sender_id=op AND note='TEST sale note')<>1 THEN
  RAISE EXCEPTION 'Sale note missing or duplicated on retry';
 END IF;
 RAISE NOTICE 'PASS 06: actual start/end/sale wrappers, role shift restrictions and distinct notes, duplicate sale request';
END $test$;
ROLLBACK;
SELECT 'SENIOR_OPERATOR_DB_TESTS_PASSED_ROLLED_BACK' AS result;
