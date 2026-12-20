-- Allow SENIOR_OPERATOR to sell at any time, preserving all accounting, stock,
-- duplicate guards and manager/ordinary operator behavior in the actual function.
BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL search_path=public,pg_temp;

DO $migration$
DECLARE
  definition text;
  old_block constant text := $old$
  v_operator := boostan_operator_for_time(v_sold_at);
  if v_actor_role<>'MANAGER' then
    if v_operator is null or v_operator<>p_actor then raise exception 'زمان ثبت فروش خارج از شیفت شماست'; end if;
  end if;
  -- If manager sells when no shift operator can be resolved, manager is recorded as seller.
  if v_operator is null then v_operator:=p_actor; end if;
$old$;
  new_block constant text := $new$
  -- Senior operators may sell during any shift or outside all shifts.
  -- Always credit their own sales and inventory movements to the actual seller.
  if v_actor_role='SENIOR_OPERATOR' then
    v_operator:=p_actor;
  else
    v_operator := boostan_operator_for_time(v_sold_at);
    if v_actor_role<>'MANAGER' then
      if v_operator is null or v_operator<>p_actor then raise exception 'زمان ثبت فروش خارج از شیفت شماست'; end if;
    end if;
    -- Preserve manager attribution and ordinary operator restrictions.
    if v_operator is null then v_operator:=p_actor; end if;
  end if;
$new$;
BEGIN
  definition := pg_get_functiondef('public.boostan_create_sale(jsonb,uuid)'::regprocedure);
  IF strpos(definition,'perform public.boostan_workforce_lock();')=0 THEN
    RAISE EXCEPTION 'Prerequisite workforce migration not found; stop deployment';
  END IF;
  IF strpos(definition,new_block)>0 THEN
    RAISE NOTICE 'Senior operator sales policy already applied';
    RETURN;
  END IF;
  IF strpos(definition,old_block)=0 OR (length(definition)-length(replace(definition,old_block,'')))<>length(old_block) THEN
    RAISE EXCEPTION 'Unexpected sale function definition; stop deployment';
  END IF;
  EXECUTE replace(definition,old_block,new_block);
  IF strpos(pg_get_functiondef('public.boostan_create_sale(jsonb,uuid)'::regprocedure),new_block)=0 THEN
    RAISE EXCEPTION 'Sale policy verification failed';
  END IF;
END $migration$;

NOTIFY pgrst,'reload schema';
COMMIT;
