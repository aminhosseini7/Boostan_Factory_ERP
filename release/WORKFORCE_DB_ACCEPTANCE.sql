-- Run ONLY on the schema-only local test database. All fixtures rolled back.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path=public,pg_temp;
SET LOCAL TIME ZONE 'Asia/Tehran';
DO $$
BEGIN
 IF current_database()<>'boostan_workforce_test' OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet OR inet_server_port()<>55432 THEN
  RAISE EXCEPTION 'Safety stop: use only 127.0.0.1:55432/boostan_workforce_test';
 END IF;
 IF EXISTS(SELECT 1 FROM users) OR EXISTS(SELECT 1 FROM shifts) OR EXISTS(SELECT 1 FROM sales) OR EXISTS(SELECT 1 FROM shift_runs) THEN
  RAISE EXCEPTION 'Safety stop: schema-only database required';
 END IF;
END $$;
DO $test$
DECLARE mgr uuid:=gen_random_uuid(); op uuid:=gen_random_uuid(); senior uuid:=gen_random_uuid(); replacement uuid:=gen_random_uuid();
 pid uuid:=gen_random_uuid(); req uuid:=gen_random_uuid(); req2 uuid:=gen_random_uuid(); night uuid; daytime uuid; current_shift uuid; rid uuid; sid uuid; mid uuid;
 today date:=(now() AT TIME ZONE 'Asia/Tehran')::date; d date:=today+2; at_night timestamptz;
 result jsonb; before_count bigint; before_fin bigint; before_plan bigint; failed boolean;
BEGIN
 INSERT INTO users(id,username,full_name,password_hash,role) VALUES
 (mgr,'test_mgr','Test Manager','not-a-real-password','MANAGER'),(op,'test_op','Test Worker','not-a-real-password','OPERATOR'),
 (senior,'test_senior','Test Senior','not-a-real-password','SENIOR_OPERATOR'),(replacement,'test_new','Test Replacement','not-a-real-password','OPERATOR');
 INSERT INTO products(id,code,name,price,weight_kg) VALUES(pid,'TEST-P','Test basket',1000,0.3);
 INSERT INTO material_items(code,name,material_type) VALUES('RAW-READY','Test raw','RAW_MATERIAL'),('SCRAP-GRIND','Test scrap','GRINDABLE_SCRAP');
 INSERT INTO cleaning_rotation_settings(id,cycle_start_date) VALUES(1,d-20);
 result:=boostan_save_shift_schedules(mgr,d,'[{"name":"Test Night","startTime":"22:00","endTime":"06:00","enabled":true,"initialZone":1},{"name":"Test Day","startTime":"06:00","endTime":"14:00","enabled":true,"initialZone":2}]'::jsonb,'test');
 night:=(result->'shiftIds'->>0)::uuid; daytime:=(result->'shiftIds'->>1)::uuid;
 PERFORM boostan_save_responsibility(mgr,night,op,'PERMANENT',d,NULL,'original');
 PERFORM boostan_save_responsibility(mgr,daytime,replacement,'PERMANENT',d,NULL,'day');
 PERFORM boostan_save_responsibility(mgr,night,senior,'TEMPORARY',d+1,d+1,'leave');
 PERFORM boostan_save_responsibility(mgr,night,replacement,'PERMANENT',d+2,NULL,'permanent');
 IF boostan_operator_for_time((d+1+time '02:00') AT TIME ZONE 'Asia/Tehran') IS DISTINCT FROM op OR
    boostan_operator_for_time((d+2+time '02:00') AT TIME ZONE 'Asia/Tehran') IS DISTINCT FROM senior OR
    boostan_operator_for_time((d+3+time '02:00') AT TIME ZONE 'Asia/Tehran') IS DISTINCT FROM replacement THEN
  RAISE EXCEPTION 'FAIL dated overnight assignment/temporary/permanent';
 END IF;
 failed:=false;
 BEGIN
  PERFORM boostan_save_shift_schedules(mgr,d,'[{"name":"Overlapping","startTime":"05:00","endTime":"07:00","enabled":true,"initialZone":3}]'::jsonb,'bad overlap');
 EXCEPTION WHEN others THEN IF SQLERRM NOT LIKE '%تداخل%' THEN RAISE; END IF; failed:=true; END;
 IF NOT failed THEN RAISE EXCEPTION 'FAIL schedule overlap'; END IF;
 failed:=false;
 BEGIN PERFORM boostan_save_responsibility(senior,night,senior,'PERMANENT',d,NULL,'unauthorized');
 EXCEPTION WHEN insufficient_privilege THEN failed:=true; END;
 IF NOT failed THEN RAISE EXCEPTION 'FAIL unauthorized manager operation'; END IF;
 failed:=false;
 BEGIN PERFORM boostan_save_responsibility(mgr,night,replacement,'TEMPORARY',d+1,d+2,'conflict');
 EXCEPTION WHEN others THEN IF SQLERRM NOT LIKE '%تداخل%' THEN RAISE; END IF; failed:=true; END;
 IF NOT failed THEN RAISE EXCEPTION 'FAIL substitute overlap'; END IF;
 RAISE NOTICE 'PASS 01: overnight, temporary, permanent, overlapping hours and role gates';
 at_night:=(d+1+time '02:00') AT TIME ZONE 'Asia/Tehran';
 result:=boostan_start_shift_with_message(op,pid,100,at_night,'start note');
 rid:=(result->>'id')::uuid;
 IF NOT EXISTS(SELECT 1 FROM shift_runs WHERE id=rid AND operator_id=op AND shift_date=d AND schedule_version_id IS NOT NULL AND cleaning_zone=3) THEN RAISE EXCEPTION 'FAIL owner or cleaning snapshot'; END IF;
 failed:=false;
 BEGIN PERFORM boostan_save_responsibility(mgr,night,senior,'PERMANENT',d,NULL,'illegal transfer');
 EXCEPTION WHEN others THEN IF SQLERRM NOT LIKE '%دارای عملیات ثبت‌شده%' THEN RAISE; END IF; failed:=true; END;
 IF NOT failed THEN RAISE EXCEPTION 'FAIL open run can be reassigned'; END IF;
 failed:=false;
 BEGIN PERFORM boostan_finish_selected_run(senior,rid,10,true,'not owner');
 EXCEPTION WHEN insufficient_privilege THEN failed:=true; END;
 IF NOT failed THEN RAISE EXCEPTION 'FAIL other operator finish'; END IF;
 PERFORM boostan_end_shift_with_message(op,10,true,at_night+interval '1 hour','end note');
 PERFORM boostan_start_shift_with_message(replacement,pid,300,(d+1+time '06:00') AT TIME ZONE 'Asia/Tehran','next start');
 IF NOT EXISTS(SELECT 1 FROM shift_runs WHERE id=rid AND operator_id=op AND status='FINALIZED' AND good_quantity=190 AND gross_quantity=200 AND cleaning_done) OR
    NOT EXISTS(SELECT 1 FROM production_records WHERE shift_run_id=rid AND operator_id=op AND quantity=190 AND defects=10) OR
    NOT EXISTS(SELECT 1 FROM inventory_transactions WHERE reference_id=rid AND transaction_type='PRODUCTION' AND quantity=190 AND operator_id=op) OR
    NOT EXISTS(SELECT 1 FROM material_transactions WHERE reference_id=rid AND transaction_type='PRODUCTION_CONSUMPTION' AND quantity_kg=60) OR
    NOT EXISTS(SELECT 1 FROM material_transactions WHERE reference_id=rid AND transaction_type='PRODUCTION_SCRAP' AND quantity_kg=3)
 THEN RAISE EXCEPTION 'FAIL original production, counter, stock or scrap'; END IF;
 RAISE NOTICE 'PASS 02: frozen owner, cleaning and exact previous production/material calculation';
 -- Today's isolated sales fixture (future test shifts begin on d).
 INSERT INTO shifts(code,name,start_time,end_time) VALUES('TEST-NOW','Test Today','00:00','24:00') RETURNING id INTO current_shift;
 INSERT INTO shift_schedule_versions(shift_id,effective_from,start_time,end_time,enabled,cleaning_initial_zone) VALUES
 (current_shift,today,'00:00','24:00',true,1),(current_shift,today+1,'00:00','24:00',false,1);
 INSERT INTO shift_responsibility_plans(shift_id,kind,user_id,valid_from,reason,created_by) VALUES(current_shift,'PERMANENT',op,today,'fixture',mgr);
 result:=boostan_create_sale_with_message(jsonb_build_object('requestId',gen_random_uuid(),'paymentType','CASH','items',jsonb_build_array(jsonb_build_object('productId',pid,'quantity',1)),'note','test sale'),op);
 sid:=(result->>'id')::uuid;
 IF NOT EXISTS(SELECT 1 FROM sales WHERE id=sid AND operator_id=op AND total_amount=1000) THEN RAISE EXCEPTION 'FAIL sale attribution'; END IF;
 failed:=false;
 BEGIN PERFORM boostan_create_sale_with_message(jsonb_build_object('requestId',gen_random_uuid(),'paymentType','CASH','items',jsonb_build_array(jsonb_build_object('productId',pid,'quantity',2))),senior);
 EXCEPTION WHEN others THEN IF SQLERRM NOT LIKE '%خارج از شیفت%' THEN RAISE; END IF; failed:=true; END;
 IF NOT failed THEN RAISE EXCEPTION 'FAIL sale outside shift'; END IF;
 RAISE NOTICE 'PASS 03: actual sale function and permission';
 SELECT count(*) INTO before_fin FROM financial_entries;
 SELECT count(*) INTO before_plan FROM shift_responsibility_plans;
 before_count:=boostan_message_count(mgr);
 PERFORM boostan_submit_employee_request(senior,req,'LEAVE',d,d+1,'leave reason');
 PERFORM boostan_submit_employee_request(senior,req,'LEAVE',d,d+1,'leave reason');
 PERFORM boostan_submit_employee_request(op,req2,'SUGGESTION',NULL,NULL,'suggestion');
 IF boostan_message_count(mgr)<>before_count+2 OR jsonb_array_length(boostan_my_employee_requests(senior))<>1 OR jsonb_array_length(boostan_my_employee_requests(op))<>1 THEN RAISE EXCEPTION 'FAIL request isolation or duplicate notification'; END IF;
 SELECT id INTO mid FROM manager_notifications WHERE employee_request_id=req;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(boostan_manager_messages(mgr,true,NULL,NULL)) x WHERE x->'employeeRequest'->>'id'=req::text) THEN RAISE EXCEPTION 'FAIL pending manager message'; END IF;
 PERFORM boostan_read_messages(mgr,ARRAY[mid]);
 IF boostan_message_count(mgr)<>before_count+1 OR (SELECT status FROM employee_requests WHERE id=req)<>'PENDING' THEN RAISE EXCEPTION 'FAIL read must not approve'; END IF;
 failed:=false;
 BEGIN PERFORM boostan_decide_employee_request(senior,req,'APPROVED','invalid'); EXCEPTION WHEN insufficient_privilege THEN failed:=true; END;
 IF NOT failed THEN RAISE EXCEPTION 'FAIL operator approval'; END IF;
 PERFORM boostan_decide_employee_request(mgr,req,'APPROVED','approved; arrange coverage separately');
 IF (boostan_my_employee_requests(senior)->0->>'status')<>'APPROVED' OR (SELECT count(*) FROM financial_entries)<>before_fin OR (SELECT count(*) FROM shift_responsibility_plans)<>before_plan THEN RAISE EXCEPTION 'FAIL independent approval'; END IF;
 IF has_table_privilege('anon','public.employee_requests','SELECT') OR has_table_privilege('authenticated','public.shift_responsibility_plans','SELECT') OR has_function_privilege('anon','public.boostan_save_shift_schedules(uuid,date,jsonb,text)','EXECUTE') THEN RAISE EXCEPTION 'FAIL private access'; END IF;
 RAISE NOTICE 'PASS 04: employee requests, read acknowledgements, manager decisions, private access, no postings';
END $test$;
ROLLBACK;
SELECT 'WORKFORCE_ACCEPTANCE_PASSED_ROLLED_BACK' AS result;
