// Isolamento entre contas: com o esquema das migrations, a conta B não lê, não altera, não apaga
// e não referencia nada da conta A, e quem não entrou (anon) não alcança tabela nem função.
import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

async function legacyState(db) {
  await db.exec(`grant all on all tables in schema public to anon, authenticated, service_role;
    grant execute on all functions in schema public to public, anon, authenticated, service_role;
    drop schema finance_private cascade;
    alter table public.transactions drop constraint invoice_month_is_first;
    delete from storage.buckets where id = 'avatars';
    drop policy avatar_select on storage.objects; drop policy avatar_insert on storage.objects;
    drop policy avatar_update on storage.objects; drop policy avatar_delete on storage.objects;`);
}

/**
 * `legacy`: antes das migrations de 24/12, deixa o banco como um criado por outro caminho: tudo liberado a anon e
 * authenticated (padrão do Supabase) e sem os objetos de novembro que elas recriam.
 */
async function schema({ legacy = false } = {}) {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated,anon; grant execute on function auth.uid() to authenticated,anon;
    grant usage on schema public to authenticated,anon,service_role;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
    alter table storage.objects enable row level security;
    create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1,'/') $$;
    grant usage on schema storage to authenticated,anon; grant all on storage.objects to authenticated,anon;
  `);
  const dir = new URL('./migrations/', import.meta.url);
  const names = (await readdir(dir)).filter((n) => n.endsWith('.sql')).sort();
  const firstFix = names.find((n) => n >= '20261224');
  for (const [i, name] of names.entries()) {
    if (legacy && name === firstFix) await legacyState(db);
    await db.exec((await readFile(new URL(name, dir), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
  }
  if (legacy && !firstFix) await legacyState(db);
  await db.query('insert into auth.users(id) values ($1),($2)', [A, B]);
  return db;
}

const as = async (db, user) => db.exec(`reset role; select set_config('request.jwt.claim.sub','${user ?? ''}',false); set role ${user ? 'authenticated' : 'anon'};`);
const asAdmin = async (db) => db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);

/** Dados da conta A em todas as tabelas com dono; devolve os ids que B vai tentar usar. */
async function seedA(db) {
  await as(db, A);
  const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
  const account = (await one("insert into public.accounts(name) values ('Conta A') returning id")).id;
  const card = (await one("insert into public.cards(name,closing_day,due_day) values ('Cartão A',5,15) returning id")).id;
  const category = (await one("insert into public.categories(name,kind) values ('Casa','expense') returning id")).id;
  const tx = (await one("insert into public.transactions(account_id,occurred_on,description,amount_cents,kind,category) values ($1,'2026-12-01','Mercado A',-5000,'expense','Casa') returning id", [account])).id;
  const investment = (await one("insert into public.investments(name,value_cents,as_of) values ('CDB A',100000,'2026-12-01') returning id")).id;
  await db.query("insert into public.investment_movements(investment_id,occurred_on,kind,amount_cents) values ($1,'2026-12-01','contribution',1000)", [investment]);
  const goal = (await one("insert into public.savings_goals(name,target_cents) values ('Meta A',100000) returning id")).id;
  await db.query("insert into public.goal_contributions(goal_id,amount_cents,contributed_on) values ($1,100,'2026-12-01')", [goal]);
  await db.query("insert into public.profiles(name) values ('A')");
  await db.query("insert into public.monthly_goals(month,amount_cents) values ('2026-12-01',100)");
  await db.query("insert into public.monthly_budgets(month,amount_cents) values ('2026-12-01',100)");
  await db.query("insert into public.card_invoice_dates(card_id,month,closing_on) values ($1,'2026-12-01','2026-12-05')", [card]);
  await db.query("insert into public.category_budgets(category,amount_cents) values ('Casa',100)");
  await db.query("insert into public.category_rules(description_key,category) values ('mercado a','Casa')");
  await db.query("insert into public.subscription_decisions(merchant_key,status) values ('netflix','confirmed')");
  await db.query("insert into public.investment_plans(objective,horizon_months,risk,stock_pct,fund_pct,fixed_income_pct) values ('Aposentar',120,'low',0,0,100)");
  await db.query("insert into public.receipts(transaction_id,path,name,content_type,size_bytes) values ($1,$2,'nota.pdf','application/pdf',10)", [tx, `${A}/nota.pdf`]);
  await db.query("insert into storage.objects(bucket_id,name) values ('receipts',$1)", [`${A}/nota.pdf`]);
  await db.query("select public.save_recurrence($1::jsonb)", [JSON.stringify({ description: 'Aluguel A', amount: -100000, kind: 'expense', category: 'Casa', day: 5, startMonth: '2026-12-01' })]);
  await db.query("insert into public.push_subscriptions(endpoint,p256dh,auth) values ('https://push.example/a',$1,$2)", ['B'.repeat(87), 'C'.repeat(22)]);
  await db.query("insert into public.charge_answers(key,answer) values ('store:loja a','ok')");
  // Linhas que só o Worker (service role) grava.
  await asAdmin(db);
  await db.query("insert into public.pluggy_items(user_id,item_id,connector_name,own_app) values ($1,'item-a','Banco A',true)", [A]);
  await db.query("insert into public.pluggy_accounts(pluggy_account_id,user_id,item_id,account_id) values ('pa-a',$1,'item-a',$2)", [A, account]);
  await db.query("insert into public.pluggy_credentials(user_id,client_id,client_secret,webhook_token_hash,webhook_token_sealed) values ($1,'client-a','v1.x.y','hash-a','v1.url.a')", [A]);
  await db.query("insert into public.monthly_summaries(user_id,month,numbers,text) values ($1,'2026-11-01','{}','Resumo A')", [A]);
  await db.query("insert into public.ai_usage(user_id,day,requests) values ($1,'2026-12-01',1)", [A]);
  await db.query("insert into public.foreign_charges(user_id,external_id,occurred_on,currency,amount_cents) values ($1,'x','2026-12-01','USD',100)", [A]);
  await db.query("select public.record_net_worth($1)", [A]);
  return { account, card, category, tx, investment, goal };
}

/** Tabelas do esquema public com coluna user_id. */
async function ownedTables(db) {
  await asAdmin(db);
  return (await db.query(`select table_name from information_schema.columns where table_schema='public' and column_name='user_id' order by 1`)).rows.map((r) => r.table_name);
}

test('a conta B não lê, não altera e não apaga nada da conta A', async () => {
  const db = await schema();
  await seedA(db);
  const tables = await ownedTables(db);
  await asAdmin(db);
  const before = {};
  for (const t of tables) before[t] = (await db.query(`select count(*)::int n from public.${t} where user_id=$1`, [A])).rows[0].n;
  assert.ok(Object.values(before).filter((n) => n > 0).length >= 20, 'semente cobre poucas tabelas');
  await as(db, B);
  for (const t of tables) {
    const seen = await db.query(`select count(*)::int n from public.${t}`).then((r) => r.rows[0].n, () => 0);
    assert.equal(seen, 0, `B leu ${t}`);
    const changed = await db.query(`update public.${t} set user_id=user_id`).then((r) => r.affectedRows ?? 0, () => 0);
    assert.equal(changed, 0, `B alterou ${t}`);
    const removed = await db.query(`delete from public.${t}`).then((r) => r.affectedRows ?? 0, () => 0);
    assert.equal(removed, 0, `B apagou ${t}`);
  }
  assert.equal((await db.query("select count(*)::int n from storage.objects")).rows[0].n, 0, 'B viu o recibo de A');
  await asAdmin(db);
  for (const t of tables) {
    const n = (await db.query(`select count(*)::int n from public.${t} where user_id=$1`, [A])).rows[0].n;
    assert.equal(n, before[t], `${t} de A mudou`);
  }
});

test('a conta B não grava em nome de A nem aponta para registros de A', async () => {
  const db = await schema();
  const ids = await seedA(db);
  await as(db, B);
  const refused = async (sql, params = [], why = sql) => assert.rejects(() => db.query(sql, params), undefined, why);
  await refused("insert into public.accounts(user_id,name) values ($1,'x')", [A], 'conta com user_id de A');
  await refused("insert into public.transactions(card_id,occurred_on,description,amount_cents,kind,category) values ($1,'2026-12-01','x',-1,'expense','x')", [ids.card], 'lançamento no cartão de A');
  await refused("insert into public.transactions(account_id,occurred_on,description,amount_cents,kind,category) values ($1,'2026-12-01','x',-1,'expense','x')", [ids.account], 'lançamento na conta de A');
  await refused("insert into public.investment_movements(investment_id,occurred_on,kind,amount_cents) values ($1,'2026-12-01','contribution',1)", [ids.investment], 'movimento no investimento de A');
  await refused("insert into public.goal_contributions(goal_id,amount_cents,contributed_on) values ($1,1,'2026-12-01')", [ids.goal], 'aporte na meta de A');
  await refused("insert into public.card_invoice_dates(card_id,month,closing_on) values ($1,'2027-01-01','2027-01-05')", [ids.card], 'data de fatura no cartão de A');
  await refused("insert into public.receipts(transaction_id,path,name,content_type,size_bytes) values ($1,$2,'x.pdf','application/pdf',1)", [ids.tx, `${B}/x.pdf`], 'recibo no lançamento de A');
  await refused("insert into public.receipts(transaction_id,path,name,content_type,size_bytes) values ($1,$2,'x.pdf','application/pdf',1)", [ids.tx, `${A}/x.pdf`], 'recibo na pasta de A');
  await refused("insert into storage.objects(bucket_id,name) values ('receipts',$1)", [`${A}/novo.pdf`], 'arquivo na pasta de A');
  await refused("insert into public.pluggy_items(user_id,item_id,connector_name) values ($1,'item-b','x')", [B], 'B cria conexão sozinho');
  await refused("insert into public.pluggy_credentials(user_id,client_id,client_secret,webhook_token_hash) values ($1,'c','s','h')", [B], 'B grava credencial');
  await refused("select * from public.pluggy_credentials", [], 'B lê credenciais');
  await refused("select webhook_token_sealed from public.pluggy_credentials", [], 'B lê a URL do webhook de A');
  await refused("select public.add_installments($1,'x','x',-100,2,'2026-12-01')", [ids.card], 'parcelas no cartão de A');
  await refused("select public.settle_invoice($1,$2,'2026-12-01',100)", [ids.tx, ids.card], 'pagar fatura com lançamento de A');
  await refused("select public.save_recurrence($1::jsonb)", [JSON.stringify({ id: ids.tx, description: 'x', amount: -1, kind: 'expense', category: 'x', day: 1, startMonth: '2026-12-01' })], 'editar recorrência de A');
  await refused("select public.import_transactions($1::jsonb)", [JSON.stringify({ accountId: ids.account, fileHash: 'b'.repeat(64), rows: [] })], 'importar na conta de A');
  // Funções do servidor: não abrem para quem entrou, e mesmo chamadas não devolvem dados de A.
  await refused("select public.notification_spending('2026-12-01',array[$1]::uuid[])", [A], 'gastos de A pela função do push');
  await refused("select public.monthly_summary_inputs('2026-11-01',array[$1]::uuid[])", [A], 'resumo de A pela função do resumo');
  await refused("select public.record_net_worth($1)", [A], 'patrimônio de A');
  await refused("select public.consume_ai_quota($1,'2026-12-01',40)", [A], 'cota do Nix de A');
  const charges = (await db.query("select public.subscription_charges('2026-01-01',array[$1]::uuid[]) r", [A])).rows[0].r;
  assert.equal(JSON.stringify(charges ?? []).includes('Mercado A'), false, 'B leu cobranças de A');
  const dash = (await db.query("select public.monthly_dashboard('2026-12-01') r")).rows[0].r;
  assert.equal(JSON.stringify(dash).includes('Conta A') || JSON.stringify(dash).includes('Mercado A'), false, 'painel de B mostrou A');
});

for (const legacy of [false, true]) test(`quem não entrou (anon) não tem permissão em nenhuma tabela nem função do public${legacy ? ' (banco com permissões padrão)' : ''}`, async () => {
  const db = await schema({ legacy });
  await seedA(db);
  await asAdmin(db);
  const tables = (await db.query(`select c.relname from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r'
    and (has_table_privilege('anon',c.oid,'select') or has_table_privilege('anon',c.oid,'insert') or has_table_privilege('anon',c.oid,'update') or has_table_privilege('anon',c.oid,'delete'))`)).rows;
  assert.deepEqual(tables, [], 'anon com permissão em tabela');
  const fns = (await db.query(`select p.proname from pg_proc p where p.pronamespace='public'::regnamespace and has_function_privilege('anon',p.oid,'execute')`)).rows;
  assert.deepEqual(fns, [], 'anon executa função');
  const serverOnly = (await db.query(`select p.proname from pg_proc p where p.pronamespace='public'::regnamespace
    and p.proname in ('notification_spending','monthly_summary_inputs','record_net_worth','consume_ai_quota','notice_audience','prune_notices','remember_notice_preferences') and has_function_privilege('authenticated',p.oid,'execute')`)).rows;
  assert.deepEqual(serverOnly, [], 'conta comum executa função do servidor');
  const writable = (await db.query(`select c.relname from pg_class c where c.relnamespace='public'::regnamespace
    and c.relname in ('pluggy_items','pluggy_accounts','pluggy_events','pluggy_credentials','pluggy_event_retries','ai_usage','notification_log','notices','notice_preferences','net_worth_snapshots','reserve_arrivals','market_rates','treasury_prices','market_refresh_log')
    and (has_table_privilege('authenticated',c.oid,'insert') or has_table_privilege('authenticated',c.oid,'update') or has_table_privilege('authenticated',c.oid,'delete'))`)).rows;
  assert.deepEqual(writable, [], 'conta comum escreve em tabela do servidor');
});

for (const legacy of [false, true]) test(`Pagar fatura, foto do Perfil e fluxos do app funcionam${legacy ? ' (banco com permissões padrão e sem objetos de novembro)' : ''}`, async () => {
  const db = await schema({ legacy });
  const ids = await seedA(db);
  await as(db, A);
  const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
  // Pagar fatura: compra no cartão em dezembro e pagamento saindo da conta.
  await db.query("insert into public.transactions(card_id,occurred_on,description,amount_cents,kind,category,invoice_month) values ($1,'2026-12-03','Compra',-3000,'expense','Casa','2026-12-01')", [ids.card]);
  const payment = (await one("insert into public.transactions(account_id,occurred_on,description,amount_cents,kind,category) values ($1,'2026-12-15','Pagamento fatura',-3000,'card_payment','Cartão') returning id", [ids.account])).id;
  await db.query("select public.settle_invoice($1,$2,'2026-12-01',3000)", [payment, ids.card]);
  assert.equal((await one("select allocated_amount_cents::int a from public.transactions where id=$1", [payment])).a, 3000);
  assert.equal((await one("select count(*)::int n from public.invoice_payments")).n, 1);
  // Só o Pagar fatura mexe nisso.
  await assert.rejects(() => db.query("update public.transactions set allocated_amount_cents=1 where id=$1", [ids.tx]), undefined, 'conta comum gravou allocated_amount_cents');
  await assert.rejects(() => db.query("insert into public.invoice_payments(invoice_id,transaction_id,amount_cents,paid_on) select id,$1,1,'2026-12-01' from public.invoices limit 1", [ids.tx]), undefined, 'conta comum criou pagamento');
  await assert.rejects(() => db.query("insert into public.transactions(occurred_on,description,amount_cents,kind,category,invoice_month) values ('2026-12-01','x',-1,'expense','x','2026-12-15')"), undefined, 'mês de fatura fora do dia 1');
  // Foto do Perfil.
  await asAdmin(db);
  assert.equal((await one("select count(*)::int n from storage.buckets where id='avatars' and not public")).n, 1);
  await as(db, A);
  await db.query("insert into storage.objects(bucket_id,name) values ('avatars',$1)", [`${A}/foto.jpg`]);
  await assert.rejects(() => db.query("insert into storage.objects(bucket_id,name) values ('avatars',$1)", [`${B}/foto.jpg`]));
  // Colunas que o app grava em lançamentos (src/backend/supabase.ts: saveEntry, savePlannedInstallments).
  const id = '00000000-0000-4000-8000-0000000000e1';
  const cols = "id,occurred_on,description,amount_cents,kind,category,status,account_id,card_id,recurring_rule_id,invoice_month,tags,source";
  const vals = [id, '2026-12-10', 'Luz', -100, 'expense', 'Casa', 'planned', ids.account, null, null, null, ['casa'], 'manual'];
  await db.query(`insert into public.transactions(${cols}) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) on conflict (id) do nothing`, vals);
  await db.query(`insert into public.transactions(${cols}) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) on conflict (id) do nothing`, vals);
  await db.query("update public.transactions set occurred_on='2026-12-11',description='Luz 2',amount_cents=-200,kind='expense',category='Contas',status='confirmed',account_id=$2,card_id=null,recurring_rule_id=null,invoice_month=null,tags='{}' where id=$1", [id, ids.account]);
  await db.query("delete from public.transactions where id=$1", [id]);
  await db.query("select public.add_installments($1,'Parcelado','Casa',-900,3,'2027-01-01')", [ids.card]);
  await db.query("select public.import_transactions($1::jsonb)", [JSON.stringify({ accountId: ids.account, fileHash: 'd'.repeat(64), rows: [{ date: '2026-12-02', description: 'Pix', amount: -50, kind: 'expense', category: 'Outros' }] })]);
  await db.query("select public.save_card(null,'Cartão novo','Banco novo',10,3)");
  await db.query("insert into public.push_subscriptions(endpoint,p256dh,auth,preferences,user_agent) values ('https://push.example/a',$1,$2,'{}','x') on conflict (endpoint) do update set p256dh=excluded.p256dh,auth=excluded.auth,preferences=excluded.preferences,user_agent=excluded.user_agent", ['D'.repeat(87), 'E'.repeat(22)]);
  await db.query("update public.monthly_summaries set dismissed_at=now()");
  await assert.rejects(() => db.query("update public.monthly_summaries set text='x'"), undefined, 'conta comum reescreveu o resumo');
  // Worker (service_role): retrato do patrimônio pelo gatilho e funções do servidor.
  await db.exec("reset role; set role service_role;");
  await db.query("update public.pluggy_items set last_synced_at=now() where user_id=$1", [A]);
  await db.query("select public.notification_spending('2026-12-01',array[$1]::uuid[])", [A]);
  await db.query("select public.monthly_summary_inputs('2026-12-01',array[$1]::uuid[])", [A]);
  assert.equal((await one("select public.consume_ai_quota($1,'2026-12-02',40) ok", [A])).ok, true);
  assert.ok((await one("select count(*)::int n from public.net_worth_snapshots where user_id=$1", [A])).n >= 1);
});

test('função e tabela criadas depois pelo mesmo papel nascem fechadas para anon e abertas ao service_role', async () => {
  const db = await schema({ legacy: true });
  await asAdmin(db);
  await db.exec(`create function public.nova_funcao() returns int language sql as $$ select 1 $$;
    create table public.nova_tabela(id int primary key);`);
  const row = (await db.query(`select has_function_privilege('anon','public.nova_funcao()','execute') anon_fn,
    has_function_privilege('authenticated','public.nova_funcao()','execute') auth_fn,
    has_function_privilege('service_role','public.nova_funcao()','execute') svc_fn,
    has_table_privilege('anon','public.nova_tabela','select') anon_tbl,
    has_table_privilege('service_role','public.nova_tabela','select') svc_tbl`)).rows[0];
  assert.deepEqual(row, { anon_fn: false, auth_fn: false, svc_fn: true, anon_tbl: false, svc_tbl: true });
});

test('7: reler uma movimentação sem quantidade ou preço não apaga o que já foi lido', async () => {
  const db = await schema();
  await as(db, A);
  const investment = (await db.query("insert into public.investments(name,value_cents,as_of) values ('Ação fictícia',100000,'2026-12-01') returning id")).rows[0].id;
  const read = (quantity, price) => db.query(`insert into public.investment_movements(investment_id,occurred_on,kind,amount_cents,source,external_id,quantity,unit_price)
    values ($1,'2026-12-01','contribution',300000,'pluggy','mov-1',$2,$3)
    on conflict (user_id, external_id) do update set quantity = excluded.quantity, unit_price = excluded.unit_price`, [investment, quantity, price]);
  const saved = async () => (await db.query('select quantity::float8 q, unit_price::float8 p from public.investment_movements')).rows;
  await read(100, 30);
  for (const [quantity, price] of [[null, null], [0, 0]]) {
    await read(quantity, price);
    assert.deepEqual(await saved(), [{ q: 100, p: 30 }]);
  }
  await read(120, 31);
  assert.deepEqual(await saved(), [{ q: 120, p: 31 }], 'um valor novo de verdade entra');
});
