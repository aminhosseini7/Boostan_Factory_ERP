-- Run only after the new migration; no changes to business records.
BEGIN READ ONLY;
SELECT shift_operator_status, count(*) AS invoices FROM public.sales GROUP BY shift_operator_status ORDER BY shift_operator_status;
SELECT id,sold_at,entered_by_name,operator_name AS original_accounting_operator,shift_operator_name,shift_operator_status
FROM public.v_manager_sales_search WHERE shift_operator_status='UNVERIFIED' ORDER BY sold_at DESC,id DESC;
SELECT has_table_privilege('anon','public.v_manager_sales_search','SELECT') AS anon_can_read,
       has_table_privilege('authenticated','public.v_manager_sales_search','SELECT') AS authenticated_can_read,
       has_table_privilege('service_role','public.v_manager_sales_search','SELECT') AS service_can_read;
ROLLBACK;
