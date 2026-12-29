-- Fatura oficial do banco (/bills da Pluggy) e a marca de juros, IOF, multa e tarifa nos lançamentos.
-- Só acrescenta: nenhuma linha muda ao aplicar.

-- Vencimento da fatura mais nova já lida: quando aparece outra, o Worker relê as compras daquele ciclo.
alter table public.cards add column last_bill_due_on date;
alter table public.transactions
  add column bank_fee text check (bank_fee in ('interest', 'iof', 'late_fee', 'fee', 'other'));

create table public.card_bills (
  user_id uuid not null references auth.users(id) on delete cascade,
  card_id uuid not null,
  id text not null,
  -- Mês da fatura no app (o do vencimento).
  month date not null check (month = date_trunc('month', month)::date),
  due_on date not null,
  closing_on date,
  total_cents bigint not null,
  minimum_cents bigint,
  -- [{"kind", "amount"}] em centavos. [] = o banco diz que não há; null = o banco não informa.
  finance_charges jsonb,
  -- Quanto o banco diz que foi pago desta fatura; null enquanto não disse.
  paid_cents bigint,
  updated_at timestamptz not null default now(),
  primary key (user_id, card_id, id),
  foreign key (user_id, card_id) references public.cards (user_id, id) on delete cascade
);
create index card_bills_month on public.card_bills (user_id, month);
alter table public.card_bills enable row level security;
create policy owner_read on public.card_bills for select to authenticated using ((select auth.uid()) = user_id);
revoke all on public.card_bills from public, anon, authenticated;
grant select on public.card_bills to authenticated;
grant select, insert, update, delete on public.card_bills to service_role;

/*
 * Chamada por settle_sync. p_bills: [{"id", "due": "AAAA-MM-DD", "closing": "AAAA-MM-DD" | null, "total",
 * "minimum", "charges", "paid"}] (centavos).
 */
create function public.save_card_bills(p_user uuid, p_card uuid, p_bills jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare card public.cards%rowtype;
begin
  select * into card from public.cards where id = p_card and user_id = p_user;
  if not found then raise exception 'Card not found'; end if;
  insert into public.card_bills as b
    (user_id, card_id, id, month, due_on, closing_on, total_cents, minimum_cents, finance_charges, paid_cents)
  select p_user, p_card, x.id,
    -- A mesma regra de set_card_cycle para o vencimento adiado para o começo do mês seguinte.
    date_trunc('month', x.due - case when coalesce(extract(day from x.due) < card.due_day - 20, false) then 10 else 0 end)::date,
    x.due, x.closing, x.total, x.minimum,
    case when jsonb_typeof(x.charges) = 'array' then x.charges end, x.paid
  from jsonb_to_recordset(coalesce(p_bills, '[]')) as x (id text, due date, closing date, total bigint, minimum bigint, charges jsonb, paid bigint)
  where x.id is not null and x.due is not null and x.total is not null
  on conflict (user_id, card_id, id) do update set
    month = excluded.month, due_on = excluded.due_on, closing_on = excluded.closing_on,
    total_cents = excluded.total_cents, minimum_cents = excluded.minimum_cents,
    finance_charges = excluded.finance_charges, paid_cents = coalesce(excluded.paid_cents, b.paid_cents), updated_at = now();
  update public.cards set last_bill_due_on = greatest(last_bill_due_on,
    (select max(due_on) from public.card_bills where user_id = p_user and card_id = p_card))
  where id = p_card and user_id = p_user;
end $$;

revoke all on function public.save_card_bills(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_card_bills(uuid, uuid, jsonb) to service_role;
