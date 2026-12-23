-- Reaplica as permissões que as migrations antigas (20261117 a 20261122, inclusive 20261121120000_tighten_grants)
-- definiam e que podem faltar num banco criado por outro caminho. Idempotente e sem efeito para o app:
-- - anon (quem não entrou) não usa tabela nem função do public; o login vai pelo Auth, não pelo PostgREST;
-- - as tabelas e funções abaixo são gravadas ou chamadas só pelo Worker (service role) ou pelo próprio banco;
--   o RLS já recusava essas escritas, então isto só tira a segunda porta.
-- - transactions: a conta comum grava só as colunas que o app usa; allocated_amount_cents e invoice_payments
--   ficam com o "Pagar fatura" (finance_private.settle_invoice, security definer).
-- O service_role (Worker) e o dono continuam com acesso total, com grant explícito.

revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke all on all functions in schema public from public, anon;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
alter default privileges in schema public revoke all on functions from public, anon;
-- O EXECUTE padrão de PUBLIC em funções é global (não sai com "in schema"): revoga para o papel que roda as
-- migrations, e dá ao service_role o que for criado daqui em diante.
alter default privileges revoke execute on functions from public;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;

-- O revoke de PUBLIC acima também tirava o EXECUTE da conta comum: devolve só o que o app chama.
do $$
declare f text;
begin
  foreach f in array array[
    'monthly_dashboard(date)', 'import_transactions(jsonb)', 'add_installments(uuid,text,text,bigint,int,date)',
    'settle_invoice(uuid,uuid,date,bigint)', 'save_recurrence(jsonb,date)', 'save_card(uuid,text,text,int,int)',
    'nitido_planning(date)', 'nitido_expense_days(date,date)', 'description_key(text)', 'tags_valid(text[])',
    'subscription_charges(date,uuid[])', 'confirm_nix_creation(uuid,text,jsonb)'
  ] loop
    if to_regprocedure('public.' || f) is not null then
      execute format('grant execute on function public.%s to authenticated', f);
    end if;
  end loop;
end $$;

-- Só o servidor: a conta comum não executa (são security invoker; o RLS já escondia os dados de outra conta).
do $$
declare f text;
begin
  foreach f in array array[
    'notification_spending(date,uuid[])', 'monthly_summary_inputs(date,uuid[])', 'record_net_worth(uuid)',
    'consume_ai_quota(uuid,date,integer)', 'learn_category()', 'nitido_record_valuation()',
    'move_card_recurrences_to_account()', 'net_worth_after_sync()', 'track_bank_problem()'
  ] loop
    if to_regprocedure('public.' || f) is not null then
      execute format('revoke all on function public.%s from authenticated', f);
    end if;
  end loop;
end $$;

-- Tabelas gravadas só pelo Worker ou pelo banco: a conta comum no máximo lê as suas.
do $$
declare t text;
begin
  foreach t in array array['pluggy_items', 'pluggy_accounts', 'net_worth_snapshots', 'market_rates', 'treasury_prices'] loop
    if to_regclass('public.' || t) is not null then
      execute format('revoke all on public.%I from authenticated', t);
      execute format('grant select on public.%I to authenticated', t);
    end if;
  end loop;
  foreach t in array array['pluggy_events', 'pluggy_credentials', 'pluggy_event_retries', 'ai_usage', 'notification_log', 'market_refresh_log'] loop
    if to_regclass('public.' || t) is not null then
      execute format('revoke all on public.%I from authenticated', t);
    end if;
  end loop;
end $$;
revoke truncate, trigger, references on all tables in schema public from authenticated;

-- Tabelas do usuário: as mesmas permissões que cada migration de criação deu (o RLS limita às linhas do dono).
do $$
declare r record;
begin
  for r in select * from (values
    ('accounts','select,insert,update,delete'), ('cards','select,insert,update,delete'), ('categories','select,insert,update,delete'),
    ('import_batches','select,insert,update,delete'), ('recurring_rules','select,insert,update,delete'), ('invoices','select,insert,update,delete'),
    ('investments','select,insert,update,delete'), ('savings_goals','select,insert,update,delete'), ('goal_contributions','select,insert,update,delete'),
    ('profiles','select,insert,update,delete'), ('monthly_goals','select,insert,update,delete'), ('card_invoice_dates','select,insert,update,delete'),
    ('category_rules','select,insert,update,delete'), ('category_budgets','select,insert,update,delete'), ('subscription_decisions','select,insert,update,delete'),
    ('investment_movements','select,insert,update,delete'), ('investment_plans','select,insert,update,delete'),
    ('monthly_budgets','select,insert,update'), ('investment_valuations','select,insert,update'), ('balance_forecasts','select,insert,update'),
    ('receipts','select,insert,delete'), ('nix_confirmed_creations','select,insert'), ('push_subscriptions','select,insert,delete'),
    ('monthly_summaries','select'), ('invoice_payments','select'), ('transactions','select,delete')
  ) as t(name, privileges) loop
    if to_regclass('public.' || r.name) is not null then
      execute format('revoke all on public.%I from authenticated', r.name);
      execute format('grant %s on public.%I to authenticated', r.privileges, r.name);
    end if;
  end loop;
end $$;
grant update (endpoint, p256dh, auth, preferences, user_agent) on public.push_subscriptions to authenticated;
grant update (dismissed_at) on public.monthly_summaries to authenticated;

-- Lançamentos: mesma lista de colunas de 20261117141255_finance.sql, 20261119140000_category_rules.sql e 20261121180000_tags.sql.
grant insert (id,user_id,account_id,card_id,category_id,occurred_on,description,amount_cents,status,source,import_batch_id,source_row,external_id,recurring_rule_id,installment_group_id,installment_number,installment_count,notes,created_at,kind,category,invoice_month,tags) on public.transactions to authenticated;
grant update (account_id,card_id,category_id,occurred_on,description,amount_cents,status,source,import_batch_id,source_row,external_id,recurring_rule_id,installment_group_id,installment_number,installment_count,notes,kind,category,invoice_month,category_source,tags) on public.transactions to authenticated;

-- O Worker (service_role) e o pg_cron não dependem de PUBLIC: acesso explícito.
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
