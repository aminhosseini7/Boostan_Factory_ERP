-- Boostan ERP - fix sale return/cancel reason NOT NULL mismatch
-- Safe additive patch: preserves sale_returns.reason NOT NULL and fills it before constraint checks.
-- No existing rows are modified.

begin;

create or replace function public.boostan_fill_sale_return_reason()
returns trigger
language plpgsql
as $$
begin
  if nullif(btrim(coalesce(new.reason, '')), '') is null then
    new.reason := coalesce(
      nullif(btrim(coalesce(new.note, '')), ''),
      case
        when upper(coalesce(new.return_type, '')) = 'CANCEL' then 'ابطال فروش'
        else 'مرجوعی فروش'
      end
    );
  end if;

  return new;
end;
$$;

drop trigger if exists trg_boostan_fill_sale_return_reason on public.sale_returns;

create trigger trg_boostan_fill_sale_return_reason
before insert or update of reason, note, return_type
on public.sale_returns
for each row
execute function public.boostan_fill_sale_return_reason();

commit;
