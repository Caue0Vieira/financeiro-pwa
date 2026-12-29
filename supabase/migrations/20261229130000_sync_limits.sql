-- O plano grátis do Worker permite 50 chamadas por execução.
-- 1. Saldos, ciclo dos cartões e casamentos de uma sincronização gravados numa chamada só.
-- 2. Cada conta lembra quando foi lida: o que não couber numa execução continua na próxima.
-- 3. A IA reserva os lançamentos antes de perguntar, para duas execuções não pagarem pelo mesmo lote.

alter table public.pluggy_accounts add column synced_at timestamptz;
alter table public.transactions add column ai_asked_at timestamptz;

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
      update public.transactions set external_id = entry->>'external_id', status = entry->>'status',
        occurred_on = (entry->>'occurred_on')::date, amount_cents = (entry->>'amount_cents')::bigint
      where id = (entry->>'id')::uuid and user_id = p_user and source = 'pluggy' and status = 'planned';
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
