-- Follow-up to 202612260001_manager_sales_search.sql.
-- Does not change existing sale rows. No role-based attribution.
BEGIN;
SET LOCAL lock_timeout='10s';
SELECT public.boostan_workforce_lock();

-- Dedicated sale resolver: never uses the recorder or current user role.
-- Actual recorded run wins; date-effective plans are fallback only.
CREATE FUNCTION public.boostan_sale_shift_responsibility(p_at timestamptz)
RETURNS TABLE(worker_id uuid, attribution_status text, evidence text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
 d date := (p_at AT TIME ZONE 'Asia/Tehran')::date;
 n integer; w uuid; o record; p record;
BEGIN
 IF p_at IS NULL THEN RETURN QUERY SELECT NULL::uuid,'UNVERIFIED'::text,'MISSING_TIME'::text; RETURN; END IF;
 -- Frozen snapshots are stronger than a later schedule.
 SELECT count(*), (array_agg(r.operator_id))[1] INTO n,w
 FROM public.shift_runs r
 WHERE r.schedule_version_id IS NOT NULL AND p_at>=r.scheduled_start_at AND p_at<r.scheduled_end_at;
 IF n>1 THEN RETURN QUERY SELECT NULL::uuid,'UNVERIFIED'::text,'OVERLAPPING_RUNS'::text; RETURN; END IF;
 IF n=1 THEN RETURN QUERY SELECT w,'RESOLVED'::text,'SNAPSHOT_RUN'::text; RETURN; END IF;

 SELECT count(*) INTO n FROM (
   SELECT * FROM public.boostan_shift_occurrences(d-1)
   UNION ALL SELECT * FROM public.boostan_shift_occurrences(d)
 ) x WHERE p_at>=x.start_at AND p_at<x.end_at;
 IF n>1 THEN RETURN QUERY SELECT NULL::uuid,'UNVERIFIED'::text,'OVERLAPPING_SHIFTS'::text; RETURN; END IF;
 IF n=0 THEN RETURN QUERY SELECT NULL::uuid,'NO_OPERATOR'::text,'NO_SCHEDULED_SHIFT'::text; RETURN; END IF;
 SELECT * INTO o FROM (
   SELECT * FROM public.boostan_shift_occurrences(d-1)
   UNION ALL SELECT * FROM public.boostan_shift_occurrences(d)
 ) x WHERE p_at>=x.start_at AND p_at<x.end_at;

 -- Legacy run: match actual start with the unique scheduled window.
 SELECT count(*),(array_agg(r.operator_id))[1] INTO n,w FROM public.shift_runs r
 WHERE r.shift_id=o.shift_id AND r.schedule_version_id IS NULL
 AND r.started_at>=o.start_at-interval '30 minutes' AND r.started_at<o.end_at;
 IF n>1 THEN RETURN QUERY SELECT NULL::uuid,'UNVERIFIED'::text,'OVERLAPPING_LEGACY_RUNS'::text; RETURN; END IF;
 IF n=1 THEN RETURN QUERY SELECT w,'RESOLVED'::text,'LEGACY_RUN'::text; RETURN; END IF;
 -- A versioned run not matching its frozen bounds must not be replaced by a guess.
 IF EXISTS(SELECT 1 FROM public.shift_runs r WHERE r.shift_id=o.shift_id AND r.shift_date=o.shift_date AND r.schedule_version_id IS NOT NULL) THEN
   RETURN QUERY SELECT NULL::uuid,'UNVERIFIED'::text,'SNAPSHOT_CONFLICT'::text; RETURN;
 END IF;

 -- Dated responsibility records: temporary first, then latest permanent.
 -- Do not apply a plan created after the sale or resurrect cancelled plans.
 -- Refuse competing temporary plans and same-date permanent assignments.
 SELECT count(*),(array_agg(x.user_id))[1] INTO n,w
 FROM public.shift_responsibility_plans x
 WHERE x.shift_id=o.shift_id AND x.kind='TEMPORARY' AND x.valid_from<=o.shift_date AND x.valid_to>=o.shift_date
 AND x.created_at<=p_at AND (x.cancelled_at IS NULL OR x.cancelled_at>p_at);
 IF n>1 THEN RETURN QUERY SELECT NULL::uuid,'UNVERIFIED'::text,'AMBIGUOUS_TEMPORARY'::text; RETURN; END IF;
 IF n=1 THEN RETURN QUERY SELECT w,CASE WHEN w IS NULL THEN 'NO_OPERATOR' ELSE 'RESOLVED' END,'DATED_TEMPORARY'::text; RETURN; END IF;
 SELECT count(*),(array_agg(x.user_id))[1] INTO n,w
 FROM public.shift_responsibility_plans x
 WHERE x.shift_id=o.shift_id AND x.kind='PERMANENT' AND x.created_at<=p_at AND (x.cancelled_at IS NULL OR x.cancelled_at>p_at)
 AND x.valid_from=(SELECT max(y.valid_from) FROM public.shift_responsibility_plans y WHERE y.shift_id=o.shift_id AND y.kind='PERMANENT' AND y.valid_from<=o.shift_date AND y.created_at<=p_at AND (y.cancelled_at IS NULL OR y.cancelled_at>p_at));
 IF n>1 THEN RETURN QUERY SELECT NULL::uuid,'UNVERIFIED'::text,'AMBIGUOUS_PERMANENT'::text; RETURN; END IF;
 IF n=1 THEN RETURN QUERY SELECT w,CASE WHEN w IS NULL THEN 'NO_OPERATOR' ELSE 'RESOLVED' END,'DATED_PERMANENT'::text; RETURN; END IF;
 IF EXISTS(SELECT 1 FROM public.shift_responsibility_plans x WHERE x.shift_id=o.shift_id AND x.valid_from<=o.shift_date AND (x.kind='PERMANENT' OR x.valid_to>=o.shift_date) AND x.created_at>p_at AND (x.cancelled_at IS NULL OR x.cancelled_at>p_at)) THEN
   RETURN QUERY SELECT NULL::uuid,'UNVERIFIED'::text,'PLAN_CREATED_LATER'::text; RETURN;
 END IF;

 -- Legacy assignment: valid date range and documented before sale. An inactive
 -- open-ended assignment has no reliable historical termination date.
 SELECT count(DISTINCT x.user_id),(array_agg(x.user_id))[1] INTO n,w
 FROM public.operator_shifts x WHERE x.shift_id=o.shift_id
 AND x.created_at<=p_at AND x.valid_from<=o.shift_date AND (x.valid_to IS NULL OR x.valid_to>=o.shift_date)
 AND x.valid_from=(SELECT max(y.valid_from) FROM public.operator_shifts y WHERE y.shift_id=o.shift_id AND y.created_at<=p_at AND y.valid_from<=o.shift_date AND (y.valid_to IS NULL OR y.valid_to>=o.shift_date));
 IF n>1 THEN RETURN QUERY SELECT NULL::uuid,'UNVERIFIED'::text,'AMBIGUOUS_LEGACY_ASSIGNMENT'::text; RETURN; END IF;
 IF n=1 AND EXISTS(SELECT 1 FROM public.operator_shifts x WHERE x.shift_id=o.shift_id AND x.user_id=w AND x.created_at<=p_at AND x.valid_from<=o.shift_date AND (x.valid_to IS NULL OR x.valid_to>=o.shift_date) AND (x.is_active OR x.valid_to IS NOT NULL)) THEN
   RETURN QUERY SELECT w,'RESOLVED'::text,'DATED_LEGACY_ASSIGNMENT'::text; RETURN;
 END IF;
 RETURN QUERY SELECT NULL::uuid,'UNVERIFIED'::text,'NO_RELIABLE_ASSIGNMENT'::text;
END $$;
REVOKE ALL ON FUNCTION public.boostan_sale_shift_responsibility(timestamptz) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.boostan_snapshot_sale_shift_operator() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r record;
BEGIN
 IF TG_OP='UPDATE' THEN
   IF NEW.sold_at IS NOT DISTINCT FROM OLD.sold_at THEN RETURN NEW; END IF;
 END IF;
 PERFORM public.boostan_workforce_lock();
 SELECT * INTO STRICT r FROM public.boostan_sale_shift_responsibility(NEW.sold_at);
 NEW.shift_operator_id:=r.worker_id;
 NEW.shift_operator_status:=r.attribution_status;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.boostan_snapshot_sale_shift_operator() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER trg_boostan_snapshot_sale_shift_operator ON public.sales;
CREATE TRIGGER trg_boostan_snapshot_sale_shift_operator BEFORE INSERT OR UPDATE OF sold_at ON public.sales
FOR EACH ROW EXECUTE FUNCTION public.boostan_snapshot_sale_shift_operator();

-- Keep the previously shipped historical helper aligned with the same resolver.
CREATE OR REPLACE FUNCTION public.boostan_historical_sale_shift_candidates()
RETURNS TABLE(sale_id uuid,worker_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT s.id,r.worker_id FROM public.sales s
 CROSS JOIN LATERAL public.boostan_sale_shift_responsibility(s.sold_at) r
 WHERE s.shift_operator_status IN ('UNVERIFIED','NO_OPERATOR') AND r.attribution_status='RESOLVED';
$$;
REVOKE ALL ON FUNCTION public.boostan_historical_sale_shift_candidates() FROM PUBLIC,anon,authenticated,service_role;

-- Restricted audit preview; use SQL editor as database owner. Not an API endpoint.
CREATE VIEW public.v_sale_shift_recovery_preview AS
 SELECT s.id AS sale_id,s.sold_at,s.entered_by,s.shift_operator_id AS old_operator_id,s.shift_operator_status AS old_status,
 r.worker_id AS candidate_operator_id,r.attribution_status AS candidate_status,r.evidence
 FROM public.sales s CROSS JOIN LATERAL public.boostan_sale_shift_responsibility(s.sold_at) r;
REVOKE ALL ON public.v_sale_shift_recovery_preview FROM PUBLIC,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
