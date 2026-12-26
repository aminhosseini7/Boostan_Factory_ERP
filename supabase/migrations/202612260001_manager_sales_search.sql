-- Manager-facing shift responsibility is separate from the existing bookkeeping/
-- access-control operator_id and from the immutable data-entry actor entered_by.
BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL search_path=public,pg_temp;
SELECT public.boostan_workforce_lock();

ALTER TABLE public.sales
 ADD COLUMN shift_operator_id uuid REFERENCES public.users(id),
 ADD COLUMN shift_operator_status text NOT NULL DEFAULT 'UNVERIFIED',
 ADD CONSTRAINT sales_shift_operator_check CHECK (
   (shift_operator_status='RESOLVED' AND shift_operator_id IS NOT NULL)
   OR (shift_operator_status IN ('NO_OPERATOR','UNVERIFIED') AND shift_operator_id IS NULL)
 );
CREATE INDEX IF NOT EXISTS idx_sales_manager_date ON public.sales(sold_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_sales_manager_creator_date ON public.sales(entered_by,sold_at DESC,id DESC);

-- Snapshot at the sale, using the same dated occurrence and frozen shift-run
-- responsibility as production. A senior without an ordinary shift does not
-- block sales; overlapping legacy windows are explicitly unverified.
CREATE FUNCTION public.boostan_snapshot_sale_shift_operator() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE day_key date:=(NEW.sold_at AT TIME ZONE 'Asia/Tehran')::date; matches integer; worker uuid;
BEGIN
 PERFORM public.boostan_workforce_lock();
 SELECT count(*) INTO matches FROM (
   SELECT * FROM public.boostan_shift_occurrences(day_key-1)
   UNION ALL SELECT * FROM public.boostan_shift_occurrences(day_key)
 ) o WHERE NEW.sold_at>=o.start_at AND NEW.sold_at<o.end_at;
 NEW.shift_operator_id:=NULL;
 IF matches>1 THEN
   NEW.shift_operator_status:='UNVERIFIED';
 ELSIF matches=0 THEN
   NEW.shift_operator_status:='NO_OPERATOR';
 ELSE
   worker:=public.boostan_operator_for_time(NEW.sold_at);
   IF worker IS NOT NULL AND EXISTS(SELECT 1 FROM public.users u WHERE u.id=worker AND u.role='OPERATOR') THEN
     NEW.shift_operator_id:=worker;
     NEW.shift_operator_status:='RESOLVED';
   ELSE
     NEW.shift_operator_status:='NO_OPERATOR';
   END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.boostan_snapshot_sale_shift_operator() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER trg_boostan_snapshot_sale_shift_operator BEFORE INSERT ON public.sales
FOR EACH ROW EXECUTE FUNCTION public.boostan_snapshot_sale_shift_operator();

-- Historical recovery only with actual shift-run evidence. Prefer frozen
-- schedule boundaries; for a legacy run require a dated occurrence and actual
-- run start inside that occurrence (up to the existing 30-minute early start).
-- Do not infer historical responsibility from today's plan alone or choose
-- among competing runs. Current role is a conservative eligibility check.
CREATE FUNCTION public.boostan_historical_sale_shift_candidates()
RETURNS TABLE(sale_id uuid,worker_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 WITH legacy_windows AS (
   SELECT DISTINCT r.id,r.operator_id,o.start_at,o.end_at
   FROM public.shift_runs r
   CROSS JOIN LATERAL (
     SELECT * FROM public.boostan_shift_occurrences((r.started_at AT TIME ZONE 'Asia/Tehran')::date-1)
     UNION ALL SELECT * FROM public.boostan_shift_occurrences((r.started_at AT TIME ZONE 'Asia/Tehran')::date)
     UNION ALL SELECT * FROM public.boostan_shift_occurrences((r.started_at AT TIME ZONE 'Asia/Tehran')::date+1)
   ) o
   WHERE r.schedule_version_id IS NULL AND o.shift_id=r.shift_id
     AND r.started_at>=o.start_at-interval '30 minutes' AND r.started_at<o.end_at
 ), windows AS (
   SELECT r.id,r.operator_id,r.scheduled_start_at AS start_at,r.scheduled_end_at AS end_at
   FROM public.shift_runs r WHERE r.schedule_version_id IS NOT NULL
   UNION ALL SELECT * FROM legacy_windows
 ), matches AS (
   SELECT s.id AS sale_id,w.operator_id,count(*) OVER(PARTITION BY s.id) AS n
   FROM public.sales s JOIN windows w ON s.sold_at>=w.start_at AND s.sold_at<w.end_at
   WHERE s.shift_operator_status='UNVERIFIED'
 )
 SELECT m.sale_id,m.operator_id FROM matches m JOIN public.users u ON u.id=m.operator_id
 WHERE m.n=1 AND u.role='OPERATOR';
$$;
REVOKE ALL ON FUNCTION public.boostan_historical_sale_shift_candidates() FROM PUBLIC,anon,authenticated,service_role;
-- Only add the new attribution fields; original sale, actor, inventory and
-- payment/financial postings are not rewritten or re-created.
UPDATE public.sales s SET shift_operator_id=c.worker_id,shift_operator_status='RESOLVED'
FROM public.boostan_historical_sale_shift_candidates() c WHERE s.id=c.sale_id;

CREATE VIEW public.v_manager_sales_search AS
 SELECT v.*,c.phone AS customer_phone,s.shift_operator_id,u.full_name AS shift_operator_name,s.shift_operator_status
 FROM public.v_sales_summary v JOIN public.sales s ON s.id=v.id
 LEFT JOIN public.customers c ON c.id=s.customer_id
 LEFT JOIN public.users u ON u.id=s.shift_operator_id;
REVOKE ALL ON public.v_manager_sales_search FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.v_manager_sales_search TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
