-- Boostan workforce planning, based on production schema and commit 96ee24b.
-- No existing business rows rewritten; versioned work plans and exact shift occurrence routing.
BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL search_path=public,pg_temp;
DO $$ BEGIN IF has_schema_privilege('anon','public','CREATE') OR has_schema_privilege('authenticated','public','CREATE') THEN RAISE EXCEPTION 'Unsafe CREATE permission on public schema'; END IF; END $$;
ALTER TABLE public.shifts DROP CONSTRAINT shifts_code_check;
ALTER TABLE public.shifts ADD CONSTRAINT shifts_code_check CHECK (code ~ '^[A-Z0-9_-]{1,20}$');
ALTER TABLE public.production_records DROP CONSTRAINT production_records_shift_check;
ALTER TABLE public.production_records ADD CONSTRAINT production_records_shift_check CHECK (length(btrim(shift))>0);
ALTER TABLE public.production_records ADD CONSTRAINT production_records_shift_code_fk FOREIGN KEY(shift) REFERENCES public.shifts(code) NOT VALID;

CREATE TABLE public.shift_schedule_versions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 shift_id uuid NOT NULL REFERENCES public.shifts(id),
 effective_from date NOT NULL,
 start_time time NOT NULL,
 end_time time NOT NULL,
 enabled boolean NOT NULL DEFAULT true,
 cleaning_initial_zone smallint CHECK(cleaning_initial_zone BETWEEN 1 AND 3),
 created_by uuid REFERENCES public.users(id),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(start_time<>end_time AND start_time<time '24:00' AND end_time<=time '24:00'),
 UNIQUE(shift_id,effective_from)
);
-- Legacy hours and zone are kept as the baseline. No legacy schedule/worker mutation.
INSERT INTO public.shift_schedule_versions(shift_id,effective_from,start_time,end_time,enabled,cleaning_initial_zone)
SELECT s.id,date '1900-01-01',s.start_time,s.end_time,s.is_active,w.initial_zone
FROM public.shifts s LEFT JOIN LATERAL (
 SELECT os.user_id FROM public.operator_shifts os JOIN public.users u ON u.id=os.user_id
 WHERE os.shift_id=s.id AND os.is_active AND u.is_active AND os.valid_from<=(now() AT TIME ZONE 'Asia/Tehran')::date
 AND (os.valid_to IS NULL OR os.valid_to>=(now() AT TIME ZONE 'Asia/Tehran')::date)
 ORDER BY os.valid_from DESC,os.created_at DESC,os.id DESC LIMIT 1
) base ON true LEFT JOIN public.cleaning_rotation_workers w ON w.user_id=base.user_id AND w.is_active;

CREATE TABLE public.shift_responsibility_plans (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 shift_id uuid NOT NULL REFERENCES public.shifts(id),
 kind text NOT NULL CHECK(kind IN ('PERMANENT','TEMPORARY')),
 user_id uuid REFERENCES public.users(id),
 valid_from date NOT NULL,
 valid_to date,
 reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 created_by uuid NOT NULL REFERENCES public.users(id),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 cancelled_at timestamptz,
 cancelled_by uuid REFERENCES public.users(id),
 CHECK((kind='PERMANENT' AND valid_to IS NULL) OR (kind='TEMPORARY' AND user_id IS NOT NULL AND valid_to>=valid_from AND valid_to IS NOT NULL)),
 CHECK((cancelled_at IS NULL)=(cancelled_by IS NULL))
);
CREATE UNIQUE INDEX shift_permanent_date_unique ON public.shift_responsibility_plans(shift_id,valid_from) WHERE kind='PERMANENT' AND cancelled_at IS NULL;
CREATE INDEX shift_plans_lookup ON public.shift_responsibility_plans(shift_id,kind,valid_from,valid_to) WHERE cancelled_at IS NULL;
ALTER TABLE public.shift_runs ADD COLUMN schedule_version_id uuid REFERENCES public.shift_schedule_versions(id);
ALTER TABLE public.shift_runs ADD COLUMN scheduled_start_at timestamptz;
ALTER TABLE public.shift_runs ADD COLUMN scheduled_end_at timestamptz;
-- Preserve the recorded legacy keys. New occurrences have their own dated uniqueness;
-- a legacy near-midnight misdated record cannot block the next real occurrence.
ALTER TABLE public.shift_runs DROP CONSTRAINT shift_runs_shift_id_shift_date_key;
CREATE UNIQUE INDEX legacy_shift_run_date_unique ON public.shift_runs(shift_id,shift_date) WHERE schedule_version_id IS NULL;
CREATE UNIQUE INDEX versioned_shift_run_date_unique ON public.shift_runs(shift_id,shift_date) WHERE schedule_version_id IS NOT NULL;
ALTER TABLE public.shift_runs ADD CONSTRAINT shift_run_schedule_snapshot_check CHECK (
 (schedule_version_id IS NULL AND scheduled_start_at IS NULL AND scheduled_end_at IS NULL) OR
 (schedule_version_id IS NOT NULL AND scheduled_start_at IS NOT NULL AND scheduled_end_at>scheduled_start_at));

-- Work requests are independent of payroll, collections, shift changes and stock.
CREATE TABLE public.employee_requests (
 id uuid PRIMARY KEY,
 submitted_by uuid NOT NULL REFERENCES public.users(id),
 request_type text NOT NULL CHECK(request_type IN ('LEAVE','SHIFT_CHANGE','SHIFT_SWAP','SALARY_ADVANCE','MAINTENANCE','SUGGESTION','OTHER')),
 from_date date, to_date date,
 note text NOT NULL CHECK(length(btrim(note)) BETWEEN 1 AND 2000),
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','REJECTED')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 decided_by uuid REFERENCES public.users(id),
 decided_at timestamptz,
 decision_note text CHECK(length(decision_note)<=2000),
 CHECK((from_date IS NULL AND to_date IS NULL) OR (from_date IS NOT NULL AND to_date IS NOT NULL AND to_date>=from_date)),
 CHECK(request_type NOT IN ('LEAVE','SHIFT_CHANGE','SHIFT_SWAP') OR from_date IS NOT NULL),
 CHECK((status='PENDING' AND decided_by IS NULL AND decided_at IS NULL AND decision_note IS NULL) OR
 (status<>'PENDING' AND decided_by IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE INDEX employee_requests_owner ON public.employee_requests(submitted_by,created_at DESC,id DESC);
ALTER TABLE public.manager_notifications ADD COLUMN employee_request_id uuid UNIQUE REFERENCES public.employee_requests(id);
ALTER TABLE public.manager_notifications DROP CONSTRAINT manager_notifications_kind_check;
ALTER TABLE public.manager_notifications ADD CONSTRAINT manager_notifications_kind_check CHECK(kind IN ('SHIFT_START','SHIFT_END','SALE','COLLECTION','EMPLOYEE_REQUEST'));
ALTER TABLE public.manager_notifications ADD CONSTRAINT manager_notifications_employee_link CHECK (
 (kind='EMPLOYEE_REQUEST' AND employee_request_id IS NOT NULL AND employee_request_id=source_id) OR
 (kind<>'EMPLOYEE_REQUEST' AND employee_request_id IS NULL));
ALTER TABLE public.shift_schedule_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shift_responsibility_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shift_schedule_versions,public.shift_responsibility_plans,public.employee_requests FROM PUBLIC,anon,authenticated,service_role;

-- A factory uses one machine/counter. All plan edits and shift-sensitive operations
-- share the same transaction advisory lock; no overlapping production windows.
CREATE FUNCTION public.boostan_workforce_lock() RETURNS void LANGUAGE sql SET search_path='' AS $$
 SELECT pg_advisory_xact_lock(hashtextextended('boostan:workforce',0));
$$;
CREATE FUNCTION public.boostan_shift_occurrences(p_day date)
RETURNS TABLE(shift_id uuid,version_id uuid,code text,name text,shift_date date,start_at timestamptz,end_at timestamptz,initial_zone smallint)
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT s.id,v.id,s.code::text,s.name::text,p_day,
 (p_day+v.start_time) AT TIME ZONE 'Asia/Tehran',
 ((p_day+CASE WHEN v.end_time<v.start_time THEN 1 ELSE 0 END)+v.end_time) AT TIME ZONE 'Asia/Tehran',v.cleaning_initial_zone
 FROM public.shifts s CROSS JOIN LATERAL (
 SELECT x.* FROM public.shift_schedule_versions x WHERE x.shift_id=s.id AND x.effective_from<=p_day ORDER BY x.effective_from DESC LIMIT 1
 ) v WHERE v.enabled;
$$;
CREATE FUNCTION public.boostan_planned_operator(p_shift uuid,p_day date) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE v_user uuid;
BEGIN
 SELECT p.user_id INTO v_user FROM public.shift_responsibility_plans p WHERE p.shift_id=p_shift AND p.cancelled_at IS NULL AND p.kind='TEMPORARY'
 AND p.valid_from<=p_day AND p.valid_to>=p_day ORDER BY p.valid_from DESC,p.created_at DESC,p.id DESC LIMIT 1;
 IF NOT FOUND THEN
  SELECT p.user_id INTO v_user FROM public.shift_responsibility_plans p WHERE p.shift_id=p_shift AND p.cancelled_at IS NULL AND p.kind='PERMANENT'
  AND p.valid_from<=p_day ORDER BY p.valid_from DESC,p.created_at DESC,p.id DESC LIMIT 1;
  IF NOT FOUND THEN
   SELECT os.user_id INTO v_user FROM public.operator_shifts os JOIN public.users u ON u.id=os.user_id
   WHERE os.shift_id=p_shift AND os.is_active AND u.is_active AND os.valid_from<=p_day AND (os.valid_to IS NULL OR os.valid_to>=p_day)
   ORDER BY os.valid_from DESC,os.created_at DESC,os.id DESC LIMIT 1;
  END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM public.users WHERE id=v_user AND is_active) THEN RETURN v_user; END IF;
 RETURN NULL; -- never fall back to the displaced worker when a new assignee is inactive
END $$;
-- An already opened run freezes responsibility. Legacy runs may have an incorrect
-- shift_date near midnight: match their actual start within the occurrence as well.
CREATE FUNCTION public.boostan_occurrence_run(p_shift uuid,p_day date,p_start timestamptz,p_end timestamptz) RETURNS uuid
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT r.id FROM public.shift_runs r WHERE r.shift_id=p_shift AND
 ((r.schedule_version_id IS NOT NULL AND r.shift_date=p_day) OR (r.schedule_version_id IS NULL AND r.started_at>=p_start-interval '30 minutes' AND r.started_at<p_end))
 ORDER BY (r.shift_date=p_day) DESC,r.started_at DESC,r.id DESC LIMIT 1;
$$;
CREATE OR REPLACE FUNCTION public.boostan_operator_for_shift_date(p_shift uuid,p_day date) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE v_user uuid; r_id uuid;
BEGIN
 SELECT public.boostan_occurrence_run(o.shift_id,o.shift_date,o.start_at,o.end_at) INTO r_id
 FROM public.boostan_shift_occurrences(p_day) o WHERE o.shift_id=p_shift;
 IF r_id IS NOT NULL THEN
  SELECT operator_id INTO v_user FROM public.shift_runs WHERE id=r_id;
  RETURN v_user;
 END IF;
 RETURN public.boostan_planned_operator(p_shift,p_day);
END $$;
CREATE FUNCTION public.boostan_current_occurrence(p_at timestamptz)
RETURNS TABLE(shift_id uuid,version_id uuid,code text,name text,shift_date date,start_at timestamptz,end_at timestamptz,initial_zone smallint)
LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE d date:=(p_at AT TIME ZONE 'Asia/Tehran')::date; matches int;
BEGIN
 SELECT count(*) INTO matches FROM (SELECT * FROM public.boostan_shift_occurrences(d-1) UNION ALL SELECT * FROM public.boostan_shift_occurrences(d)) o
 WHERE p_at>=o.start_at AND p_at<o.end_at;
 IF matches>1 THEN RAISE EXCEPTION 'تداخل ساعات شیفت؛ مدیر برنامه را اصلاح کند'; END IF;
 RETURN QUERY SELECT o.* FROM (SELECT * FROM public.boostan_shift_occurrences(d-1) UNION ALL SELECT * FROM public.boostan_shift_occurrences(d)) o
 WHERE p_at>=o.start_at AND p_at<o.end_at;
END $$;
CREATE OR REPLACE FUNCTION public.boostan_shift_for_time(p_at timestamptz) RETURNS uuid LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT o.shift_id FROM public.boostan_current_occurrence(p_at) o;
$$;
CREATE OR REPLACE FUNCTION public.boostan_operator_for_time(p_at timestamptz) RETURNS uuid LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT public.boostan_operator_for_shift_date(o.shift_id,o.shift_date) FROM public.boostan_current_occurrence(p_at) o;
$$;
CREATE FUNCTION public.boostan_start_occurrence(p_actor uuid,p_at timestamptz)
RETURNS TABLE(shift_id uuid,version_id uuid,code text,name text,shift_date date,start_at timestamptz,end_at timestamptz,initial_zone smallint)
LANGUAGE sql STABLE SET search_path='' AS $$
 WITH d AS (SELECT (p_at AT TIME ZONE 'Asia/Tehran')::date AS day),
 candidates AS (
 SELECT o.* FROM d CROSS JOIN LATERAL (SELECT * FROM public.boostan_shift_occurrences(d.day-1)
 UNION ALL SELECT * FROM public.boostan_shift_occurrences(d.day)
 UNION ALL SELECT * FROM public.boostan_shift_occurrences(d.day+1)) o
 WHERE p_at>=o.start_at-interval '30 minutes' AND p_at<o.end_at
 AND public.boostan_operator_for_shift_date(o.shift_id,o.shift_date)=p_actor
 AND public.boostan_occurrence_run(o.shift_id,o.shift_date,o.start_at,o.end_at) IS NULL
 )
 SELECT c.* FROM candidates c ORDER BY (p_at>=c.start_at) DESC,c.start_at,c.shift_id LIMIT 1;
$$;
CREATE OR REPLACE FUNCTION public.boostan_shift_for_start(p_actor uuid,p_at timestamptz DEFAULT now()) RETURNS uuid LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT o.shift_id FROM public.boostan_start_occurrence(p_actor,p_at) o;
$$;
CREATE FUNCTION public.boostan_shift_cleaning_zone(p_initial smallint,p_actor uuid,p_day date) RETURNS smallint LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE d date;
BEGIN
 SELECT cycle_start_date INTO d FROM public.cleaning_rotation_settings WHERE id=1;
 IF d IS NULL OR p_day<d THEN RETURN NULL; END IF;
 IF p_initial IS NULL THEN RETURN public.boostan_cleaning_zone(p_actor,p_day); END IF;
 RETURN (((p_initial-1+((p_day-d)/10)%3)%3)+1)::smallint;
END $$;

-- Validate a batch at every schedule boundary, including the previous/next
-- operational day. Between boundaries the daily pattern is identical.
CREATE FUNCTION public.boostan_validate_schedule() RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE d date; t date:=(now() AT TIME ZONE 'Asia/Tehran')::date+1; a record;
BEGIN
 FOR d IN SELECT DISTINCT day FROM (
 SELECT t+i AS day FROM generate_series(0,2) i UNION ALL
 SELECT v.effective_from+i FROM public.shift_schedule_versions v CROSS JOIN generate_series(-1,1) i WHERE v.effective_from>=t
 ) s WHERE day>=t ORDER BY day LOOP
  SELECT x.name AS left_name,y.name AS right_name INTO a FROM public.boostan_shift_occurrences(d) x
  CROSS JOIN LATERAL (SELECT * FROM public.boostan_shift_occurrences(d) UNION ALL SELECT * FROM public.boostan_shift_occurrences(d-1)
  UNION ALL SELECT * FROM public.boostan_shift_occurrences(d+1)) y
  WHERE (x.shift_id,x.shift_date)<>(y.shift_id,y.shift_date) AND x.start_at<y.end_at AND y.start_at<x.end_at LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION 'تداخل ساعات شیفت «%» و «%» در تاریخ %',a.left_name,a.right_name,d; END IF;
 END LOOP;
END $$;

CREATE FUNCTION public.boostan_save_shift_schedules(p_actor uuid,p_day date,p_rows jsonb,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t date:=(now() AT TIME ZONE 'Asia/Tehran')::date; x jsonb; sid uuid; v_name text; st time; en time; enabled boolean; zone smallint; ids uuid[]:=ARRAY[]::uuid[]; old_version jsonb; expected_id uuid; expected_at timestamptz; seen_id uuid; seen_at timestamptz;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER']);
 PERFORM public.boostan_workforce_lock();
 IF p_day IS NULL OR p_day<t+1 OR p_day>t+366 OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 50
 OR length(btrim(coalesce(p_reason,''))) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'تاریخ شروع تغییر ساعات باید از فردا تا یک سال آینده باشد؛ علت را وارد کنید'; END IF;
 FOR x IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
  sid:=nullif(x->>'shiftId','')::uuid; v_name:=btrim(coalesce(x->>'name',''));
  IF (x->>'startTime') IS NULL OR (x->>'endTime') IS NULL OR (x->>'startTime')!~'^([01][0-9]|2[0-3]):[0-5][0-9]$' OR (x->>'endTime')!~'^([01][0-9]|2[0-3]):[0-5][0-9]$'
    OR jsonb_typeof(x->'enabled') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'ساعت یا وضعیت شیفت نامعتبر است'; END IF;
  st:=(x->>'startTime')::time; en:=(x->>'endTime')::time; enabled:=(x->>'enabled')::boolean; zone:=nullif(x->>'initialZone','')::smallint;
  IF st=en OR (zone IS NOT NULL AND zone NOT BETWEEN 1 AND 3) THEN RAISE EXCEPTION 'ساعت شروع و پایان باید متفاوت و ناحیه نظافت معتبر باشد'; END IF;
  IF sid IS NULL THEN
   IF length(v_name) NOT BETWEEN 1 AND 50 OR zone IS NULL THEN RAISE EXCEPTION 'برای شیفت جدید نام و ناحیه نظافت الزامی است'; END IF;
   IF EXISTS(SELECT 1 FROM public.shifts s WHERE s.name=v_name) THEN RAISE EXCEPTION 'نام شیفت تکراری است'; END IF;
   INSERT INTO public.shifts(code,name,start_time,end_time,is_active) VALUES('S-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16)),v_name,st,en,enabled) RETURNING id INTO sid;
  ELSE
   IF NOT EXISTS(SELECT 1 FROM public.shifts WHERE id=sid) THEN RAISE EXCEPTION 'شیفت پیدا نشد'; END IF;
   expected_id:=nullif(x->>'expectedVersionId','')::uuid; expected_at:=nullif(x->>'expectedVersionAt','')::timestamptz;
   SELECT v.id,v.created_at INTO seen_id,seen_at FROM public.shift_schedule_versions v WHERE v.shift_id=sid AND v.effective_from<=p_day ORDER BY v.effective_from DESC LIMIT 1;
   IF seen_id IS DISTINCT FROM expected_id OR seen_at IS DISTINCT FROM expected_at THEN RAISE EXCEPTION 'برنامه تغییر کرده است؛ تاریخ را دوباره نمایش دهید'; END IF;
  END IF;
  IF sid=ANY(ids) THEN RAISE EXCEPTION 'شیفت تکراری در فرم'; END IF;
  ids:=array_append(ids,sid);
  IF EXISTS(SELECT 1 FROM public.shift_runs WHERE shift_id=sid AND (shift_date>=p_day OR (started_at AT TIME ZONE 'Asia/Tehran')::date>=p_day)) THEN RAISE EXCEPTION 'برای تاریخ تغییر، شیفتی قبلاً ثبت شده است'; END IF;
  SELECT to_jsonb(v) INTO old_version FROM public.shift_schedule_versions v WHERE v.shift_id=sid AND v.effective_from=p_day;
  INSERT INTO public.shift_schedule_versions(shift_id,effective_from,start_time,end_time,enabled,cleaning_initial_zone,created_by)
  VALUES(sid,p_day,st,en,enabled,zone,p_actor)
  ON CONFLICT(shift_id,effective_from) DO UPDATE SET start_time=excluded.start_time,end_time=excluded.end_time,enabled=excluded.enabled,cleaning_initial_zone=excluded.cleaning_initial_zone,created_by=p_actor,created_at=clock_timestamp();
  INSERT INTO public.activity_logs(user_id,action,entity_type,entity_id,details) VALUES(p_actor,'SHIFT_SCHEDULE_VERSION','WORKFORCE',sid,jsonb_build_object('old',old_version,'new',x,'effectiveFrom',p_day,'reason',p_reason));
 END LOOP;
 PERFORM public.boostan_validate_schedule();
 INSERT INTO public.activity_logs(user_id,action,entity_type,details) VALUES(p_actor,'SAVE_SHIFT_SCHEDULES','WORKFORCE',jsonb_build_object('effectiveFrom',p_day,'rows',p_rows,'shiftIds',ids,'reason',p_reason));
 RETURN jsonb_build_object('shiftIds',ids);
END $$;

CREATE FUNCTION public.boostan_assert_future_occurrence(p_shift uuid,p_day date) RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE o record;
BEGIN
 IF p_day IS NULL THEN RAISE EXCEPTION 'تاریخ معتبر لازم است'; END IF;
 SELECT * INTO o FROM public.boostan_shift_occurrences(p_day) WHERE shift_id=p_shift;
 IF NOT FOUND OR o.end_at<=clock_timestamp() OR
 public.boostan_occurrence_run(o.shift_id,o.shift_date,o.start_at,o.end_at) IS NOT NULL OR
 EXISTS(SELECT 1 FROM public.sales WHERE sold_at>=o.start_at AND sold_at<o.end_at) THEN
  RAISE EXCEPTION 'شیفت غیرفعال، پایان‌یافته یا دارای عملیات ثبت‌شده است؛ شیفت بعدی را انتخاب کنید';
 END IF;
END $$;
CREATE FUNCTION public.boostan_save_responsibility(p_actor uuid,p_shift uuid,p_user uuid,p_kind text,p_from date,p_to date,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE id uuid; t date:=(now() AT TIME ZONE 'Asia/Tehran')::date;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER']);
 PERFORM public.boostan_workforce_lock();
 IF p_kind IS NULL OR p_kind NOT IN ('PERMANENT','TEMPORARY') OR p_from IS NULL OR p_from<t-1 OR p_from>t+366
 OR length(btrim(coalesce(p_reason,''))) NOT BETWEEN 1 AND 500
 OR (p_kind='TEMPORARY' AND (p_user IS NULL OR p_to IS NULL OR p_to<p_from OR p_to>t+366))
 OR (p_kind='PERMANENT' AND p_to IS NOT NULL) THEN RAISE EXCEPTION 'اطلاعات انتساب معتبر نیست'; END IF;
 IF p_user IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.users WHERE users.id=p_user AND is_active AND role IN ('OPERATOR','SENIOR_OPERATOR')) THEN RAISE EXCEPTION 'اپراتور فعال انتخاب کنید'; END IF;
 PERFORM public.boostan_assert_future_occurrence(p_shift,p_from);
 IF p_kind='TEMPORARY' AND EXISTS(SELECT 1 FROM public.shift_responsibility_plans p WHERE p.shift_id=p_shift AND p.kind='TEMPORARY' AND p.cancelled_at IS NULL AND p.valid_from<=p_to AND p.valid_to>=p_from) THEN
  RAISE EXCEPTION 'بازه جانشینی با جانشینی دیگری تداخل دارد';
 END IF;
 IF p_kind='PERMANENT' AND EXISTS(SELECT 1 FROM public.shift_responsibility_plans p WHERE p.shift_id=p_shift AND p.kind='PERMANENT' AND p.cancelled_at IS NULL AND p.valid_from=p_from) THEN
  RAISE EXCEPTION 'برای این تاریخ تغییر دائمی ثبت شده؛ ابتدا برنامه آینده را لغو کنید';
 END IF;
 INSERT INTO public.shift_responsibility_plans(shift_id,kind,user_id,valid_from,valid_to,reason,created_by)
 VALUES(p_shift,p_kind,p_user,p_from,p_to,btrim(p_reason),p_actor) RETURNING shift_responsibility_plans.id INTO id;
 INSERT INTO public.activity_logs(user_id,action,entity_type,entity_id,details) VALUES(p_actor,'SAVE_SHIFT_RESPONSIBILITY','WORKFORCE',id,jsonb_build_object('shiftId',p_shift,'userId',p_user,'kind',p_kind,'from',p_from,'to',p_to,'reason',p_reason));
 RETURN jsonb_build_object('id',id);
END $$;
CREATE FUNCTION public.boostan_cancel_responsibility(p_actor uuid,p_id uuid,p_from date,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.shift_responsibility_plans%ROWTYPE;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER']); PERFORM public.boostan_workforce_lock();
 IF length(btrim(coalesce(p_reason,''))) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'علت لغو را وارد کنید'; END IF;
 SELECT * INTO r FROM public.shift_responsibility_plans WHERE id=p_id AND cancelled_at IS NULL FOR UPDATE;
 IF NOT FOUND OR p_from IS NULL OR p_from<r.valid_from OR (r.kind='PERMANENT' AND p_from<>r.valid_from) OR (r.kind='TEMPORARY' AND p_from>r.valid_to) THEN RAISE EXCEPTION 'تاریخ لغو معتبر نیست'; END IF;
 -- Allow cancelling a future disabled shift's plan, but never alter an operated occurrence.
 IF EXISTS(SELECT 1 FROM public.boostan_shift_occurrences(p_from) WHERE shift_id=r.shift_id) OR p_from<=(now() AT TIME ZONE 'Asia/Tehran')::date THEN
  PERFORM public.boostan_assert_future_occurrence(r.shift_id,p_from);
 ELSIF EXISTS(SELECT 1 FROM public.shift_runs WHERE shift_id=r.shift_id AND shift_date=p_from) THEN
  RAISE EXCEPTION 'شیفت دارای عملیات ثبت‌شده است';
 END IF;
 IF p_from=r.valid_from THEN UPDATE public.shift_responsibility_plans SET cancelled_at=clock_timestamp(),cancelled_by=p_actor WHERE id=p_id;
 ELSE UPDATE public.shift_responsibility_plans SET valid_to=p_from-1 WHERE id=p_id; END IF;
 INSERT INTO public.activity_logs(user_id,action,entity_type,entity_id,details) VALUES(p_actor,'CANCEL_SHIFT_RESPONSIBILITY','WORKFORCE',p_id,jsonb_build_object('old',to_jsonb(r),'from',p_from,'reason',p_reason));
 RETURN jsonb_build_object('id',p_id);
END $$;

-- Start: same counter/finalization pipeline, with an exact dated occurrence and
-- pinned owner/zone. The old production engine itself is not replaced.
CREATE OR REPLACE FUNCTION public.boostan_start_shift(p_actor uuid,p_product uuid,p_counter numeric,p_at timestamptz DEFAULT now(),p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE o record; v_prev public.shift_runs%ROWTYPE; v_new public.shift_runs%ROWTYPE; z smallint; cycle_day date;
BEGIN
 PERFORM public.boostan_workforce_lock();
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER','OPERATOR','SENIOR_OPERATOR']);
 IF p_counter IS NULL OR p_counter<0 OR p_counter<>trunc(p_counter) THEN RAISE EXCEPTION 'عدد کانتر معتبر نیست'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.products WHERE id=p_product AND is_active) THEN RAISE EXCEPTION 'محصول انتخاب‌شده فعال نیست'; END IF;
 -- Detect data drift rather than arbitrarily select an overlapping window.
 PERFORM 1 FROM public.boostan_current_occurrence(p_at);
 SELECT * INTO o FROM public.boostan_start_occurrence(p_actor,p_at);
 IF NOT FOUND THEN RAISE EXCEPTION 'شیفت قابل شروع برای حساب شما وجود ندارد یا کانتر آن قبلاً ثبت شده است'; END IF;
 z:=public.boostan_shift_cleaning_zone(o.initial_zone,p_actor,o.shift_date);
 SELECT cycle_start_date INTO cycle_day FROM public.cleaning_rotation_settings WHERE id=1;
 IF cycle_day IS NOT NULL AND o.shift_date>=cycle_day AND z IS NULL THEN RAISE EXCEPTION 'ناحیه نظافت شیفت تعیین نشده است؛ مدیر برنامه نظافت را تکمیل کند'; END IF;
 IF (SELECT count(*) FROM public.shift_runs WHERE status<>'FINALIZED' AND end_counter IS NULL)>1 THEN RAISE EXCEPTION 'چند شیفت بدون کانتر پایان وجود دارد؛ مدیر بررسی کند'; END IF;
 SELECT * INTO v_prev FROM public.shift_runs WHERE status<>'FINALIZED' AND end_counter IS NULL ORDER BY started_at DESC LIMIT 1 FOR UPDATE;
 IF FOUND THEN
  IF p_at<=v_prev.started_at THEN RAISE EXCEPTION 'زمان شروع از شیفت قبلی عقب‌تر است'; END IF;
  IF p_counter<v_prev.start_counter THEN RAISE EXCEPTION 'عدد کانتر نمی‌تواند از کانتر قبلی کمتر باشد'; END IF;
  UPDATE public.shift_runs SET end_counter=p_counter,gross_quantity=p_counter-v_prev.start_counter,
   status=CASE WHEN defects IS NULL THEN 'AWAITING_DEFECTS' ELSE status END,updated_at=now()
  WHERE id=v_prev.id RETURNING * INTO v_prev;
  IF v_prev.defects IS NOT NULL THEN PERFORM public.boostan_finalize_shift_run(v_prev.id); END IF;
 END IF;
 INSERT INTO public.shift_runs(shift_id,operator_id,product_id,shift_date,start_counter,started_at,status,note,cleaning_zone,schedule_version_id,scheduled_start_at,scheduled_end_at)
 VALUES(o.shift_id,p_actor,p_product,o.shift_date,p_counter,p_at,'ACTIVE',nullif(p_note,''),z,o.version_id,o.start_at,o.end_at) RETURNING * INTO v_new;
 PERFORM public.boostan_log(p_actor,'START_SHIFT','SHIFT_RUN',v_new.id,jsonb_build_object('counter',p_counter,'productId',p_product));
 RETURN to_jsonb(v_new);
END $$;

-- Finish exact run. Scheduled assignment changes do not revoke ownership
-- of older unfinished runs. Managers may complete missing defects with reason,
-- but cannot falsely confirm the operator's cleaning.
CREATE FUNCTION public.boostan_finish_run_core(p_actor uuid,p_run uuid,p_defects numeric,p_cleaning_done boolean,p_at timestamptz,p_note text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE r public.shift_runs%ROWTYPE; v_role text; z smallint; cycle_day date; outrow jsonb;
BEGIN
 PERFORM public.boostan_workforce_lock();
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER','OPERATOR','SENIOR_OPERATOR']);
 SELECT role INTO v_role FROM public.users WHERE id=p_actor;
 IF p_defects IS NULL OR p_defects<0 OR p_defects<>trunc(p_defects) THEN RAISE EXCEPTION 'تعداد معیوب معتبر نیست'; END IF;
 SELECT * INTO r FROM public.shift_runs WHERE id=p_run FOR UPDATE;
 IF NOT FOUND OR r.status='FINALIZED' THEN RAISE EXCEPTION 'شیفت باز پیدا نشد یا قبلاً نهایی شده است'; END IF;
 IF r.operator_id<>p_actor AND v_role<>'MANAGER' THEN RAISE EXCEPTION 'این شیفت متعلق به حساب شما نیست' USING ERRCODE='42501'; END IF;
 IF v_role='MANAGER' AND r.operator_id<>p_actor THEN
  IF length(btrim(coalesce(p_note,'')))<5 OR r.defects IS NOT NULL OR coalesce(p_cleaning_done,false) THEN RAISE EXCEPTION 'مدیر فقط با ذکر علت و بدون تأیید نظافت می‌تواند معیوب ثبت‌نشده را تکمیل کند'; END IF;
 END IF;
 z:=CASE WHEN r.schedule_version_id IS NOT NULL THEN r.cleaning_zone ELSE coalesce(r.cleaning_zone,public.boostan_cleaning_zone(r.operator_id,r.shift_date)) END;
 SELECT cycle_start_date INTO cycle_day FROM public.cleaning_rotation_settings WHERE id=1;
 IF cycle_day IS NOT NULL AND r.shift_date>=cycle_day AND z IS NULL AND v_role<>'MANAGER' THEN
  -- Existing open runs predate this upgrade; allow the dated shift plan to supply
  -- their missing zone, without altering a finalized record.
  SELECT public.boostan_shift_cleaning_zone(o.initial_zone,r.operator_id,r.shift_date) INTO z FROM public.boostan_shift_occurrences(r.shift_date) o WHERE o.shift_id=r.shift_id;
  IF z IS NULL THEN RAISE EXCEPTION 'ناحیه نظافت تعیین نشده است؛ مدیر پایان شیفت را بررسی کند'; END IF;
 END IF;
 IF coalesce(p_cleaning_done,false) AND (r.operator_id<>p_actor OR z IS NULL) THEN RAISE EXCEPTION 'تأیید نظافت فقط توسط مسئول دارای ناحیه مجاز است'; END IF;
 UPDATE public.shift_runs SET defects=p_defects,defect_recorded_at=p_at,
 note=coalesce(nullif(p_note,''),note),cleaning_zone=z,
 cleaning_done=CASE WHEN r.operator_id=p_actor THEN coalesce(p_cleaning_done,false) ELSE r.cleaning_done END,
 cleaning_confirmed_at=CASE WHEN r.operator_id<>p_actor THEN r.cleaning_confirmed_at WHEN coalesce(p_cleaning_done,false) THEN p_at ELSE NULL END,
 cleaning_confirmed_by=CASE WHEN r.operator_id<>p_actor THEN r.cleaning_confirmed_by WHEN coalesce(p_cleaning_done,false) THEN p_actor ELSE NULL END,
 status=CASE WHEN end_counter IS NULL THEN 'AWAITING_NEXT_COUNTER' ELSE status END,updated_at=now()
 WHERE id=r.id RETURNING * INTO r;
 IF r.end_counter IS NOT NULL THEN outrow:=public.boostan_finalize_shift_run(r.id); ELSE outrow:=to_jsonb(r); END IF;
 PERFORM public.boostan_log(p_actor,'END_SHIFT','SHIFT_RUN',r.id,jsonb_build_object('defects',p_defects,'cleaningZone',z,'cleaningDone',r.cleaning_done,'originalOperatorId',r.operator_id,'managerCompletion',v_role='MANAGER' AND r.operator_id<>p_actor));
 RETURN outrow;
END $$;
CREATE OR REPLACE FUNCTION public.boostan_end_shift_with_cleaning(p_actor uuid,p_defects numeric,p_cleaning_done boolean DEFAULT false,p_at timestamptz DEFAULT now(),p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE rid uuid; v_role text;
BEGIN
 PERFORM public.boostan_workforce_lock();
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER','OPERATOR','SENIOR_OPERATOR']);
 SELECT role INTO v_role FROM public.users WHERE id=p_actor;
 SELECT id INTO rid FROM public.shift_runs WHERE status<>'FINALIZED' AND (operator_id=p_actor OR v_role='MANAGER') ORDER BY (defects IS NULL) DESC,started_at DESC,id DESC LIMIT 1;
 RETURN public.boostan_finish_run_core(p_actor,rid,p_defects,p_cleaning_done,p_at,p_note);
END $$;
CREATE FUNCTION public.boostan_finish_selected_run(p_actor uuid,p_run uuid,p_defects numeric,p_cleaning_done boolean,p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 result:=public.boostan_finish_run_core(p_actor,p_run,p_defects,p_cleaning_done,clock_timestamp(),p_note);
 PERFORM public.boostan_emit_operator_note(p_actor,'SHIFT_END',p_run,p_note);
 RETURN result;
END $$;

-- Preserve the deployed sale function (including all stock/finance logic);
-- inject only the shared lock before role resolution. Fail if source drifted.
DO $migration$
DECLARE d text; needle text:='begin'||chr(10)||'  select role into v_actor_role from users where id=p_actor and is_active=true;';
BEGIN
 d:=pg_get_functiondef('public.boostan_create_sale(jsonb,uuid)'::regprocedure);
 IF position(needle IN d)=0 OR position('v_operator := boostan_operator_for_time(v_sold_at)' IN d)=0 THEN
  RAISE EXCEPTION 'Unexpected live sales function, inspect before deploying';
 END IF;
 EXECUTE replace(d,needle,'begin'||chr(10)||'  perform public.boostan_workforce_lock();'||chr(10)||'  select role into v_actor_role from users where id=p_actor and is_active=true;');
END $migration$;

-- For new runs the stored zone is the historical truth; preserve the old
-- display expression for all legacy records.
CREATE OR REPLACE VIEW public.v_production_summary AS
 SELECT pr.id,
    pr.product_id,
    p.name AS product_name,
    pr.operator_id,
    u.full_name AS operator_name,
    pr.quantity,
    pr.gross_quantity,
    pr.defects,
    pr.shift,
    pr.production_at,
    pr.note,
    pr.shift_run_id,
    p.weight_kg,
    p.code AS product_code,
    CASE WHEN sr.schedule_version_id IS NOT NULL THEN sr.cleaning_zone ELSE public.boostan_cleaning_zone(pr.operator_id, COALESCE(sr.shift_date, ((pr.production_at AT TIME ZONE 'Asia/Tehran'::text))::date)) END AS cleaning_zone,
    COALESCE(sr.cleaning_done, false) AS cleaning_done,
    sr.cleaning_confirmed_at
   FROM (((public.production_records pr
     JOIN public.products p ON ((p.id = pr.product_id)))
     JOIN public.users u ON ((u.id = pr.operator_id)))
     LEFT JOIN public.shift_runs sr ON ((sr.id = pr.shift_run_id)));

CREATE OR REPLACE VIEW public.v_shift_runs AS
 SELECT sr.id,
    sr.shift_id,
    s.code AS shift_code,
    s.name AS shift_name,
    sr.operator_id,
    u.full_name AS operator_name,
    sr.product_id,
    p.name AS product_name,
    sr.shift_date,
    sr.start_counter,
    sr.end_counter,
    sr.defects,
    sr.gross_quantity,
    sr.good_quantity,
    sr.started_at,
    sr.defect_recorded_at,
    sr.finalized_at,
    sr.status,
    sr.note,
    p.code AS product_code,
    CASE WHEN sr.schedule_version_id IS NOT NULL THEN sr.cleaning_zone ELSE COALESCE(sr.cleaning_zone, public.boostan_cleaning_zone(sr.operator_id, sr.shift_date)) END AS cleaning_zone,
    sr.cleaning_done,
    sr.cleaning_confirmed_at,
    sr.cleaning_confirmed_by
   FROM (((public.shift_runs sr
     JOIN public.shifts s ON ((s.id = sr.shift_id)))
     JOIN public.users u ON ((u.id = sr.operator_id)))
     JOIN public.products p ON ((p.id = sr.product_id)));

CREATE OR REPLACE FUNCTION public.boostan_edit_user_access(p_actor uuid, p_target uuid, p_role text, p_active boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
 IF p_active IS FALSE AND EXISTS(SELECT 1 FROM public.shift_runs WHERE operator_id=p_target AND status<>'FINALIZED' AND defects IS NULL) THEN RAISE EXCEPTION 'ابتدا پایان شیفت و معیوب این کاربر را ثبت کنید؛ مسئولیت شیفت باز قابل انتقال نیست'; END IF;
 UPDATE public.users SET role=coalesce(p_role,role),is_active=coalesce(p_active,is_active),updated_at=clock_timestamp()
 WHERE id=p_target RETURNING * INTO new_row;
 IF old_row.role IS DISTINCT FROM new_row.role OR old_row.is_active IS DISTINCT FROM new_row.is_active THEN
  INSERT INTO public.activity_logs(user_id,action,entity_type,entity_id,details)
  VALUES(p_actor,'EDIT_USER_ACCESS','USER',p_target,jsonb_build_object('oldRole',old_row.role,'newRole',new_row.role,'oldActive',old_row.is_active,'newActive',new_row.is_active));
 END IF;
 RETURN jsonb_build_object('id',new_row.id,'username',new_row.username,'fullName',new_row.full_name,'role',new_row.role,'isActive',new_row.is_active);
END $$;

CREATE FUNCTION public.boostan_workforce_overview(p_actor uuid,p_day date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t date:=(now() AT TIME ZONE 'Asia/Tehran')::date; result jsonb;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER']);
 IF p_day IS NULL OR p_day<t-366 OR p_day>t+366 THEN RAISE EXCEPTION 'تاریخ نمایش برنامه معتبر نیست'; END IF;
 SELECT jsonb_build_object(
 'today',t,'day',p_day,
 'shifts',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'code',s.code,'name',s.name,'versionId',v.id,'versionAt',v.created_at,'effectiveFrom',v.effective_from,
 'startTime',left(v.start_time::text,5),'endTime',left(v.end_time::text,5),'enabled',coalesce(v.enabled,false),'initialZone',v.cleaning_initial_zone,
 'operatorId',u.id,'operatorName',u.full_name,'startAt',o.start_at,'endAt',o.end_at,'runId',public.boostan_occurrence_run(s.id,p_day,o.start_at,o.end_at))
 ORDER BY v.start_time,s.name),'[]'::jsonb)
 FROM public.shifts s LEFT JOIN LATERAL (SELECT x.* FROM public.shift_schedule_versions x WHERE x.shift_id=s.id AND x.effective_from<=p_day ORDER BY effective_from DESC LIMIT 1) v ON true
 LEFT JOIN public.boostan_shift_occurrences(p_day) o ON o.shift_id=s.id
 LEFT JOIN public.users u ON u.id=public.boostan_operator_for_shift_date(s.id,p_day)),
 'scheduleHistory',(SELECT coalesce(jsonb_agg(jsonb_build_object('shiftId',v.shift_id,'shiftName',s.name,'effectiveFrom',v.effective_from,'startTime',left(v.start_time::text,5),'endTime',left(v.end_time::text,5),'enabled',v.enabled,'initialZone',v.cleaning_initial_zone) ORDER BY v.effective_from DESC,s.name),'[]'::jsonb)
 FROM public.shift_schedule_versions v JOIN public.shifts s ON s.id=v.shift_id),
 'plans',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'shiftId',p.shift_id,'shiftName',s.name,'kind',p.kind,'userId',p.user_id,'userName',u.full_name,'from',p.valid_from,'to',p.valid_to,'reason',p.reason,'createdAt',p.created_at,'cancelledAt',p.cancelled_at) ORDER BY p.valid_from DESC,p.created_at DESC),'[]'::jsonb)
 FROM public.shift_responsibility_plans p JOIN public.shifts s ON s.id=p.shift_id LEFT JOIN public.users u ON u.id=p.user_id),
 'legacy',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'shiftName',s.name,'userName',u.full_name,'from',p.valid_from,'to',p.valid_to,'active',p.is_active) ORDER BY p.valid_from DESC,p.created_at DESC),'[]'::jsonb)
 FROM public.operator_shifts p JOIN public.shifts s ON s.id=p.shift_id JOIN public.users u ON u.id=p.user_id),
 'workers',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',u.id,'name',u.full_name,'role',u.role) ORDER BY u.full_name),'[]'::jsonb) FROM public.users u WHERE u.is_active AND u.role IN ('OPERATOR','SENIOR_OPERATOR')),
 'openRuns',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'shiftName',s.name,'operatorName',u.full_name,'shiftDate',r.shift_date,'startedAt',r.started_at,'status',r.status,'defects',r.defects,'cleaningZone',r.cleaning_zone) ORDER BY r.started_at DESC),'[]'::jsonb)
 FROM public.shift_runs r JOIN public.shifts s ON s.id=r.shift_id JOIN public.users u ON u.id=r.operator_id WHERE r.status<>'FINALIZED')
 ) INTO result;
 RETURN result;
END $$;
CREATE FUNCTION public.boostan_my_work_plan(p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t date:=(now() AT TIME ZONE 'Asia/Tehran')::date; result jsonb;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['OPERATOR','SENIOR_OPERATOR']);
 SELECT jsonb_build_object(
 'assignments',(SELECT coalesce(jsonb_agg(jsonb_build_object('shiftId',o.shift_id,'shiftName',o.name,'shiftDate',o.shift_date,'startAt',o.start_at,'endAt',o.end_at,'cleaningZone',public.boostan_shift_cleaning_zone(o.initial_zone,p_actor,o.shift_date)) ORDER BY o.start_at),'[]'::jsonb)
 FROM generate_series(-1,7) g CROSS JOIN LATERAL public.boostan_shift_occurrences(t+g) o
 WHERE public.boostan_operator_for_shift_date(o.shift_id,o.shift_date)=p_actor AND o.end_at>clock_timestamp()),
 'openRuns',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'shiftName',s.name,'shiftDate',r.shift_date,'startedAt',r.started_at,'defects',r.defects,'status',r.status,'productName',p.name,'cleaningZone',CASE WHEN r.schedule_version_id IS NOT NULL THEN r.cleaning_zone ELSE coalesce(r.cleaning_zone,public.boostan_cleaning_zone(r.operator_id,r.shift_date)) END) ORDER BY (r.defects IS NULL) DESC,r.started_at DESC),'[]'::jsonb)
 FROM public.shift_runs r JOIN public.shifts s ON s.id=r.shift_id JOIN public.products p ON p.id=r.product_id WHERE r.operator_id=p_actor AND r.status<>'FINALIZED')
 ) INTO result;
 RETURN result;
END $$;

CREATE FUNCTION public.boostan_submit_employee_request(p_actor uuid,p_id uuid,p_type text,p_from date,p_to date,p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.employee_requests%ROWTYPE; v_note text:=btrim(coalesce(p_note,''));
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['OPERATOR','SENIOR_OPERATOR']);
 IF p_id IS NULL OR p_type IS NULL OR p_type NOT IN ('LEAVE','SHIFT_CHANGE','SHIFT_SWAP','SALARY_ADVANCE','MAINTENANCE','SUGGESTION','OTHER')
 OR length(v_note) NOT BETWEEN 1 AND 2000 OR (p_from IS NULL)<>(p_to IS NULL) OR (p_from IS NOT NULL AND p_to<p_from)
 OR (p_type IN ('LEAVE','SHIFT_CHANGE','SHIFT_SWAP') AND p_from IS NULL) THEN RAISE EXCEPTION 'نوع، تاریخ یا توضیحات درخواست معتبر نیست'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('boostan:employee-request:'||p_id::text,0));
 SELECT * INTO r FROM public.employee_requests WHERE id=p_id;
 IF FOUND THEN
  IF r.submitted_by<>p_actor OR r.request_type<>p_type OR r.from_date IS DISTINCT FROM p_from OR r.to_date IS DISTINCT FROM p_to OR r.note<>v_note THEN
   RAISE EXCEPTION 'شناسه درخواست معتبر نیست';
  END IF;
  RETURN jsonb_build_object('id',r.id,'status',r.status);
 END IF;
 INSERT INTO public.employee_requests(id,submitted_by,request_type,from_date,to_date,note) VALUES(p_id,p_actor,p_type,p_from,p_to,v_note);
 INSERT INTO public.manager_notifications(kind,sender_id,source_id,employee_request_id,note) VALUES('EMPLOYEE_REQUEST',p_actor,p_id,p_id,v_note);
 INSERT INTO public.activity_logs(user_id,action,entity_type,entity_id,details) VALUES(p_actor,'SUBMIT_EMPLOYEE_REQUEST','EMPLOYEE_REQUEST',p_id,jsonb_build_object('type',p_type,'from',p_from,'to',p_to));
 RETURN jsonb_build_object('id',p_id,'status','PENDING');
END $$;
CREATE FUNCTION public.boostan_my_employee_requests(p_actor uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['OPERATOR','SENIOR_OPERATOR']);
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'type',r.request_type,'from',r.from_date,'to',r.to_date,'note',r.note,'status',r.status,'createdAt',r.created_at,'decidedAt',r.decided_at,'decisionNote',r.decision_note) ORDER BY r.created_at DESC,r.id DESC),'[]'::jsonb)
 INTO result FROM (SELECT * FROM public.employee_requests WHERE submitted_by=p_actor ORDER BY created_at DESC,id DESC LIMIT 100) r;
 RETURN result;
END $$;
CREATE FUNCTION public.boostan_decide_employee_request(p_actor uuid,p_id uuid,p_decision text,p_note text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.employee_requests%ROWTYPE; v_note text:=btrim(coalesce(p_note,''));
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER']);
 IF p_decision IS NULL OR p_decision NOT IN ('APPROVED','REJECTED') OR length(v_note)>2000 THEN RAISE EXCEPTION 'تصمیم معتبر نیست'; END IF;
 SELECT * INTO r FROM public.employee_requests WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'درخواست پیدا نشد'; END IF;
 IF r.status<>'PENDING' THEN
  IF r.status<>p_decision THEN RAISE EXCEPTION 'درخواست قبلاً بررسی شده است'; END IF;
  RETURN jsonb_build_object('id',r.id,'status',r.status);
 END IF;
 IF r.submitted_by=p_actor THEN RAISE EXCEPTION 'تأیید یا رد درخواست خود مجاز نیست'; END IF;
 UPDATE public.employee_requests SET status=p_decision,decided_by=p_actor,decided_at=clock_timestamp(),decision_note=nullif(v_note,'') WHERE id=p_id;
 INSERT INTO public.activity_logs(user_id,action,entity_type,entity_id,details) VALUES(p_actor,'DECIDE_EMPLOYEE_REQUEST','EMPLOYEE_REQUEST',p_id,jsonb_build_object('status',p_decision,'note',v_note));
 RETURN jsonb_build_object('id',p_id,'status',p_decision);
END $$;

CREATE OR REPLACE FUNCTION public.boostan_manager_messages(p_actor uuid, p_pending boolean, p_before_at timestamp with time zone, p_before_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE v_rows jsonb;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER']);
 IF (p_before_at IS NULL)<>(p_before_id IS NULL) THEN RAISE EXCEPTION 'نشانگر صفحه معتبر نیست'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'id',m.id,'kind',m.kind,'senderName',u.full_name,'senderUsername',u.username,'sourceId',m.source_id,'note',m.note,'createdAt',m.created_at,
  'isRead',rd.notification_id IS NOT NULL,
  'employeeRequest',CASE WHEN e.id IS NOT NULL THEN jsonb_build_object('id',e.id,'type',e.request_type,'from',e.from_date,'to',e.to_date,'status',e.status,'decidedAt',e.decided_at,'decidedByName',eu.full_name,'decisionNote',e.decision_note) ELSE NULL END,
  'collection',CASE WHEN q.id IS NOT NULL THEN jsonb_build_object('id',q.id,'customerId',q.customer_id,'customerName',c.name,
   'amount',q.amount,'discountAmount',q.discount_amount,'paymentMethod',q.payment_method,'status',q.status,
   'currentBalance',b.balance,'decidedAt',q.decided_at,'decidedByName',d.full_name,'decisionNote',q.decision_note) ELSE NULL END)
  ORDER BY m.created_at DESC,m.id DESC),'[]'::jsonb) INTO v_rows
 FROM (SELECT n.* FROM public.manager_notifications n
       LEFT JOIN public.operator_collection_requests rq ON rq.id=n.collection_id
       LEFT JOIN public.employee_requests er ON er.id=n.employee_request_id
       WHERE (NOT coalesce(p_pending,false) OR rq.status='PENDING' OR er.status='PENDING')
       AND (p_before_at IS NULL OR (n.created_at,n.id)<(p_before_at,p_before_id))
       ORDER BY n.created_at DESC,n.id DESC LIMIT 50) m
 JOIN public.users u ON u.id=m.sender_id
 LEFT JOIN public.manager_notification_reads rd ON rd.notification_id=m.id AND rd.manager_id=p_actor
 LEFT JOIN public.operator_collection_requests q ON q.id=m.collection_id
 LEFT JOIN public.customers c ON c.id=q.customer_id
 LEFT JOIN public.v_customer_balances b ON b.customer_id=q.customer_id
 LEFT JOIN public.users d ON d.id=q.decided_by
 LEFT JOIN public.employee_requests e ON e.id=m.employee_request_id
 LEFT JOIN public.users eu ON eu.id=e.decided_by;
 RETURN v_rows;
END $$;

-- Only Edge service role can invoke public API entry points; helpers private.
DO $$ DECLARE f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure AS sig,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
 AND p.proname IN ('boostan_workforce_lock','boostan_shift_occurrences','boostan_planned_operator','boostan_occurrence_run','boostan_current_occurrence','boostan_start_occurrence','boostan_shift_cleaning_zone','boostan_validate_schedule','boostan_assert_future_occurrence','boostan_finish_run_core','boostan_save_shift_schedules','boostan_save_responsibility','boostan_cancel_responsibility','boostan_finish_selected_run','boostan_workforce_overview','boostan_my_work_plan','boostan_submit_employee_request','boostan_my_employee_requests','boostan_decide_employee_request')
 LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',f.sig);
  IF f.proname IN ('boostan_save_shift_schedules','boostan_save_responsibility','boostan_cancel_responsibility','boostan_finish_selected_run','boostan_workforce_overview','boostan_my_work_plan','boostan_submit_employee_request','boostan_my_employee_requests','boostan_decide_employee_request') THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f.sig);
  END IF;
 END LOOP;
END $$;
-- Old direct resolver/operations can be invoked by existing service-role paths.
-- They are not authorized for public browser clients; wrappers use the owner.
ALTER FUNCTION public.boostan_operator_for_shift_date(uuid,date) SECURITY DEFINER;
ALTER FUNCTION public.boostan_operator_for_time(timestamptz) SECURITY DEFINER;
ALTER FUNCTION public.boostan_shift_for_time(timestamptz) SECURITY DEFINER;
ALTER FUNCTION public.boostan_shift_for_start(uuid,timestamptz) SECURITY DEFINER;
ALTER FUNCTION public.boostan_start_shift(uuid,uuid,numeric,timestamptz,text) SECURITY DEFINER;
ALTER FUNCTION public.boostan_end_shift_with_cleaning(uuid,numeric,boolean,timestamptz,text) SECURITY DEFINER;
ALTER FUNCTION public.boostan_create_sale(jsonb,uuid) SECURITY DEFINER;
ALTER FUNCTION public.boostan_create_sale(jsonb,uuid) SET search_path=public,pg_temp;
-- Legacy functions remain callable only by the trusted Edge service role.
REVOKE ALL ON FUNCTION public.boostan_operator_for_shift_date(uuid,date),public.boostan_operator_for_time(timestamptz),public.boostan_shift_for_time(timestamptz),public.boostan_shift_for_start(uuid,timestamptz),public.boostan_start_shift(uuid,uuid,numeric,timestamptz,text),public.boostan_end_shift_with_cleaning(uuid,numeric,boolean,timestamptz,text),public.boostan_create_sale(jsonb,uuid) FROM PUBLIC,anon,authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
