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

-- settle_sync passa a gravar também as faturas e as marcas de encargo (p_fees).
drop function public.settle_sync(uuid, jsonb, jsonb, jsonb);

/*
 * p_balances: [{"pluggy_account_id", "card_id"|null, "balance", "limit", "available", "synced"}] (centavos).
 * p_fees: [{"external_id", "kind"}] lançamentos que o banco classifica como juros, IOF, multa ou tarifa.
 * p_arrived: parcelas previstas que o banco agora informa como feitas
 * [{"id", "external_id", "status", "occurred_on", "amount_cents"}].
 * p_cycles: os argumentos de set_card_cycle de cada cartão lido. Uma falha num cartão ou nos casamentos
 * não desfaz os saldos: volta em "errors" para o log.
 */
create function public.settle_sync(p_user uuid, p_balances jsonb default '[]', p_cycles jsonb default '[]', p_arrived jsonb default '[]', p_fees jsonb default '[]')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  entry jsonb;
  errors jsonb := '[]';
  matches jsonb;
begin
  for entry in select value from jsonb_array_elements(coalesce(p_balances, '[]')) loop
    if entry->>'card_id' is not null then
      update public.cards set bill_balance_cents = (entry->>'balance')::bigint,
        credit_limit_cents = (entry->>'limit')::bigint, available_limit_cents = (entry->>'available')::bigint,
        limits_synced_at = now()
      where id = (entry->>'card_id')::uuid and user_id = p_user;
    else
      update public.pluggy_accounts set balance_cents = (entry->>'balance')::bigint, balance_synced_at = now()
      where pluggy_account_id = entry->>'pluggy_account_id' and user_id = p_user;
    end if;
    if (entry->>'synced')::boolean then
      update public.pluggy_accounts set synced_at = now()
      where pluggy_account_id = entry->>'pluggy_account_id' and user_id = p_user;
    end if;
  end loop;

  -- Antes do ciclo, para a fatura oficial encontrar a compra pelo id novo.
  for entry in select value from jsonb_array_elements(coalesce(p_arrived, '[]')) loop
    begin
      if (entry->>'gone')::boolean then
        -- Parcela que o banco deixou de anunciar; a que o usuário anotou fica.
        delete from public.transactions t
        where t.id = (entry->>'id')::uuid and t.user_id = p_user and t.source = 'pluggy' and t.status = 'planned'
          and coalesce(t.notes, '') = '' and coalesce(cardinality(t.tags), 0) = 0
          and not exists (select 1 from public.receipts r where r.transaction_id = t.id);
      else
        update public.transactions set external_id = entry->>'external_id', status = entry->>'status',
          occurred_on = (entry->>'occurred_on')::date, amount_cents = (entry->>'amount_cents')::bigint
        where id = (entry->>'id')::uuid and user_id = p_user and source = 'pluggy' and status = 'planned';
      end if;
    exception when others then
      errors := errors || jsonb_build_object('transaction', entry->>'id', 'error', sqlerrm);
    end;
  end loop;

  for entry in select value from jsonb_array_elements(coalesce(p_cycles, '[]')) loop
    begin
      perform public.set_card_cycle(p_user, (entry->>'p_card')::uuid, (entry->>'p_bank_closing')::int,
        (entry->>'p_bank_due')::int, coalesce(entry->'p_bills', '[]'));
      perform public.save_card_bills(p_user, (entry->>'p_card')::uuid, entry->'p_bills');
    exception when others then
      errors := errors || jsonb_build_object('card', entry->>'p_card', 'error', sqlerrm);
    end;
  end loop;

  -- Juros, IOF, multa e tarifa que o banco classificou (também nos lançamentos já importados).
  update public.transactions t set bank_fee = x.kind
  from jsonb_to_recordset(coalesce(p_fees, '[]')) as x (external_id text, kind text)
  where t.user_id = p_user and t.source = 'pluggy' and t.external_id = x.external_id and t.bank_fee is distinct from x.kind;

  begin
    matches := public.match_bank_data(p_user);
  exception when others then
    errors := errors || jsonb_build_object('error', sqlerrm);
  end;
  return jsonb_build_object('matches', matches, 'errors', errors);
end $$;

revoke all on function public.settle_sync(uuid, jsonb, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.settle_sync(uuid, jsonb, jsonb, jsonb, jsonb) to service_role;
