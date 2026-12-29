-- O plano grátis do Worker permite 50 chamadas por execução.
-- 1. Saldos, ciclo dos cartões e casamentos de uma sincronização gravados numa chamada só.
-- 2. Cada conta lembra quando foi lida: o que não couber numa execução continua na próxima.
-- 3. A IA reserva os lançamentos antes de perguntar, para duas execuções não pagarem pelo mesmo lote.

alter table public.pluggy_accounts add column synced_at timestamptz;
alter table public.transactions add column ai_asked_at timestamptz;

/*
 * p_balances: [{"pluggy_account_id", "card_id"|null, "balance", "limit", "available", "synced"}] (centavos).
 * p_cycles: os argumentos de set_card_cycle de cada cartão lido. Uma falha num cartão ou nos casamentos
 * não desfaz os saldos: volta em "errors" para o log.
 */
create function public.settle_sync(p_user uuid, p_balances jsonb default '[]', p_cycles jsonb default '[]')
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

  for entry in select value from jsonb_array_elements(coalesce(p_cycles, '[]')) loop
    begin
      perform public.set_card_cycle(p_user, (entry->>'p_card')::uuid, (entry->>'p_bank_closing')::int,
        (entry->>'p_bank_due')::int, coalesce(entry->'p_bills', '[]'));
    exception when others then
      errors := errors || jsonb_build_object('card', entry->>'p_card', 'error', sqlerrm);
    end;
  end loop;

  begin
    matches := public.match_bank_data(p_user);
  exception when others then
    errors := errors || jsonb_build_object('error', sqlerrm);
  end;
  return jsonb_build_object('matches', matches, 'errors', errors);
end $$;

revoke all on function public.settle_sync(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.settle_sync(uuid, jsonb, jsonb) to service_role;
