-- Apply ONLY after reviewing 01_PREVIEW_READ_ONLY.sql and confirming dated plans.
BEGIN;
SET LOCAL lock_timeout='10s';
SELECT public.boostan_workforce_lock();
LOCK TABLE public.sales IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE public.sale_shift_recovery_audit (
 sale_id uuid PRIMARY KEY,
 sold_at timestamptz NOT NULL,
 old_operator_id uuid,
 old_status text NOT NULL,
 recovered_operator_id uuid NOT NULL,
 evidence text NOT NULL,
 recovered_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.sale_shift_recovery_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sale_shift_recovery_audit FROM PUBLIC,anon,authenticated,service_role;
INSERT INTO public.sale_shift_recovery_audit(sale_id,sold_at,old_operator_id,old_status,recovered_operator_id,evidence)
SELECT p.sale_id,p.sold_at,p.old_operator_id,p.old_status,p.candidate_operator_id,p.evidence
FROM public.v_sale_shift_recovery_preview p
WHERE p.old_status IN ('UNVERIFIED','NO_OPERATOR') AND p.candidate_status='RESOLVED' AND p.candidate_operator_id IS NOT NULL;
UPDATE public.sales s SET shift_operator_id=a.recovered_operator_id,shift_operator_status='RESOLVED'
FROM public.sale_shift_recovery_audit a
WHERE s.id=a.sale_id AND s.sold_at=a.sold_at AND s.shift_operator_status=a.old_status
AND s.shift_operator_id IS NOT DISTINCT FROM a.old_operator_id;
-- No change to entered_by, operator_id, payment, finance, inventory, or sale time.
SELECT evidence,count(*) AS recovered FROM public.sale_shift_recovery_audit GROUP BY evidence ORDER BY evidence;
COMMIT;
