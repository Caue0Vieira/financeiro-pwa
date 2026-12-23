-- 1. Patrimônio total por dia: saldo das contas + investimentos - o que já foi usado nos cartões.
--    Uma linha por dia (São Paulo), gravada sozinha depois de cada sincronização do Open Finance.
--    A evolução começa quando a migração é aplicada: não há saldo antigo guardado para reconstruir.
create table public.net_worth_snapshots (
  user_id uuid not null references auth.users(id) on delete cascade,
  snapshot_on date not null,
  accounts_cents bigint not null,
  investments_cents bigint not null,
  cards_cents bigint not null,
  primary key (user_id, snapshot_on)
);
alter table public.net_worth_snapshots enable row level security;
create policy owner_reads on public.net_worth_snapshots for select to authenticated
  using ((select auth.uid()) = user_id);
revoke all on public.net_worth_snapshots from public, anon, authenticated;
grant select on public.net_worth_snapshots to authenticated;
grant select, insert, update, delete on public.net_worth_snapshots to service_role;

-- Só entra o que tem conexão ativa (pluggy_accounts): um cartão de banco desconectado guarda um valor parado.
create function public.record_net_worth(p_user uuid) returns void
language sql security invoker set search_path = '' as $$
  insert into public.net_worth_snapshots (user_id, snapshot_on, accounts_cents, investments_cents, cards_cents)
  select p_user, (now() at time zone 'America/Sao_Paulo')::date,
    coalesce((select sum(a.balance_cents) from public.pluggy_accounts a where a.user_id = p_user and a.account_id is not null), 0),
    coalesce((select sum(i.value_cents) from public.investments i where i.user_id = p_user and not i.closed), 0),
    coalesce((select sum(c.bill_balance_cents) from public.cards c where c.user_id = p_user and not c.archived
      and exists (select 1 from public.pluggy_accounts a where a.user_id = p_user and a.card_id = c.id)), 0)
  on conflict (user_id, snapshot_on) do update set
    accounts_cents = excluded.accounts_cents,
    investments_cents = excluded.investments_cents,
    cards_cents = excluded.cards_cents;
$$;
revoke all on function public.record_net_worth(uuid) from public, anon, authenticated;
grant execute on function public.record_net_worth(uuid) to service_role;

-- A sincronização grava last_synced_at depois das contas e investments_synced_at depois dos investimentos.
create function public.net_worth_after_sync() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  perform public.record_net_worth(new.user_id);
  return null;
exception when others then
  -- O retrato do dia não pode derrubar a sincronização.
  raise warning 'net worth snapshot: %', sqlerrm;
  return null;
end
$$;
revoke all on function public.net_worth_after_sync() from public, anon, authenticated;
create trigger net_worth_after_sync
after update of last_synced_at, investments_synced_at on public.pluggy_items
for each row execute function public.net_worth_after_sync();

-- 2. Desde quando a conexão está com problema, para avisar uma vez por ocorrência. Só volta a nulo
--    quando ela atualiza de novo (UPDATED); UPDATING no meio do caminho não encerra a ocorrência.
alter table public.pluggy_items add column problem_since timestamptz;

create function public.track_bank_problem() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.status = 'UPDATED' then
    new.problem_since := null;
  elsif new.status in ('OUTDATED', 'LOGIN_ERROR', 'WAITING_USER_INPUT', 'WAITING_USER_ACTION') then
    new.problem_since := coalesce(new.problem_since, now());
  end if;
  return new;
end
$$;
revoke all on function public.track_bank_problem() from public, anon, authenticated;
create trigger track_bank_problem
before insert or update of status on public.pluggy_items
for each row execute function public.track_bank_problem();

update public.pluggy_items set status = status;
select public.record_net_worth(user_id) from (select distinct user_id from public.pluggy_items) as connected;
