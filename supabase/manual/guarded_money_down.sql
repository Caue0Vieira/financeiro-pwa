-- Volta da migration 20261231120000_guarded_money. Rodar no SQL Editor, depois de o app anterior voltar ao ar
-- (o app novo também funciona sem estes objetos). Apaga só o que a migration criou: os valores guardados lidos
-- se refazem na próxima sincronização; a coluna do histórico se perde.
begin;
create or replace function public.record_net_worth(p_user uuid) returns void
language sql volatile security invoker set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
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

drop view public.bank_reserves;
drop function public.reserve_outside(bigint[], bigint[]);
alter table public.net_worth_snapshots drop column reserved_cents;
alter table public.pluggy_accounts
  drop column reserved_parts, drop column reserved_at, drop column has_reserve, drop column reserved_in_balance,
  drop column reserved_jump, drop column reserved_stale;
alter table public.pluggy_items drop column reserve_arrived_on, drop column reserve_arrived_cents;
commit;
