import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { descriptionKey } from '../src/worker/categorize.ts';

const db = new PGlite();
await db.exec(`
 create role anon; create role authenticated; create role service_role;
 create schema auth; create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 grant usage on schema auth to authenticated,anon; grant execute on function auth.uid() to authenticated,anon;
 create schema storage;
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
 alter table storage.objects enable row level security;
 create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1,'/') $$;
 grant usage on schema storage to authenticated; grant all on storage.objects to authenticated;
`);
const migrations = new URL('./migrations/', import.meta.url);
for (const filename of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
  const sql = await readFile(new URL(filename, migrations), 'utf8');
  await db.exec(sql.replace('create extension if not exists pgcrypto;', ''));
}
const owner='00000000-0000-0000-0000-000000000001';
await db.query('insert into auth.users(id) values ($1)',[owner]);
await db.exec(`select set_config('request.jwt.claim.sub','${owner}',false); set role authenticated;`);
const card=(await db.query("insert into public.cards(name,closing_day,due_day) values ('Teste',10,20) returning id")).rows[0].id;
await db.query("select public.add_installments($1,'Compra','Casa',-10000,3,'2026-01-01')",[card]);
const installments=(await db.query("select amount_cents from public.transactions order by installment_number")).rows.map(r=>Number(r.amount_cents));
assert.deepEqual(installments,[-3334,-3333,-3333]);
const plannedBatch = `
  insert into public.transactions(id, occurred_on, description, amount_cents, category, kind, status, source)
  values ('00000000-0000-4000-8000-000000000100', '2026-01-21', 'Boleto 1/2', -200, 'Contas', 'expense', 'planned', 'manual'),
         ('00000000-0000-4000-8000-000000000101', '2026-02-21', 'Boleto 2/2', $1, 'Contas', 'expense', 'planned', 'manual')
  on conflict (id) do nothing
`;
const plannedCount = async () => (await db.query("select count(*)::int as n from public.transactions where description like 'Boleto %'")).rows[0].n;
await assert.rejects(() => db.query(plannedBatch, [0]));
assert.equal(await plannedCount(), 0);
await db.query(plannedBatch, [-200]);
await db.query(plannedBatch, [-200]);
assert.equal(await plannedCount(), 2);
await db.query("delete from public.transactions where description like 'Boleto %'");
const dueCard=(await db.query("insert into public.cards(name,closing_day,due_day) values ('Último dia',10,31) returning id")).rows[0].id;
await db.query("select public.add_installments($1,'Parcelas','Casa',-10000,3,'2026-01-01')",[dueCard]);
const dates=(await db.query("select occurred_on::text as day,invoice_month::text as month from public.transactions where card_id=$1 order by installment_number",[dueCard])).rows;
assert.deepEqual(dates,[{day:'2026-01-31',month:'2026-01-01'},{day:'2026-02-28',month:'2026-02-01'},{day:'2026-03-31',month:'2026-03-01'}]);
await assert.rejects(()=>db.query("select public.add_installments($1,'Inválida','Casa',10000,3,'2026-01-01')",[dueCard]));
const cardWithoutDueDate = (await db.query("insert into public.cards(name) values ('Banco') returning id, due_day, closing_day")).rows[0];
assert.equal(cardWithoutDueDate.due_day, null);
assert.equal(cardWithoutDueDate.closing_day, null);
await db.query("select public.add_installments($1,'Compra sem vencimento','Compras',-5000,2,'2026-02-01')", [cardWithoutDueDate.id]);
const undatedInstallments = (await db.query(
  "select occurred_on::text as day from public.transactions where card_id=$1 order by installment_number",
  [cardWithoutDueDate.id],
)).rows;
assert.deepEqual(undatedInstallments, [{day:'2026-02-28'}, {day:'2026-03-31'}]);
const payload={cardId:card,fileHash:'a'.repeat(64),rows:[{date:'2026-02-01',description:'Teste',amount:-123,kind:'expense',category:'Casa',externalId:'id-1'}]};
await db.query('select public.import_transactions($1::jsonb)',[JSON.stringify(payload)]);
const repeated=(await db.query('select public.import_transactions($1::jsonb) as result',[JSON.stringify(payload)])).rows[0].result;
assert.deepEqual(repeated,{inserted:0,linked:0,skipped:1});
assert.equal((await db.query("select source from public.transactions where external_id='id-1'")).rows[0].source,'invoice');
const account=(await db.query("insert into public.accounts(name) values ('Conta') returning id")).rows[0].id;
await db.query("select public.save_card(null,'Cartão vinculado','Conta',null)");
await db.query("select public.save_card(null,'Cartão adicional',' conta ',15)");
const linkedCards = (await db.query("select id, account_id from public.cards where account_id=$1", [account])).rows;
assert.equal(linkedCards.length, 2);
await db.query("select public.save_card($1,'Cartão avulso',null,null)", [linkedCards[0].id]);
assert.equal((await db.query("select account_id from public.cards where id=$1", [linkedCards[0].id])).rows[0].account_id, null);
assert.equal((await db.query("select count(*)::int as n from public.accounts where id=$1", [account])).rows[0].n, 1);
await db.query("select public.save_card(null,'Novo cartão','Banco novo',null)");
const newBank = (await db.query("select accounts.name from public.cards join public.accounts on accounts.id=cards.account_id where cards.name='Novo cartão'")).rows[0];
assert.equal(newBank.name, 'Banco novo');
await assert.rejects(() => db.query("select public.save_card(null,'Erro','Banco inválido',35)"));
assert.equal((await db.query("select count(*)::int as n from public.accounts where name='Banco inválido'")).rows[0].n, 0);
await db.query("insert into public.transactions(occurred_on,description,amount_cents,kind,category) values ('2026-01-10','Avulsa',-10,'expense','Casa')");
await assert.rejects(()=>db.query("insert into public.transactions(account_id,card_id,occurred_on,description,amount_cents,kind,category) values ($1,$2,'2026-01-10','Inválida',-10,'expense','Casa')",[account,card]));
const match=(await db.query("select id from public.transactions where card_id=$1 and installment_number=1",[dueCard])).rows[0].id;
const badMatch={cardId:dueCard,month:'2026-02-01',fileHash:'c'.repeat(64),rows:[{date:'2026-02-01',description:'Parcela',amount:-3334,kind:'expense',category:'Casa',matchId:match}]};
await assert.rejects(()=>db.query('select public.import_transactions($1::jsonb)',[JSON.stringify(badMatch)]));
await assert.rejects(()=>db.query('select public.import_transactions($1::jsonb)',[JSON.stringify({...badMatch,cardId:card,month:'2026-01-01'})]));
const goodMatch={...badMatch,month:'2026-01-01'};
assert.equal((await db.query('select public.import_transactions($1::jsonb) as result',[JSON.stringify(goodMatch)])).rows[0].result.linked,1);
await assert.rejects(()=>db.query('select public.import_transactions($1::jsonb)',[JSON.stringify({...goodMatch,fileHash:'d'.repeat(64)})]));
const payment1=(await db.query("insert into public.transactions(account_id,occurred_on,description,amount_cents,kind,category) values ($1,'2026-01-20','Fatura',-1000,'uncategorized','Cartão') returning id",[account])).rows[0].id;
const payment2=(await db.query("insert into public.transactions(account_id,occurred_on,description,amount_cents,kind,category) values ($1,'2026-01-21','Fatura',-2334,'uncategorized','Cartão') returning id",[account])).rows[0].id;
await assert.rejects(()=>db.query('update public.transactions set allocated_amount_cents=1 where id=$1',[payment1]));
await db.query("select public.settle_invoice($1,$2,'2026-01-01',400)",[payment1,card]);
await db.query("select public.settle_invoice($1,$2,'2026-01-01',600)",[payment1,card]);
await db.query("select public.settle_invoice($1,$2,'2026-01-01',2334)",[payment2,card]);
await assert.rejects(()=>db.query("select public.settle_invoice($1,$2,'2026-01-01',1)",[payment1,card]));
const split=(await db.query("insert into public.transactions(account_id,occurred_on,description,amount_cents,kind,category) values ($1,'2026-01-21','Pagamento rateado',-500,'card_payment','Cartão') returning id",[account])).rows[0].id;
await db.query("select public.settle_invoice($1,$2,'2026-01-01',200)",[split,dueCard]);
await db.query("select public.settle_invoice($1,$2,'2026-02-01',300)",[split,dueCard]);
await assert.rejects(()=>db.query("select public.settle_invoice($1,$2,'2026-02-01',1)",[split,dueCard]));
assert.equal(Number((await db.query('select allocated_amount_cents from public.transactions where id=$1',[split])).rows[0].allocated_amount_cents),500);
const unrelated=(await db.query("insert into public.transactions(account_id,occurred_on,description,amount_cents,kind,category) values ($1,'2026-01-21','Compra',-500,'expense','Casa') returning id",[account])).rows[0].id;
await assert.rejects(()=>db.query("select public.settle_invoice($1,$2,'2026-02-01',1)",[unrelated,dueCard]));
assert.equal(Number((await db.query('select sum(amount_cents) as paid from public.invoice_payments')).rows[0].paid),3834);
await db.query("update public.transactions set amount_cents=-1 where id=$1",[payment1]);
assert.equal(Number((await db.query('select amount_cents from public.transactions where id=$1',[payment1])).rows[0].amount_cents),-1000);
const result=(await db.query("select public.monthly_dashboard('2026-01-01') as value")).rows[0].value;
assert.equal(result.payments.length,4);
await db.query("insert into public.transactions(card_id,occurred_on,invoice_month,description,amount_cents,kind,category) values ($1,'2025-12-31','2026-01-01','Compra anterior',-500,'expense','Casa')",[card]);
const invoiceRows=(await db.query("select public.monthly_dashboard('2026-01-01') as value")).rows[0].value.invoice_rows;
assert.ok(invoiceRows.some(r=>r.description==='Compra anterior'));
const recurrence={description:'Salário',amount:500000,kind:'income',category:'Trabalho',startMonth:'2026-01-01',day:31};
const rule=(await db.query('select public.save_recurrence($1::jsonb,null) as id',[JSON.stringify(recurrence)])).rows[0].id;
await db.query("insert into public.transactions(account_id,occurred_on,description,amount_cents,kind,category,source,recurring_rule_id) values ($1,'2026-01-31','Salário',500000,'income','Trabalho','recurring',$2)",[account,rule]);
await db.query("select public.save_recurrence($1::jsonb,'2026-02-01')",[JSON.stringify({...recurrence,id:rule,amount:550000})]);
assert.equal(Number((await db.query("select amount_cents from public.transactions where recurring_rule_id=$1",[rule])).rows[0].amount_cents),500000);
assert.equal((await db.query('select count(*)::int as n from public.recurring_rules')).rows[0].n,2);
const subscription={description:'Streaming',amount:-4490,kind:'expense',category:'Assinaturas',startMonth:'2026-01-01',day:28,cardId:card};
const subscriptionRule=(await db.query('select public.save_recurrence($1::jsonb,null) as id',[JSON.stringify(subscription)])).rows[0].id;
assert.equal((await db.query('select card_id from public.recurring_rules where id=$1',[subscriptionRule])).rows[0].card_id,card);
await db.query("select public.save_recurrence($1::jsonb,'2026-03-01')",[JSON.stringify({...subscription,id:subscriptionRule,amount:-5490})]);
assert.deepEqual((await db.query("select card_id,amount_cents from public.recurring_rules where description='Streaming' order by starts_on")).rows.map(r=>[r.card_id,Number(r.amount_cents)]),[[card,-4490],[card,-5490]]);
const laterRule=(await db.query("select id from public.recurring_rules where description='Streaming' and starts_on='2026-03-01'")).rows[0].id;
await db.query("select public.save_recurrence($1::jsonb,'2026-03-01')",[JSON.stringify({...subscription,id:laterRule,startMonth:'2026-03-01',cardId:null})]);
assert.equal((await db.query('select card_id from public.recurring_rules where id=$1',[laterRule])).rows[0].card_id,null);
await assert.rejects(db.query('select public.save_recurrence($1::jsonb,null)',[JSON.stringify({...recurrence,cardId:card})]),/Income cannot be charged on a card/);
// Turning on "lançar sozinho" alone keeps the rule (no split by month); card charges never take it.
const salaryRule=(await db.query("select id,starts_on from public.recurring_rules where description='Salário' and ends_on is null")).rows[0];
const salaryNow={...recurrence,amount:550000,startMonth:'2026-02-01',id:salaryRule.id,autoRecord:true};
assert.equal((await db.query("select public.save_recurrence($1::jsonb,'2026-06-01') as id",[JSON.stringify(salaryNow)])).rows[0].id,salaryRule.id);
assert.equal((await db.query('select auto_record from public.recurring_rules where id=$1',[salaryRule.id])).rows[0].auto_record,true);
assert.equal((await db.query("select count(*)::int as n from public.recurring_rules where description='Salário'")).rows[0].n,2);
const cardAuto=(await db.query('select public.save_recurrence($1::jsonb,null) as id',[JSON.stringify({...subscription,description:'Revista',autoRecord:true})])).rows[0].id;
assert.equal((await db.query('select auto_record from public.recurring_rules where id=$1',[cardAuto])).rows[0].auto_record,false);
await db.query('delete from public.recurring_rules where id=$1',[cardAuto]);
const sameId={...payload,fileHash:'b'.repeat(64)};
const duplicate=(await db.query('select public.import_transactions($1::jsonb) as result',[JSON.stringify(sameId)])).rows[0].result;
assert.equal(duplicate.skipped,1);
await db.query("insert into public.monthly_budgets(month, amount_cents) values ('2026-01-01',320000)");
const goal = (await db.query("insert into public.savings_goals(name,target_cents) values ('Viagem',90000) returning id")).rows[0].id;
await db.query("insert into public.goal_contributions(goal_id,amount_cents,contributed_on) values ($1,25000,'2026-01-16')",[goal]);
const asset = (await db.query("insert into public.investments(name,value_cents,as_of) values ('Tesouro',200000,'2026-01-10') returning id")).rows[0].id;
await db.query("update public.investments set asset_class='fixed_income', matures_on='2027-01-10', liquidity_days=1 where id=$1", [asset]);
await db.query("insert into public.investment_movements(investment_id, occurred_on, kind, amount_cents) values ($1,'2026-01-15','contribution',1000)", [asset]);
const nixId = '00000000-0000-4000-8000-000000000123';
const nixInstallments = { card, description: 'Compra pelo Nix', category: 'Casa', total: -10000, count: 2, first: '2026-01-01' };
await db.query("select public.confirm_nix_creation($1,'card_installments',$2::jsonb)", [nixId, JSON.stringify(nixInstallments)]);
await db.query("select public.confirm_nix_creation($1,'card_installments',$2::jsonb)", [nixId, JSON.stringify(nixInstallments)]);
assert.equal((await db.query("select count(*)::int as n from public.transactions where description like 'Compra pelo Nix%'")).rows[0].n, 2);
await assert.rejects(db.query("select public.confirm_nix_creation($1,'card_installments',$2::jsonb)", [nixId, JSON.stringify({ ...nixInstallments, count: 3 })]));
await db.query("delete from public.transactions where description like 'Compra pelo Nix%'");
await db.query("update public.investments set value_cents=210000,as_of='2026-01-20' where id=$1",[asset]);
await db.query("update public.investments set value_cents=212000 where id=$1",[asset]);
const planning=(await db.query("select public.nitido_planning('2026-01-01') as value")).rows[0].value;
assert.equal(planning.budget,320000);
assert.deepEqual(planning.targets,[{id:goal,name:'Viagem',amount:90000,saved:25000}]);
assert.deepEqual(planning.valuations,[{date:'2026-01-10',value:200000},{date:'2026-01-20',value:212000}]);
const expenseDays=(await db.query("select public.nitido_expense_days('2026-01-01','2026-02-01') as value")).rows[0].value;
assert.ok(expenseDays.some(row=>row.category==='Casa' && row.amount>0));
await db.query("select public.save_card($1,'Cartão adicional','Conta',15,8)", [linkedCards[1].id]);
assert.deepEqual(
  (await db.query("select due_day, closing_day from public.cards where id=$1", [linkedCards[1].id])).rows[0],
  { due_day: 15, closing_day: 8 },
);
await db.query("update public.cards set design='prime' where id=$1", [linkedCards[1].id]);
assert.equal((await db.query("select design from public.cards where id=$1", [linkedCards[1].id])).rows[0].design, 'prime');
await assert.rejects(() => db.query("update public.cards set design='<script>' where id=$1", [linkedCards[1].id]));
await db.query("insert into public.card_invoice_dates(card_id,month,closing_on,due_on) values ($1,'2026-02-01','2026-02-06','2026-02-16')", [linkedCards[1].id]);
await assert.rejects(() => db.query("insert into public.card_invoice_dates(card_id,month,closing_on,due_on) values ($1,'2026-03-01','2026-03-20','2026-03-10')", [linkedCards[1].id]));
await assert.rejects(() => db.query("insert into public.card_invoice_dates(card_id,month) values ($1,'2026-04-01')", [linkedCards[1].id]));
// Pluggy: only the Worker (service role) writes connections; the owner can read them.
await assert.rejects(() => db.query("insert into public.pluggy_items(user_id,item_id,connector_name) values ($1,'item-1','Banco Inter')", [owner]));
await db.exec('reset role');
await db.query("insert into public.pluggy_items(user_id,item_id,connector_name) values ($1,'item-1','Banco Inter')", [owner]);
await db.query("insert into public.pluggy_accounts(pluggy_account_id,user_id,item_id,card_id) values ('acc-1',$1,'item-1',$2)", [owner, card]);
await db.query("insert into public.transactions(user_id,card_id,occurred_on,description,amount_cents,kind,category,source,external_id) values ($1,$2,'2026-01-12','Pluggy',-990,'expense','Compras','pluggy','tx-1')", [owner, card]);
await db.exec(`select set_config('request.jwt.claim.sub','${owner}',false); set role authenticated;`);
assert.equal((await db.query("select item_id from public.pluggy_items")).rows[0].item_id, 'item-1');
assert.equal((await db.query("select card_id from public.pluggy_accounts")).rows[0].card_id, card);
await assert.rejects(() => db.query("delete from public.pluggy_items where item_id='item-1' returning item_id").then(({ rows }) => { if (!rows.length) throw new Error('no rows'); }));
await assert.rejects(() => db.query("select * from public.pluggy_events"));
// Own Pluggy app: the browser never reads or writes the credentials, not even its own row.
await assert.rejects(() => db.query("select * from public.pluggy_credentials"));
await assert.rejects(() => db.query("insert into public.pluggy_credentials(user_id,client_id,client_secret,webhook_token_hash) values ($1,'c','s','h')", [owner]));
assert.equal((await db.query("select own_app from public.pluggy_items")).rows[0].own_app, false);
assert.equal((await db.query("select source from public.transactions where external_id='tx-1'")).rows[0].source, 'pluggy');
const thisMonth=(await db.query("select date_trunc('month', now() at time zone 'America/Sao_Paulo')::date::text as m")).rows[0].m;
const runningOnCard=(await db.query("select public.save_recurrence($1::jsonb,null) as id",[JSON.stringify({description:'Academia',amount:-9900,kind:'expense',category:'Saúde',startMonth:'2026-01-01',day:5,cardId:card})])).rows[0].id;
const futureOnCard=(await db.query("select public.save_recurrence($1::jsonb,null) as id",[JSON.stringify({description:'Curso',amount:-20000,kind:'expense',category:'Educação',startMonth:'2099-01-01',day:5,cardId:card})])).rows[0].id;
await db.query("insert into public.transactions(card_id,occurred_on,invoice_month,description,amount_cents,kind,category,source,recurring_rule_id) values ($1,'2026-01-05','2026-01-01','Academia',-9900,'expense','Saúde','recurring',$2)",[card,runningOnCard]);
const windowDashboard=(await db.query("select public.monthly_dashboard('2026-03-01') as value")).rows[0].value;
assert.ok(windowDashboard.recurring_rows.some(r=>r.recurring_rule_id===runningOnCard && r.occurred_on==='2026-01-05'));
assert.ok(windowDashboard.rules.some(r=>r.description==='Streaming' && r.ends_on==='2026-02-28'));
await db.query("update public.cards set archived=true where id=$1", [card]);
const academia=(await db.query("select starts_on::text,ends_on::text,card_id from public.recurring_rules where description='Academia' order by starts_on")).rows;
assert.deepEqual(academia.map(r=>[r.starts_on,r.card_id]),[['2026-01-01',card],[thisMonth,null]]);
assert.equal(academia[0].ends_on,(await db.query("select ($1::date - 1)::text as d",[thisMonth])).rows[0].d);
assert.equal((await db.query('select card_id from public.recurring_rules where id=$1',[futureOnCard])).rows[0].card_id,null);
const archivedDashboard = (await db.query("select public.monthly_dashboard('2026-01-01') as value")).rows[0].value;
assert.equal(archivedDashboard.cards.find(item => item.id === card)?.archived, true);
assert.equal(archivedDashboard.cards.find(item => item.id === dueCard)?.archived, false);
assert.ok(archivedDashboard.invoice_rows.some(item => item.card_id === card));
assert.ok(archivedDashboard.invoices.some(item => item.card_id === card));
// Category rules: a correction is learned and fixes the other automatic rows with that description.
for (const sample of ['  PADARIA SÃO JOÃO 0231*12/03 ', 'Açaí do Zé', 'UBER *TRIP 2311']) {
  const sqlKey = (await db.query('select public.description_key($1) as k', [sample])).rows[0].k;
  assert.equal(sqlKey, descriptionKey(sample));
}
const learnRow = async (description, category) => (await db.query(
  "insert into public.transactions(account_id,occurred_on,description,amount_cents,kind,category) values ($1,'2026-03-02',$2,-1500,'expense',$3) returning id",
  [account, description, category],
)).rows[0].id;
const uberA = await learnRow('UBER *TRIP 2311', 'Sem categoria');
const uberB = await learnRow('UBER *TRIP 9876', 'Sem categoria');
const uberMine = await learnRow('Uber trip', 'Lazer');
const pix = await learnRow('PIX ENVIADO', 'Sem categoria');
await db.query("update public.transactions set category='Transporte' where id=$1", [uberA]);
const categoryOf = async (id) => (await db.query('select category, category_source from public.transactions where id=$1', [id])).rows[0];
assert.deepEqual(await categoryOf(uberA), { category: 'Transporte', category_source: null });
assert.deepEqual(await categoryOf(uberB), { category: 'Transporte', category_source: 'rule' });
assert.deepEqual(await categoryOf(uberMine), { category: 'Lazer', category_source: null });
await db.query("update public.transactions set category='Presentes' where id=$1", [pix]);
assert.deepEqual((await db.query('select description_key, category from public.category_rules')).rows, [{ description_key: 'uber trip', category: 'Transporte' }]);
await db.query("update public.transactions set category='Mobilidade' where id=$1", [uberB]);
assert.equal((await db.query("select category from public.category_rules where description_key='uber trip'")).rows[0].category, 'Mobilidade');
// Push: each device writes its own subscription and preferences; the Worker owns the rest.
const p256dh = 'B' + 'A'.repeat(86);
const endpoint = 'https://fcm.googleapis.com/fcm/send/aparelho-1';
await db.query("insert into public.push_subscriptions(endpoint,p256dh,auth,preferences) values ($1,$2,'AAAAAAAAAAAAAAAAAAAAAA','{\"billDue\":false}')", [endpoint, p256dh]);
await db.query("insert into public.push_subscriptions(endpoint,p256dh,auth) values ($1,$2,'AAAAAAAAAAAAAAAAAAAAAA') on conflict (endpoint) do update set endpoint=excluded.endpoint, preferences='{\"budget\":false}'", [endpoint, p256dh]);
assert.deepEqual((await db.query('select user_id, preferences from public.push_subscriptions')).rows, [{ user_id: owner, preferences: { budget: false } }]);
await assert.rejects(() => db.query("update public.push_subscriptions set last_sent_at=now()"));
await assert.rejects(() => db.query("insert into public.push_subscriptions(endpoint,p256dh,auth) values ('http://inseguro.example/x',$1,'AAAAAAAAAAAAAAAAAAAAAA')", [p256dh]));
await assert.rejects(() => db.query("insert into public.push_subscriptions(endpoint,p256dh,auth) values ('https://fcm.googleapis.com/x','curta','AAAAAAAAAAAAAAAAAAAAAA')"));
await assert.rejects(() => db.query("select * from public.notification_log"));
await assert.rejects(() => db.query("select * from public.notification_spending('2026-03-01', array[$1::uuid])", [owner]));
await db.query("insert into public.category_budgets(category,amount_cents) values ('Transporte',20000)");
await assert.rejects(() => db.query("insert into public.category_budgets(category,amount_cents) values ('Lazer',0)"));
await assert.rejects(() => db.query("select public.monthly_summary_inputs('2026-03-01')"));
// Open Finance balances are written only by the Worker.
await assert.rejects(() => db.query("update public.pluggy_accounts set balance_cents=1"));
// Subscriptions: charges grouped by description for the owner only; decisions per merchant.
const grouped = (await db.query("select public.subscription_charges('2026-01-01') as v")).rows[0].v;
const uberGroup = grouped.find((group) => /^uber/i.test(group.description));
assert.equal(uberGroup.charges.length, 3);
assert.ok(!grouped.some((group) => group.description === 'Parcelas'));
await db.query("insert into public.subscription_decisions(merchant_key,status) values ('uber trip','ignored')");
await assert.rejects(() => db.query("insert into public.subscription_decisions(merchant_key,status) values ('netflix','talvez')"));
await db.query("insert into public.subscription_decisions(merchant_key,status) values ('cursor','cancelled')");
// Receipts: files only under the owner's folder; rows tied to the owner's entry and gone with it.
const receiptEntry = await learnRow('Farmácia', 'Saúde');
const receiptPath = `${owner}/${receiptEntry}/nota.jpg`;
await db.query("insert into storage.objects(bucket_id,name) values ('receipts',$1)", [receiptPath]);
await assert.rejects(() => db.query("insert into storage.objects(bucket_id,name) values ('receipts','00000000-0000-0000-0000-000000000002/x.jpg')"));
await db.query("insert into public.receipts(transaction_id,path,thumb_path,name,content_type,size_bytes) values ($1,$2,$3,'nota.jpg','image/jpeg',120000)", [receiptEntry, receiptPath, receiptPath.replace('.jpg', '-miniatura.jpg')]);
await assert.rejects(() => db.query("insert into public.receipts(transaction_id,path,name,content_type,size_bytes) values ($1,'outro/x.jpg','x.jpg','image/jpeg',1)", [receiptEntry]));
await assert.rejects(() => db.query("insert into public.receipts(transaction_id,path,name,content_type,size_bytes) values ($1,$2,'x.exe','application/x-msdownload',1)", [receiptEntry, `${owner}/x.exe`]));
await assert.rejects(() => db.query("update public.receipts set name='renomeado'"));
assert.equal((await db.query('select count(*)::int as n from public.receipts')).rows[0].n, 1);
await db.query('delete from public.transactions where id=$1', [receiptEntry]);
assert.equal((await db.query('select count(*)::int as n from public.receipts')).rows[0].n, 0);
// Tags: lower case, trimmed, up to 10; the owner can set them on insert and update.
const tagged = (await db.query("insert into public.transactions(account_id,occurred_on,description,amount_cents,kind,category,tags) values ($1,'2026-04-05','Hotel',-85000,'expense','Lazer','{viagem rio}') returning id", [account])).rows[0].id;
await db.query("update public.transactions set tags='{viagem rio,hotel}' where id=$1", [tagged]);
assert.deepEqual((await db.query("select id from public.transactions where tags @> '{hotel}'")).rows.map((row) => row.id), [tagged]);
await assert.rejects(() => db.query("update public.transactions set tags='{Maiúscula}' where id=$1", [tagged]));
await assert.rejects(() => db.query("update public.transactions set tags='{\" espaço\"}' where id=$1", [tagged]));
await assert.rejects(() => db.query("update public.transactions set tags=$2 where id=$1", [tagged, Array.from({ length: 11 }, (_, i) => `t${i}`)]));
assert.deepEqual((await db.query("select tags from public.transactions where description='Avulsa'")).rows[0].tags, []);
await db.exec('reset role');
// The Worker (service role, no RLS) sums the month's confirmed spending per category.
const spending = (await db.query("select category, spent from public.notification_spending('2026-03-01', array[$1::uuid]) order by category", [owner])).rows;
assert.ok(spending.some((row) => row.category === 'Mobilidade' && Number(row.spent) === 1500));
await db.query("insert into public.notification_log(user_id,kind,ref) values ($1,'bill_due','luz')", [owner]);
await assert.rejects(() => db.query("insert into public.notification_log(user_id,kind,ref) values ($1,'bill_due','luz')", [owner]));
// Monthly summary: the Worker reads the month's totals and writes the summary; the owner reads and dismisses.
await db.query("insert into public.monthly_goals(user_id,month,amount_cents) values ($1,'2026-03-01',1000)", [owner]);
const [inputs] = (await db.query("select public.monthly_summary_inputs('2026-03-01', array[$1::uuid]) as v", [owner])).rows[0].v;
assert.equal(inputs.user_id, owner);
assert.equal(Number(inputs.expenses), 6000);
assert.equal(Number(inputs.goal), 1000);
assert.ok(inputs.categories.some((row) => row.category === 'Transporte' && Number(row.amount) === 1500));
assert.equal(Number(inputs.largest.amount), 1500);
await db.query("insert into public.monthly_summaries(user_id,month,numbers,text) values ($1,'2026-03-01','{\"balance\":-6000}','Mês de ajustes.')", [owner]);
assert.deepEqual((await db.query("select public.monthly_summary_inputs('2026-03-01', null) as v")).rows[0].v, []);
await db.exec(`select set_config('request.jwt.claim.sub','${owner}',false); set role authenticated;`);
assert.equal((await db.query("select text from public.monthly_summaries")).rows[0].text, 'Mês de ajustes.');
await db.query("update public.monthly_summaries set dismissed_at=now() where month='2026-03-01'");
await assert.rejects(() => db.query("update public.monthly_summaries set text='Inventado.'"));
await assert.rejects(() => db.query("insert into public.monthly_summaries(user_id,month,numbers,text) values ($1,'2026-04-01','{}','x')", [owner]));
await db.exec('reset role');
const other='00000000-0000-0000-0000-000000000002';
await db.query('insert into auth.users(id) values ($1)',[other]);
await db.exec(`select set_config('request.jwt.claim.sub','${other}',false); set role authenticated;`);
assert.equal((await db.query('select * from public.transactions')).rows.length,0);
assert.equal((await db.query('select * from public.category_rules')).rows.length,0);
assert.equal((await db.query('select * from public.push_subscriptions')).rows.length,0);
assert.equal((await db.query('select * from public.category_budgets')).rows.length,0);
assert.equal((await db.query('select * from public.monthly_summaries')).rows.length,0);
assert.equal((await db.query('select * from public.subscription_decisions')).rows.length,0);
assert.equal((await db.query("select * from storage.objects where bucket_id='receipts'")).rows.length,0);
assert.deepEqual((await db.query("select public.subscription_charges('2026-01-01') as v")).rows[0].v, []);
assert.deepEqual((await db.query('update public.push_subscriptions set preferences=$1 returning id', ['{}'])).rows, []);
const otherPlanning=(await db.query("select public.nitido_planning('2026-01-01') as value")).rows[0].value;
assert.deepEqual(otherPlanning,{budget:0,targets:[],valuations:[]});
assert.deepEqual((await db.query("select id from public.investment_movements")).rows, []);
assert.deepEqual((await db.query("select proposal_id from public.nix_confirmed_creations")).rows, []);
await assert.rejects(db.query("insert into public.investment_movements(investment_id, occurred_on, kind, amount_cents) values ($1,'2026-01-15','contribution',1000)", [asset]));
assert.deepEqual((await db.query("select public.nitido_expense_days('2026-01-01','2026-02-01') as value")).rows[0].value,[]);
await assert.rejects(()=>db.query("insert into public.goal_contributions(goal_id,amount_cents,contributed_on) values ($1,1,'2026-01-16')",[goal]));
await assert.rejects(()=>db.query("select public.settle_invoice($1,$2,'2026-01-01',1)",[payment1,card]));
await assert.rejects(() => db.query("select public.save_card($1,'Cartão de outro usuário','Conta',null)", [linkedCards[0].id]));
await assert.rejects(() => db.query("insert into public.cards(name,account_id) values ('Banco de outro usuário',$1)", [account]));
assert.deepEqual((await db.query("update public.cards set archived=true where id=$1 returning id", [dueCard])).rows, []);
assert.equal((await db.query("select * from public.card_invoice_dates")).rows.length, 0);
assert.equal((await db.query("select * from public.pluggy_items")).rows.length, 0);
assert.equal((await db.query("select * from public.pluggy_accounts")).rows.length, 0);
assert.deepEqual((await db.query("update public.cards set design='black' where id=$1 returning id", [linkedCards[1].id])).rows, []);
await assert.rejects(() => db.query("insert into public.card_invoice_dates(card_id,month,due_on) values ($1,'2026-05-01','2026-05-10')", [linkedCards[1].id]));
await assert.rejects(() => db.query("select * from public.ai_usage"));
await assert.rejects(() => db.query("select public.consume_ai_quota($1,'2026-01-01',2)", [owner]));
await db.exec('reset role; set role service_role;');
const quota = async (day) => (await db.query("select public.consume_ai_quota($1,$2,2) as ok", [owner, day])).rows[0].ok;
assert.deepEqual([await quota('2026-01-01'), await quota('2026-01-01'), await quota('2026-01-01')], [true, true, false]);
assert.equal(await quota('2026-01-02'), true);
assert.equal(await quota('2026-01-20'), true);
await db.exec("reset role;"); // the simulated service_role has no BYPASSRLS
assert.equal((await db.query("select count(*)::int as n from public.ai_usage")).rows[0].n, 1);
console.log('Migration, card links, owner isolation, installment, import, and settlement invariants passed.');
await db.close();
