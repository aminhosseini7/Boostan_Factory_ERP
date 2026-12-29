-- Additive, transactional upgrade. Does not change sales, collections, shifts or financial postings.
BEGIN;
SET LOCAL lock_timeout='10s';

-- Old read_at records mean "page was loaded", not explicit acknowledgement.
-- Preserve them, but do not treat them as completed informational messages.
ALTER TABLE public.manager_notification_reads
 ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz;

CREATE OR REPLACE FUNCTION public.boostan_message_count(p_actor uuid)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_count bigint;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER']);
 SELECT count(*) INTO v_count
 FROM public.manager_notifications m
 LEFT JOIN public.operator_collection_requests q ON q.id=m.collection_id
 LEFT JOIN public.employee_requests e ON e.id=m.employee_request_id
 LEFT JOIN public.manager_notification_reads rd ON rd.notification_id=m.id AND rd.manager_id=p_actor
 WHERE CASE WHEN q.id IS NOT NULL THEN q.status='PENDING'
            WHEN e.id IS NOT NULL THEN e.status='PENDING'
            ELSE rd.acknowledged_at IS NULL END;
 RETURN v_count;
END $$;

-- Legacy clients automatically POST a page of IDs. Make this route read-only;
-- a stale browser cannot accidentally acknowledge any messages.
CREATE OR REPLACE FUNCTION public.boostan_read_messages(p_actor uuid,p_ids uuid[])
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 RETURN public.boostan_message_count(p_actor);
END $$;

CREATE OR REPLACE FUNCTION public.boostan_acknowledge_message(p_actor uuid,p_id uuid)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER']);
 IF NOT EXISTS (SELECT 1 FROM public.manager_notifications m
                WHERE m.id=p_id AND m.kind IN ('SALE','SHIFT_START','SHIFT_END')
                  AND m.collection_id IS NULL AND m.employee_request_id IS NULL) THEN
  RAISE EXCEPTION 'فقط پیام توضیحی موجود را می‌توان خوانده‌شده ثبت کرد';
 END IF;
 INSERT INTO public.manager_notification_reads AS r(manager_id,notification_id,acknowledged_at)
 VALUES(p_actor,p_id,clock_timestamp())
 ON CONFLICT(manager_id,notification_id) DO UPDATE
 SET acknowledged_at=coalesce(r.acknowledged_at,EXCLUDED.acknowledged_at);
 RETURN public.boostan_message_count(p_actor);
END $$;

CREATE OR REPLACE FUNCTION public.boostan_manager_messages(p_actor uuid,p_pending boolean,p_before_at timestamptz,p_before_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_rows jsonb;
BEGIN
 PERFORM public.boostan_require_role(p_actor,ARRAY['MANAGER']);
 IF (p_before_at IS NULL)<>(p_before_id IS NULL) THEN RAISE EXCEPTION 'نشانگر صفحه معتبر نیست'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'id',m.id,'kind',m.kind,'senderName',u.full_name,'senderUsername',u.username,'sourceId',m.source_id,'note',m.note,'createdAt',m.created_at,
  'isRead',m.is_done,'acknowledgedAt',m.acknowledged_at,
  'employeeRequest',CASE WHEN e.id IS NOT NULL THEN jsonb_build_object('id',e.id,'type',e.request_type,'from',e.from_date,'to',e.to_date,'status',e.status,'decidedAt',e.decided_at,'decidedByName',eu.full_name,'decisionNote',e.decision_note) ELSE NULL END,
  'collection',CASE WHEN q.id IS NOT NULL THEN jsonb_build_object('id',q.id,'customerId',q.customer_id,'customerName',c.name,
   'amount',q.amount,'discountAmount',q.discount_amount,'paymentMethod',q.payment_method,'status',q.status,
   'currentBalance',b.balance,'decidedAt',q.decided_at,'decidedByName',d.full_name,'decisionNote',q.decision_note) ELSE NULL END,
  'sale',CASE WHEN s.id IS NOT NULL THEN jsonb_build_object(
   'id',s.id,'customerName',s.customer_name,'soldAt',s.sold_at,'enteredByName',s.entered_by_name,
   'subtotal',s.subtotal,'discountAmount',s.discount_amount,'totalAmount',s.total_amount,
   'paymentType',s.payment_type,'paymentAmount',s.payment_amount,
   'status',s.status,'returnedAmount',s.returned_amount,'netTotal',s.net_total,'items',si.items) ELSE NULL END,
  'shift',CASE WHEN sr.id IS NOT NULL THEN jsonb_build_object(
   'id',sr.id,'shiftName',sh.name,'shiftDate',sr.shift_date,'startedAt',sr.started_at,
   'defectRecordedAt',sr.defect_recorded_at,'operatorName',su.full_name,'productName',sp.name,
   'startCounter',sr.start_counter,'endCounter',sr.end_counter,'defects',sr.defects,
   'goodQuantity',sr.good_quantity,'status',sr.status) ELSE NULL END)
 ORDER BY m.created_at DESC,m.id DESC),'[]'::jsonb) INTO v_rows
 FROM (
   SELECT n.*,rd.acknowledged_at,
     CASE WHEN rq.id IS NOT NULL THEN rq.status<>'PENDING'
          WHEN er.id IS NOT NULL THEN er.status<>'PENDING'
          ELSE rd.acknowledged_at IS NOT NULL END AS is_done
   FROM public.manager_notifications n
   LEFT JOIN public.operator_collection_requests rq ON rq.id=n.collection_id
   LEFT JOIN public.employee_requests er ON er.id=n.employee_request_id
   LEFT JOIN public.manager_notification_reads rd ON rd.notification_id=n.id AND rd.manager_id=p_actor
   WHERE (NOT coalesce(p_pending,false) OR
     CASE WHEN rq.id IS NOT NULL THEN rq.status='PENDING'
          WHEN er.id IS NOT NULL THEN er.status='PENDING'
          ELSE rd.acknowledged_at IS NULL END)
   AND (p_before_at IS NULL OR (n.created_at,n.id)<(p_before_at,p_before_id))
   ORDER BY n.created_at DESC,n.id DESC LIMIT 50
 ) m
 JOIN public.users u ON u.id=m.sender_id
 LEFT JOIN public.operator_collection_requests q ON q.id=m.collection_id
 LEFT JOIN public.customers c ON c.id=q.customer_id
 LEFT JOIN public.v_customer_balances b ON b.customer_id=q.customer_id
 LEFT JOIN public.users d ON d.id=q.decided_by
 LEFT JOIN public.employee_requests e ON e.id=m.employee_request_id
 LEFT JOIN public.users eu ON eu.id=e.decided_by
 LEFT JOIN public.v_sales_summary s ON m.kind='SALE' AND s.id=m.source_id
 LEFT JOIN LATERAL (
   SELECT coalesce(jsonb_agg(jsonb_build_object('id',i.id,'productName',p.name,'quantity',i.quantity,
     'unitPrice',i.unit_price,'lineTotal',i.line_total) ORDER BY i.id),'[]'::jsonb) AS items
   FROM public.sale_items i JOIN public.products p ON p.id=i.product_id WHERE i.sale_id=s.id
 ) si ON true
 LEFT JOIN public.shift_runs sr ON m.kind IN ('SHIFT_START','SHIFT_END') AND sr.id=m.source_id
 LEFT JOIN public.shifts sh ON sh.id=sr.shift_id
 LEFT JOIN public.users su ON su.id=sr.operator_id
 LEFT JOIN public.products sp ON sp.id=sr.product_id;
 RETURN v_rows;
END $$;

REVOKE ALL ON FUNCTION public.boostan_acknowledge_message(uuid,uuid),
 public.boostan_message_count(uuid),public.boostan_read_messages(uuid,uuid[]),
 public.boostan_manager_messages(uuid,boolean,timestamptz,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.boostan_acknowledge_message(uuid,uuid),
 public.boostan_message_count(uuid),public.boostan_read_messages(uuid,uuid[]),
 public.boostan_manager_messages(uuid,boolean,timestamptz,uuid) TO service_role;
COMMIT;
