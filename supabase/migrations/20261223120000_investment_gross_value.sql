-- Valor bruto dos investimentos importados (campo `amount` da Pluggy). O saldo (value_cents) é
-- líquido de IR e IOF, e o CDI é bruto: comparar os dois fazia um CDB de 100% do CDI parecer render
-- de 77% a 85%. O patrimônio continua sendo o líquido; o bruto só entra na comparação com o CDI.
-- Fica nulo no que foi cadastrado à mão e nas avaliações antigas, que não têm esse dado.

alter table public.investments add column gross_cents bigint check (gross_cents >= 0);
alter table public.investment_valuations add column gross_cents bigint check (gross_cents >= 0);

create or replace function public.nitido_record_valuation() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.investment_valuations (user_id, investment_id, snapshot_on, value_cents, gross_cents)
  values (new.user_id, new.id, new.as_of, new.value_cents, new.gross_cents)
  on conflict (user_id, investment_id, snapshot_on) do update
    set value_cents = excluded.value_cents, gross_cents = excluded.gross_cents;
  return new;
end
$$;

drop trigger nitido_record_valuation on public.investments;
create trigger nitido_record_valuation
after insert or update of value_cents, gross_cents, as_of on public.investments
for each row execute function public.nitido_record_valuation();
