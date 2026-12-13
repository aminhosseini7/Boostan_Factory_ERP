-- Boostan ERP - fix boostan_return_sale references to non-existent sales.returned_amount
-- Also uses the valid sales status value PARTIALLY_RETURNED.
-- Safe schema-only patch: no existing business rows are modified by this migration.

begin;

create or replace function public.boostan_return_sale(p_payload jsonb,p_actor uuid)
returns jsonb
language plpgsql
as $$
declare
  v_sale sales%rowtype;
  v_return_id uuid;
  v_type text:=upper(coalesce(p_payload->>'returnType','RETURN'));
  v_refund numeric:=coalesce(nullif(p_payload->>'refundAmount','')::numeric,0);
  v_reduction numeric:=0;
  v_reason text:=nullif(trim(coalesce(p_payload->>'reason','')),'');
  v_total_returned numeric:=0;
  item jsonb;
  si sale_items%rowtype;
  v_prev_qty numeric;
  v_qty numeric;
  v_item_reduction numeric;
  v_factor numeric;
begin
  if v_type not in ('RETURN','CANCEL') then
    raise exception 'نوع عملیات مرجوعی معتبر نیست';
  end if;

  select * into v_sale
  from sales
  where id=(p_payload->>'saleId')::uuid
  for update;

  if not found then
    raise exception 'فروش پیدا نشد';
  end if;

  if v_sale.status='CANCELLED' then
    raise exception 'این فروش قبلاً ابطال شده است';
  end if;

  v_factor:=case when v_sale.subtotal>0 then v_sale.total_amount/v_sale.subtotal else 1 end;

  insert into sale_returns(
    sale_id,return_type,amount_reduction,refund_amount,reason,note,returned_at,created_by
  )
  values(
    v_sale.id,v_type,0,v_refund,v_reason,nullif(p_payload->>'note',''),now(),p_actor
  )
  returning id into v_return_id;

  if v_type='CANCEL' then
    for si in select * from sale_items where sale_id=v_sale.id loop
      select coalesce(sum(sri.quantity),0)
      into v_prev_qty
      from sale_return_items sri
      where sri.sale_item_id=si.id;

      v_qty:=si.quantity-v_prev_qty;

      if v_qty>0 then
        v_item_reduction:=round(v_qty*si.unit_price*v_factor,2);

        insert into sale_return_items(
          sale_return_id,sale_item_id,product_id,quantity,amount_reduction
        )
        values(
          v_return_id,si.id,si.product_id,v_qty,v_item_reduction
        );

        insert into inventory_transactions(
          product_id,transaction_type,quantity,reference_type,reference_id,operator_id,occurred_at,note
        )
        values(
          si.product_id,'SALE_RETURN',v_qty,'SALE_RETURN',v_return_id,p_actor,now(),
          coalesce(v_reason,'مرجوعی/ابطال فروش')
        );

        v_reduction:=v_reduction+v_item_reduction;
      end if;
    end loop;
  else
    if coalesce(jsonb_typeof(p_payload->'items'),'')<>'array'
       or jsonb_array_length(p_payload->'items')<1 then
      raise exception 'حداقل یک قلم مرجوعی لازم است';
    end if;

    for item in select value from jsonb_array_elements(p_payload->'items') loop
      select * into si
      from sale_items
      where id=(item->>'saleItemId')::uuid
        and sale_id=v_sale.id;

      if not found then
        raise exception 'قلم فروش پیدا نشد';
      end if;

      v_qty:=(item->>'quantity')::numeric;

      select coalesce(sum(sri.quantity),0)
      into v_prev_qty
      from sale_return_items sri
      where sri.sale_item_id=si.id;

      if v_qty<=0 or v_prev_qty+v_qty>si.quantity then
        raise exception 'تعداد مرجوعی از تعداد قابل مرجوع بیشتر است';
      end if;

      v_item_reduction:=round(v_qty*si.unit_price*v_factor,2);

      insert into sale_return_items(
        sale_return_id,sale_item_id,product_id,quantity,amount_reduction
      )
      values(
        v_return_id,si.id,si.product_id,v_qty,v_item_reduction
      );

      insert into inventory_transactions(
        product_id,transaction_type,quantity,reference_type,reference_id,operator_id,occurred_at,note
      )
      values(
        si.product_id,'SALE_RETURN',v_qty,'SALE_RETURN',v_return_id,p_actor,now(),
        coalesce(v_reason,'مرجوعی فروش')
      );

      v_reduction:=v_reduction+v_item_reduction;
    end loop;
  end if;

  if v_refund<0 or v_refund>v_reduction then
    raise exception 'مبلغ بازپرداخت نمی‌تواند بیشتر از ارزش کالای مرجوعی باشد';
  end if;

  update sale_returns
  set amount_reduction=v_reduction
  where id=v_return_id;

  -- returned_amount is derived from sale_returns in v_sales_summary;
  -- it is NOT a physical column on sales.
  select coalesce(sum(sr.amount_reduction),0)
  into v_total_returned
  from sale_returns sr
  where sr.sale_id=v_sale.id;

  update sales
  set status=case
    when v_type='CANCEL' then 'CANCELLED'
    when v_total_returned>=v_sale.total_amount-0.01 then 'RETURNED'
    else 'PARTIALLY_RETURNED'
  end
  where id=v_sale.id;

  perform boostan_log(
    p_actor,
    'RETURN_SALE',
    'SALE_RETURN',
    v_return_id,
    jsonb_build_object(
      'saleId',v_sale.id,
      'type',v_type,
      'amountReduction',v_reduction,
      'refund',v_refund
    )
  );

  return jsonb_build_object(
    'id',v_return_id,
    'saleId',v_sale.id,
    'returnType',v_type,
    'amountReduction',v_reduction,
    'refundAmount',v_refund
  );
end;
$$;

grant execute on function public.boostan_return_sale(jsonb,uuid) to service_role;

commit;
