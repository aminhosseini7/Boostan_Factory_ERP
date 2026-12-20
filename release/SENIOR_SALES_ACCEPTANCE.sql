-- Execute only on the empty local workforce test database; all fixtures roll back.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=public,pg_temp;
SET LOCAL TIME ZONE 'Asia/Tehran';
DO $$
BEGIN
  IF current_database()<>'boostan_workforce_test' OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet OR inet_server_port()<>55432 THEN
    RAISE EXCEPTION 'Safety stop: 127.0.0.1:55432/boostan_workforce_test only';
  END IF;
  IF EXISTS(SELECT 1 FROM users) OR EXISTS(SELECT 1 FROM shifts) OR EXISTS(SELECT 1 FROM sales) OR EXISTS(SELECT 1 FROM shift_runs) THEN
    RAISE EXCEPTION 'Safety stop: empty test database required';
  END IF;
END $$;

DO $test$
DECLARE
  mgr uuid:=gen_random_uuid(); op uuid:=gen_random_uuid(); other_op uuid:=gen_random_uuid(); senior uuid:=gen_random_uuid();
  pid uuid:=gen_random_uuid(); shift uuid:=gen_random_uuid(); sid uuid; req uuid:=gen_random_uuid();
  day date:=(now() AT TIME ZONE 'Asia/Tehran')::date; result jsonb; payload jsonb;
  rejected boolean:=false;
BEGIN
  INSERT INTO users(id,username,full_name,password_hash,role) VALUES
    (mgr,'test_manager','Manager','not-a-real-password','MANAGER'),
    (op,'test_op','Operator','not-a-real-password','OPERATOR'),
    (other_op,'test_other','Other operator','not-a-real-password','OPERATOR'),
    (senior,'test_senior','Senior operator','not-a-real-password','SENIOR_OPERATOR');
  INSERT INTO products(id,code,name,price,weight_kg) VALUES(pid,'TEST-SALE','Basket',1000,0.3);
  INSERT INTO inventory_transactions(product_id,transaction_type,quantity,operator_id) VALUES(pid,'OPENING',100,mgr);
  INSERT INTO shifts(id,code,name,start_time,end_time) VALUES(shift,'TEST-SALE','Test full-day','00:00','24:00');
  INSERT INTO shift_schedule_versions(shift_id,effective_from,start_time,end_time,enabled,cleaning_initial_zone) VALUES(shift,day,'00:00','24:00',true,1);
  INSERT INTO shift_responsibility_plans(shift_id,kind,user_id,valid_from,reason,created_by) VALUES(shift,'PERMANENT',op,day,'test fixture',mgr);
  IF boostan_operator_for_time(now()) IS DISTINCT FROM op THEN RAISE EXCEPTION 'FAIL fixture owner'; END IF;

  payload:=jsonb_build_object('requestId',req,'paymentType','CASH','items',jsonb_build_array(jsonb_build_object('productId',pid,'quantity',1)),'note','senior outside own shift');
  result:=boostan_create_sale_with_message(payload,senior);
  sid:=(result->>'id')::uuid;
  IF NOT EXISTS(SELECT 1 FROM sales WHERE id=sid AND operator_id=senior AND entered_by=senior AND total_amount=1000) OR
     NOT EXISTS(SELECT 1 FROM inventory_transactions WHERE reference_id=sid AND transaction_type='SALE' AND operator_id=senior AND quantity=1) OR
     NOT EXISTS(SELECT 1 FROM financial_entries WHERE source_id=sid AND entry_kind='SALE_REVENUE' AND amount=1000 AND created_by=senior) THEN
    RAISE EXCEPTION 'FAIL senior attribution, inventory or revenue';
  END IF;
  result:=boostan_create_sale_with_message(payload,senior);
  IF (result->>'id')::uuid IS DISTINCT FROM sid OR NOT coalesce((result->>'duplicateRequest')::boolean,false) THEN RAISE EXCEPTION 'FAIL idempotent retry'; END IF;

  BEGIN
    PERFORM boostan_create_sale_with_message(payload||jsonb_build_object('requestId',gen_random_uuid(),'duplicateOverride',true),senior);
  EXCEPTION WHEN others THEN
    IF SQLERRM NOT LIKE '%تأیید فروش مشابه فقط توسط مدیر%' THEN RAISE; END IF;
    rejected:=true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'FAIL duplicate override for senior'; END IF;
  RAISE NOTICE 'PASS 01: senior sale during another operator shift, own attribution, stock, revenue and duplicate protection';

  rejected:=false;
  payload:=jsonb_build_object('requestId',gen_random_uuid(),'paymentType','CASH','items',jsonb_build_array(jsonb_build_object('productId',pid,'quantity',2)));
  BEGIN
    PERFORM boostan_create_sale_with_message(payload,other_op);
  EXCEPTION WHEN others THEN
    IF SQLERRM NOT LIKE '%خارج از شیفت%' THEN RAISE; END IF;
    rejected:=true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'FAIL ordinary operator outside shift'; END IF;
  result:=boostan_create_sale_with_message(payload,op);
  IF NOT EXISTS(SELECT 1 FROM sales WHERE id=(result->>'id')::uuid AND operator_id=op AND entered_by=op) THEN RAISE EXCEPTION 'FAIL assigned ordinary operator'; END IF;
  payload:=jsonb_build_object('requestId',gen_random_uuid(),'paymentType','CASH','items',jsonb_build_array(jsonb_build_object('productId',pid,'quantity',3)));
  result:=boostan_create_sale_with_message(payload,mgr);
  IF NOT EXISTS(SELECT 1 FROM sales WHERE id=(result->>'id')::uuid AND operator_id=op AND entered_by=mgr) THEN RAISE EXCEPTION 'FAIL manager existing attribution'; END IF;
  RAISE NOTICE 'PASS 02: ordinary operator still restricted and manager behavior unchanged';

  UPDATE shift_schedule_versions SET enabled=false WHERE shift_id=shift;
  IF boostan_operator_for_time(now()) IS NOT NULL THEN RAISE EXCEPTION 'FAIL no shift fixture'; END IF;
  payload:=jsonb_build_object('requestId',gen_random_uuid(),'paymentType','CASH','items',jsonb_build_array(jsonb_build_object('productId',pid,'quantity',4)));
  result:=boostan_create_sale_with_message(payload,senior);
  IF NOT EXISTS(SELECT 1 FROM sales WHERE id=(result->>'id')::uuid AND operator_id=senior AND entered_by=senior AND total_amount=4000) THEN RAISE EXCEPTION 'FAIL senior without any shift'; END IF;
  IF (SELECT count(*) FROM sales)<>4 OR (SELECT count(*) FROM inventory_transactions WHERE transaction_type='SALE')<>4 THEN RAISE EXCEPTION 'FAIL unexpected postings'; END IF;
  RAISE NOTICE 'PASS 03: senior may sell even when no shift is active';
END $test$;
ROLLBACK;
SELECT 'SENIOR_SALES_ACCEPTANCE_PASSED_ROLLED_BACK' AS result;
