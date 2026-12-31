-- Conferência só de leitura da migration 20261231120000_guarded_money (nenhum valor de ninguém sai daqui).
-- Antes: 0, 0, 0, false, false, false. Depois: 6, 1, 2, true, true, true.
select
  (select count(*)::int from information_schema.columns where table_schema = 'public' and table_name = 'pluggy_accounts'
    and column_name in ('reserved_parts', 'reserved_at', 'has_reserve', 'reserved_in_balance', 'reserved_jump', 'reserved_stale')) as colunas_contas,
  (select count(*)::int from information_schema.columns where table_schema = 'public' and table_name = 'net_worth_snapshots'
    and column_name = 'reserved_cents') as coluna_historico,
  (select count(*)::int from information_schema.columns where table_schema = 'public' and table_name = 'pluggy_items'
    and column_name in ('reserve_arrived_on', 'reserve_arrived_cents')) as colunas_conexoes,
  to_regclass('public.bank_reserves') is not null as visao,
  to_regprocedure('public.reserve_outside(bigint[], bigint[])') is not null as funcao,
  position('has_reserve' in pg_get_functiondef('public.settle_sync(uuid, jsonb, jsonb, jsonb, jsonb)'::regprocedure)) > 0 as sincronizacao_grava;
