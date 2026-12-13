-- RC2: metadata/access changes and new routines. No old document updates.
BEGIN;
SET LOCAL lock_timeout='10s';
ALTER TABLE public.factory_cost_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_material_mix ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.standard_cost_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.factory_cost_rates,public.product_material_mix,public.standard_cost_settings FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.factory_cost_rates,public.product_material_mix,public.standard_cost_settings TO service_role;
-- These application views may execute with owner permissions. Restrict direct access.
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relkind IN ('v','m') AND left(c.relname,2)='v_' LOOP
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated',r.relname);
  EXECUTE format('GRANT SELECT ON public.%I TO service_role',r.relname);
 END LOOP;
END $$;
-- Report amounts by actual event day. Product filter uses proportional invoice discount and return lines.
CREATE OR REPLACE FUNCTION public.boostan_sales_period_report(p_from timestamptz,p_to timestamptz,p_product uuid,p_monthly boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
 WITH movements AS (
 SELECT s.sold_at AS at, s.total_amount AS amount FROM public.sales s WHERE p_product IS NULL AND s.sold_at>=p_from AND s.sold_at<p_to
 UNION ALL
 SELECT s.sold_at,CASE WHEN s.subtotal>0 THEN si.line_total*s.total_amount/s.subtotal ELSE 0 END FROM public.sales s JOIN public.sale_items si ON si.sale_id=s.id WHERE p_product IS NOT NULL AND si.product_id=p_product AND s.sold_at>=p_from AND s.sold_at<p_to
 UNION ALL
 SELECT sr.returned_at,-sr.amount_reduction FROM public.sale_returns sr WHERE p_product IS NULL AND sr.returned_at>=p_from AND sr.returned_at<p_to
 UNION ALL
 SELECT sr.returned_at,-sri.amount_reduction FROM public.sale_returns sr JOIN public.sale_return_items sri ON sri.sale_return_id=sr.id WHERE p_product IS NOT NULL AND sri.product_id=p_product AND sr.returned_at>=p_from AND sr.returned_at<p_to
 ), grouped AS (SELECT to_char(at AT TIME ZONE 'Asia/Tehran',CASE WHEN p_monthly THEN 'YYYY-MM' ELSE 'YYYY-MM-DD' END) AS period_key,round(sum(amount),2) AS total FROM movements GROUP BY 1)
 SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY g.period_key DESC),'[]'::jsonb) FROM grouped g;
$$;
-- Rate limit by normalized login name: reserve before bcrypt, including concurrent attempts.
-- The edge passes no password into this table. 10 attempts/15min, no sliding lockout.
CREATE TABLE IF NOT EXISTS public.erp_login_windows (
 username_key text PRIMARY KEY, window_start timestamptz NOT NULL, attempts integer NOT NULL CHECK(attempts>0)
);
ALTER TABLE public.erp_login_windows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.erp_login_windows FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION public.boostan_reserve_login(p_username text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_key text:=md5(lower(btrim(p_username))); v_attempts integer;
BEGIN
 IF p_username IS NULL OR length(p_username) NOT BETWEEN 1 AND 100 THEN RETURN false; END IF;
 -- Unknown usernames share a single bucket; prevents unbounded table growth.
 IF NOT EXISTS(SELECT 1 FROM public.users WHERE lower(username)=lower(btrim(p_username))) THEN v_key:='unknown-user'; END IF;
 INSERT INTO public.erp_login_windows AS w(username_key,window_start,attempts) VALUES(v_key,clock_timestamp(),1)
 ON CONFLICT(username_key) DO UPDATE SET
 attempts=CASE WHEN w.window_start<=clock_timestamp()-interval '15 minutes' THEN 1 ELSE least(w.attempts+1,11) END,
 window_start=CASE WHEN w.window_start<=clock_timestamp()-interval '15 minutes' THEN clock_timestamp() ELSE w.window_start END
 RETURNING attempts INTO v_attempts;
 RETURN v_attempts<=10;
END $$;
-- SQL calls are exclusively through the authenticated Edge Function's service role.
-- Include old functions accepting caller-supplied actor UUIDs.
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND p.prokind='f' AND left(p.proname,8)='boostan_' LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated',r.sig);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',r.sig);
 END LOOP;
END $$;
COMMIT;
