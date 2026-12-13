-- Export these definitions from the current database. Do not run historical migrations on production.
SELECT pg_get_functiondef(to_regprocedure('public.boostan_manager_change_grinding(uuid,text,jsonb,uuid,text)')) AS exact_deployed_function;
-- Obtain full table definitions/constraints/ACL with pg_dump --schema-only, including grinding_change_audit.
