-- Dinheiro guardado no banco (cofrinhos que o Open Finance informa à parte do saldo).
-- Para voltar: supabase/manual/guarded_money_down.sql. Para conferir: supabase/manual/guarded_money_check.sql.
begin;
alter table public.pluggy_accounts
  add column reserved_parts bigint[],
  add column reserved_at timestamptz,
  add column has_reserve boolean,
  add column reserved_stale boolean not null default false;
comment on column public.pluggy_accounts.reserved_parts is 'Valor de cada reserva na última leitura que informou valor; vazio = nenhuma.';
comment on column public.pluggy_accounts.reserved_stale is 'A última leitura não informou as reservas: o valor é o anterior.';
alter table public.net_worth_snapshots add column reserved_cents bigint;

-- O primeiro dia em que o guardado de um banco entrou no patrimônio: ele já existia, não é ganho. Fica preso à
-- conta do app, e não à conexão, que some quando o banco é removido; só o servidor grava.
create table public.reserve_arrivals (
  user_id uuid not null references auth.users(id) on delete cascade,
  item_id text not null,
  account_id uuid not null,
  arrived_on date not null,
  arrived_cents bigint not null,
  primary key (user_id, item_id),
  foreign key (user_id, account_id) references public.accounts (user_id, id) on delete cascade
);
alter table public.reserve_arrivals enable row level security;
create policy owner_read on public.reserve_arrivals for select to authenticated using ((select auth.uid()) = user_id);
revoke all on public.reserve_arrivals from public, anon, authenticated;
grant select on public.reserve_arrivals to authenticated;
grant all on public.reserve_arrivals to service_role;

-- Quanto das reservas ainda não está somado nos investimentos. A reserva que o banco também manda como CDB
-- (mesmo valor, com folga de 1% ou R$ 1 por causa do rendimento) já está somada lá.
create function public.reserve_outside(p_parts bigint[], p_deposits bigint[]) returns bigint
language plpgsql immutable set search_path = '' as $$
declare
  part bigint;
  deposits bigint[] := coalesce(p_deposits, '{}');
  outside bigint := 0;
  found_at bigint;
begin
  for part in select p from unnest(p_parts) as p order by p desc loop
    select d.i into found_at from unnest(deposits) with ordinality as d(v, i)
    where abs(d.v - part) <= greatest(100, part / 100) order by abs(d.v - part) limit 1;
    if found_at is null then
      outside := outside + part;
    else
      deposits := deposits[1 : found_at - 1] || deposits[found_at + 1 : cardinality(deposits)];
    end if;
  end loop;
  -- Um CDB só pode juntar várias reservas, e uma reserva pode vir em vários CDBs.
  if outside > 0 and (
    exists (select 1 from unnest(deposits) as d(v) where abs(d.v - outside) <= greatest(100, outside / 100))
    or abs((select sum(d.v) from unnest(deposits) as d(v)) - outside) <= greatest(100, outside / 100)) then
    return 0;
  end if;
  return outside;
end $$;
revoke all on function public.reserve_outside(bigint[], bigint[]) from public, anon;
grant execute on function public.reserve_outside(bigint[], bigint[]) to authenticated, service_role;

-- Por conexão: o total que o banco informou, o que entra no patrimônio, se há reserva sem valor ou com valor
-- antigo, e o que chegou no primeiro dia. A soma ao patrimônio supõe a reserva fora do saldo.
-- security_invoker: valem as regras de linha das tabelas, cada pessoa só vê o que é dela.
create view public.bank_reserves with (security_invoker = true) as
select a.user_id, a.item_id, (min(a.account_id::text))::uuid as account_id,
  case when count(a.reserved_parts) > 0 then (
    select coalesce(sum(p), 0)::bigint from public.pluggy_accounts b, unnest(b.reserved_parts) as p
    where b.user_id = a.user_id and b.item_id = a.item_id and b.account_id is not null) end as total_cents,
  case when count(a.reserved_parts) > 0 then public.reserve_outside(
    array(select p from public.pluggy_accounts b, unnest(b.reserved_parts) as p
      where b.user_id = a.user_id and b.item_id = a.item_id and b.account_id is not null),
    array(select i.value_cents from public.investments i
      where i.user_id = a.user_id and i.pluggy_item_id = a.item_id and not i.closed and i.value_cents > 0
        and i.pluggy_subtype = 'CDB')) end as counted_cents,
  min(a.reserved_at) filter (where a.reserved_parts is not null) as reserved_at,
  coalesce(bool_or(a.has_reserve and a.reserved_parts is null), false) as missing,
  bool_or(a.reserved_stale) as stale,
  min(r.arrived_on) as arrived_on,
  min(r.arrived_cents) as arrived_cents
from public.pluggy_accounts a
left join public.reserve_arrivals r on r.user_id = a.user_id and r.item_id = a.item_id
where a.account_id is not null
group by a.user_id, a.item_id;
revoke all on public.bank_reserves from public, anon, authenticated;
grant select on public.bank_reserves to authenticated, service_role;

-- O retrato diário passa a guardar o que entrou como dinheiro guardado.
create or replace function public.record_net_worth(p_user uuid) returns void
language sql volatile security invoker set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  insert into public.net_worth_snapshots (user_id, snapshot_on, accounts_cents, investments_cents, cards_cents, reserved_cents)
  select p_user, (now() at time zone 'America/Sao_Paulo')::date,
    coalesce((select sum(a.balance_cents) from public.pluggy_accounts a where a.user_id = p_user and a.account_id is not null), 0),
    coalesce((select sum(i.value_cents) from public.investments i where i.user_id = p_user and not i.closed), 0),
    coalesce((select sum(c.bill_balance_cents) from public.cards c where c.user_id = p_user and not c.archived
      and exists (select 1 from public.pluggy_accounts a where a.user_id = p_user and a.card_id = c.id)), 0),
    -- Nulo, e não zero, enquanto nenhum banco informou valor: o dia sem a informação não vira "ganho" no seguinte.
    (select sum(r.counted_cents)::bigint from public.bank_reserves r where r.user_id = p_user)
  on conflict (user_id, snapshot_on) do update set
    accounts_cents = excluded.accounts_cents,
    investments_cents = excluded.investments_cents,
    cards_cents = excluded.cards_cents,
    reserved_cents = excluded.reserved_cents;
  -- Banco removido e ligado de novo: a conexão nova assume a chegada que ficou na mesma conta do app.
  update public.reserve_arrivals a set item_id = fresh.item_id
  from (select r.item_id, r.account_id, row_number() over (partition by r.account_id order by r.item_id) as n
      from public.bank_reserves r
      where r.user_id = p_user and r.counted_cents is not null and r.arrived_on is null) as fresh
  join (select x.item_id, x.account_id, row_number() over (partition by x.account_id order by x.arrived_on, x.item_id) as n
      from public.reserve_arrivals x
      where x.user_id = p_user
        and not exists (select 1 from public.pluggy_items i where i.user_id = p_user and i.item_id = x.item_id)) as freed
    on freed.account_id = fresh.account_id and freed.n = fresh.n
  where a.user_id = p_user and a.item_id = freed.item_id;
  -- O dia e o valor com que o guardado de uma conexão passou a ser conhecido (zero também conta).
  insert into public.reserve_arrivals (user_id, item_id, account_id, arrived_on, arrived_cents)
  select p_user, r.item_id, r.account_id, (now() at time zone 'America/Sao_Paulo')::date, r.counted_cents
  from public.bank_reserves r
  where r.user_id = p_user and r.counted_cents is not null and r.arrived_on is null;
$$;

-- A sincronização grava o dinheiro guardado junto com o saldo, sem chamada a mais.
create or replace function public.settle_sync(p_user uuid, p_balances jsonb default '[]', p_cycles jsonb default '[]', p_arrived jsonb default '[]', p_fees jsonb default '[]')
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
      -- Dinheiro guardado: grava só o que esta leitura disse; o resto fica como estava, com a data.
      begin
        if entry ? 'has_reserve' then
          update public.pluggy_accounts set has_reserve = (entry->>'has_reserve')::boolean
          where pluggy_account_id = entry->>'pluggy_account_id' and user_id = p_user;
        end if;
        if entry ? 'stale' then
          update public.pluggy_accounts set reserved_stale = (entry->>'stale')::boolean
          where pluggy_account_id = entry->>'pluggy_account_id' and user_id = p_user;
        end if;
        if entry ? 'reserved' then
          update public.pluggy_accounts set
            reserved_parts = array(select value::bigint from jsonb_array_elements_text(entry->'reserved')),
            reserved_at = (entry->>'reserved_at')::timestamptz
          where pluggy_account_id = entry->>'pluggy_account_id' and user_id = p_user;
        end if;
      exception when others then
        errors := errors || jsonb_build_object('error', sqlerrm);
      end;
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
      -- Antes do ciclo, para os meses das compras já saírem com o vencimento certo.
      perform public.follow_bills_due_day(p_user, (entry->>'p_card')::uuid, (entry->>'p_due_day')::int);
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
commit;
