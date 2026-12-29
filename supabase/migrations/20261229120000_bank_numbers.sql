-- Números certos a partir do que o banco manda (Open Finance):
-- 1. Mês da fatura: o dia de fechamento vem vazio no Open Finance. É deduzido (faturas oficiais, pagamentos
--    ou estimativa) e as compras são movidas para o mês certo, guardando o valor anterior em data_fixes.
-- 2. Fatura paga e conta fixa são reconhecidas nos lançamentos do banco (bank_matches), com desfazer.
-- 3. A conexão guarda quando o banco mandou o dado e o que ficou de fora.
-- Nada é recalculado ao aplicar: os dados mudam só quando o Worker sincroniza (ou o usuário edita o cartão).

alter table public.cards
  add column closing_day_source text check (closing_day_source in ('bank', 'bills', 'payments', 'estimate', 'user')),
  add column bills_read_at timestamptz;
alter table public.transactions
  add column bill_id text,
  -- null: pelo dia de fechamento; 'bill': pela fatura oficial; 'user': escolhido pelo usuário.
  add column invoice_month_source text check (invoice_month_source in ('bill', 'user'));
alter table public.recurring_rules add column match_key text;
alter table public.pluggy_items
  add column bank_updated_at timestamptz,
  add column execution_status text,
  add column stale_products text[] not null default '{}';

-- Valor anterior de toda correção automática em massa. Sem política: só o servidor e o painel leem.
create table public.data_fixes (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  fix text not null,
  row_id uuid not null,
  old jsonb not null,
  new jsonb not null,
  created_at timestamptz not null default now()
);
create index data_fixes_row on public.data_fixes (user_id, fix, row_id);
alter table public.data_fixes enable row level security;
revoke all on public.data_fixes from public, anon, authenticated;
grant select, insert, delete on public.data_fixes to service_role;

-- Uma linha por correção e registro: fica o primeiro valor (o que a volta atrás restaura) e o último novo.
create function public.keep_first_fix() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.data_fixes f set new = new.new where f.user_id = new.user_id and f.fix = new.fix and f.row_id = new.row_id;
  if found then return null; end if;
  return new;
end $$;
create trigger data_fixes_keep_first before insert on public.data_fixes
  for each row execute function public.keep_first_fix();

-- Datas como em src/date.ts (mantenha as duas em sincronia).
create function public.day_in_month(p_month date, p_day int) returns date
language sql immutable set search_path = '' as $$
  select date_trunc('month', p_month::timestamp)::date
    + least(p_day, extract(day from date_trunc('month', p_month::timestamp) + interval '1 month - 1 day')::int) - 1
$$;

-- p_day: o dia da compra, quando difere do dia da data (parcela levada ao fim de um mês curto).
create function public.invoice_month_of(p_date date, p_closing int, p_due int, p_day int default null) returns date
language sql immutable set search_path = '' as $$
  select case when p_closing is null or p_due is null then null else
    (date_trunc('month', p_date::timestamp) + make_interval(months =>
      (case when p_closing < p_due then 0 else 1 end)
      + (case when coalesce(p_day, extract(day from p_date)::int) > p_closing then 1 else 0 end)))::date
  end
$$;

create function public.invoice_closing_date(p_month date, p_closing int, p_due int) returns date
language sql immutable set search_path = '' as $$
  select public.day_in_month(
    case when p_closing >= p_due then (p_month - interval '1 month')::date else p_month end, p_closing)
$$;

-- Fatura com pagamento não se mexe; fatura já fechada só com p_history.
create function public.invoice_month_locked(p_user uuid, p_card uuid, p_month date, p_closing int, p_due int, p_history boolean)
returns boolean language sql stable set search_path = '' as $$
  select (not p_history and public.invoice_closing_date(p_month, p_closing, p_due) < (now() at time zone 'America/Sao_Paulo')::date)
    or exists (select 1 from public.invoices i join public.invoice_payments p on p.invoice_id = i.id
      where i.user_id = p_user and i.card_id = p_card and i.month = p_month)
$$;

/*
 * Mês da fatura de uma compra pelo dia de fechamento. Parcela: mês de uma parcela irmã mais a diferença de número,
 * para ficar uma por fatura. A irmã de referência é a que não pode andar (fatura oficial, paga ou fechada); sem
 * ela, a de menor número que chegou, pelo dia da compra (a levada ao fim de um mês curto perde o dia na data).
 */
create function public.purchase_month(p_tx public.transactions, p_closing int, p_due int, p_history boolean) returns date
language sql stable set search_path = '' as $$
  with family as (
    select s.installment_number as n, s.occurred_on, s.invoice_month, s.invoice_month_source as origin
    from public.transactions s
    where p_tx.installment_count > 1 and s.user_id = p_tx.user_id and s.card_id = p_tx.card_id
      and s.description = p_tx.description and s.installment_count = p_tx.installment_count
      and date_trunc('month', s.occurred_on::timestamp)
        = date_trunc('month', p_tx.occurred_on::timestamp) - make_interval(months => p_tx.installment_number - s.installment_number)
      and (extract(day from s.occurred_on) = extract(day from p_tx.occurred_on)
        or (p_tx.occurred_on = public.day_in_month(p_tx.occurred_on, 31) and extract(day from s.occurred_on) > extract(day from p_tx.occurred_on))
        or (s.occurred_on = public.day_in_month(s.occurred_on, 31) and extract(day from p_tx.occurred_on) > extract(day from s.occurred_on)))
  )
  select coalesce(
    (select (f.invoice_month + make_interval(months => p_tx.installment_number - f.n))::date from family f
     where f.invoice_month is not null and f.origin is distinct from 'user'
       and (f.origin = 'bill' or public.invoice_month_locked(p_tx.user_id, p_tx.card_id, f.invoice_month, p_closing, p_due, p_history))
     order by (f.origin is distinct from 'bill'), f.n limit 1),
    (select (public.invoice_month_of(f.occurred_on, p_closing, p_due,
        (select max(extract(day from occurred_on))::int from family)) + make_interval(months => p_tx.installment_number - f.n))::date
     from family f order by f.n limit 1),
    public.invoice_month_of(p_tx.occurred_on, p_closing, p_due))
$$;

/*
 * Compras do cartão no mês certo pelo dia de fechamento. Não toca no que veio de fatura oficial ou do usuário.
 * Compra que já tem mês não sai de fatura com pagamento nem entra nela; e fatura já fechada só muda com
 * p_history (o dia anterior era palpite, ou foi o usuário quem informou o dia).
 */
create function public.recompute_invoice_months(p_card uuid, p_history boolean default false) returns int
language plpgsql security definer set search_path = '' as $$
declare c public.cards%rowtype; moved int;
begin
  select * into c from public.cards where id = p_card;
  if c.closing_day is null or c.due_day is null then return 0; end if;
  with target as (
    select t.id, t.invoice_month, public.purchase_month(t, c.closing_day, c.due_day, p_history) as month
    from public.transactions t
    where t.user_id = c.user_id and t.card_id = c.id and t.invoice_month_source is null
      and (t.source = 'pluggy' or t.invoice_month is null)
    for update of t
  ), old as (
    select * from target x
    where x.invoice_month is distinct from x.month and (x.invoice_month is null
      or not (public.invoice_month_locked(c.user_id, c.id, x.invoice_month, c.closing_day, c.due_day, p_history)
        or public.invoice_month_locked(c.user_id, c.id, x.month, c.closing_day, c.due_day, p_history)))
  ), changed as (
    update public.transactions t set invoice_month = old.month
    from old where t.id = old.id
    returning t.id, old.invoice_month as before, t.invoice_month as after
  ), noted as (
    insert into public.data_fixes (user_id, fix, row_id, old, new)
    select c.user_id, 'invoice_month', id, jsonb_build_object('invoice_month', before), jsonb_build_object('invoice_month', after)
    from changed
  )
  select count(*) into moved from changed;
  return moved;
end $$;

-- O usuário digitou o dia: não é mais sobrescrito pela dedução.
create function public.card_closing_day_by_user() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if auth.uid() is not null and pg_trigger_depth() = 1 then
    if tg_op = 'INSERT' or new.closing_day is distinct from old.closing_day then
      new.closing_day_source := case when new.closing_day is not null then 'user' end;
    end if;
  end if;
  return new;
end $$;
create trigger cards_closing_day_by_user before insert or update of closing_day on public.cards
  for each row execute function public.card_closing_day_by_user();

-- Quanto se confia no dia de fechamento. Dia sem origem foi digitado antes desta versão: vale como do usuário.
create function public.closing_rank(p_source text, p_day int) returns int
language sql immutable set search_path = '' as $$
  select case when p_day is null then 0 else
    case coalesce(p_source, 'user') when 'user' then 5 when 'bank' then 4 when 'bills' then 3 when 'payments' then 2 else 1 end
  end
$$;

-- Fatura fechada sem pagamento só acompanha quando a origem melhora ou o próprio usuário informa o dia;
-- nunca quando o banco só muda o dia que ele mesmo mandou.
create function public.card_cycle_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.recompute_invoice_months(new.id, new.closing_day is distinct from old.closing_day
    and (coalesce(new.closing_day_source = 'user', false)
      or public.closing_rank(new.closing_day_source, new.closing_day) > public.closing_rank(old.closing_day_source, old.closing_day)));
  return null;
end $$;
create trigger cards_cycle_recompute after update of closing_day, due_day on public.cards
  for each row when (new.closing_day is distinct from old.closing_day or new.due_day is distinct from old.due_day)
  execute function public.card_cycle_changed();

create function public.invoice_month_by_user() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if auth.uid() is not null and pg_trigger_depth() = 1 then new.invoice_month_source := 'user'; end if;
  return new;
end $$;
create trigger transactions_invoice_month_by_user before update of invoice_month on public.transactions
  for each row when (old.invoice_month is not null and new.invoice_month is distinct from old.invoice_month)
  execute function public.invoice_month_by_user();

create function public.confirm_card_closing_day(p_card uuid, p_closing_day int) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  if p_closing_day is null or p_closing_day not between 1 and 31 then raise exception 'Informe um dia entre 1 e 31.'; end if;
  update public.cards set closing_day = p_closing_day, closing_day_source = 'user' where id = p_card and user_id = auth.uid();
  if not found then raise exception 'Cartão não encontrado.'; end if;
end $$;

/*
 * Chamada pelo Worker depois de importar as compras de um cartão. p_bills (faturas oficiais, pode ser vazio):
 * [{"id": "...", "due": "AAAA-MM-DD", "closing": "AAAA-MM-DD" | null, "purchases": ["external_id", ...]}]
 * O dia de fechamento vem, nesta ordem: do usuário; do banco; das faturas oficiais; dos pagamentos de
 * fatura que batem com o total; e, sem nada disso, de uma estimativa (7 dias antes do vencimento).
 */
create function public.set_card_cycle(
  p_user uuid, p_card uuid, p_bank_closing int default null, p_bank_due int default null, p_bills jsonb default '[]'
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c public.cards%rowtype;
  bill jsonb;
  bills jsonb := coalesce(p_bills, '[]');
  bill_month date;
  due int;
  closing int;
  origin text;
  latest_closing date;
  estimate int;
  best_day int;
  best_hits int;
  linked int;
begin
  select * into c from public.cards where id = p_card and user_id = p_user for update;
  if not found then raise exception 'Card not found'; end if;

  for bill in select value from jsonb_array_elements(bills) loop
    update public.transactions set bill_id = bill->>'id'
    where user_id = p_user and card_id = p_card and source = 'pluggy'
      and external_id in (select jsonb_array_elements_text(coalesce(bill->'purchases', '[]')))
      and bill_id is distinct from bill->>'id';
    -- Vencimento adiado para o começo do mês seguinte (dia 30 que cai no fim de semana) continua no mês dele.
    bill_month := date_trunc('month', (bill->>'due')::date
      - case when coalesce(extract(day from (bill->>'due')::date) < c.due_day - 20, false) then 10 else 0 end)::date;
    with old as (
      select id, invoice_month from public.transactions
      where user_id = p_user and card_id = p_card and bill_id = bill->>'id'
        and invoice_month_source is distinct from 'user'
        and (invoice_month is distinct from bill_month or invoice_month_source is distinct from 'bill')
      for update
    ), changed as (
      update public.transactions t set invoice_month = bill_month, invoice_month_source = 'bill'
      from old where t.id = old.id
      returning t.id, old.invoice_month as before
    )
    insert into public.data_fixes (user_id, fix, row_id, old, new)
    select p_user, 'invoice_month', id, jsonb_build_object('invoice_month', before), jsonb_build_object('invoice_month', bill_month)
    from changed where before is distinct from bill_month;
  end loop;

  due := coalesce(c.due_day, p_bank_due,
    (select extract(day from max((value->>'due')::date))::int from jsonb_array_elements(bills)));
  closing := c.closing_day;
  origin := c.closing_day_source;

  -- Um dia sem origem foi digitado antes desta versão: vale como do usuário.
  if origin = 'user' or (origin is null and closing is not null) then
    null;
  elsif p_bank_closing is not null then
    closing := p_bank_closing;
    origin := 'bank';
  else
    select (value->>'closing')::date into latest_closing from jsonb_array_elements(bills)
    where value->>'closing' is not null order by (value->>'due')::date desc limit 1;
    if latest_closing is not null then
      closing := extract(day from latest_closing);
      origin := 'bills';
    elsif due is not null then
      estimate := case when due > 7 then due - 7 else due + 23 end;
      -- Dia que mais põe as compras na fatura oficial em que o banco as colocou.
      select d, count(*) filter (where public.invoice_month_of(t.occurred_on, d, due) = t.invoice_month), count(*)
      into best_day, best_hits, linked
      from generate_series(1, 31) as d
      join public.transactions t on t.user_id = p_user and t.card_id = p_card and t.invoice_month_source = 'bill'
      group by d
      order by 2 desc, least(abs(d - estimate), 31 - abs(d - estimate)), d
      limit 1;
      if linked >= 5 and best_hits >= 0.9 * linked then
        closing := best_day;
        origin := 'bills';
      elsif origin is distinct from 'bills' then
        -- Dia cujo total de fatura bate com pagamentos de fatura feitos pela conta (ao menos 2 meses).
        with purchases as (
          select occurred_on, amount_cents from public.transactions
          where user_id = p_user and card_id = p_card and status <> 'review' and kind in ('expense', 'refund')
            and occurred_on >= current_date - 400
        ), totals as (
          select d, public.invoice_month_of(p.occurred_on, d, due) as month, -sum(p.amount_cents) as total
          from generate_series(1, 31) as d cross join purchases p
          group by 1, 2
        ), payments as (
          select id, occurred_on, -amount_cents as cents from public.transactions
          where user_id = p_user and account_id is not null and kind = 'card_payment' and status = 'confirmed'
            and amount_cents < 0 and occurred_on >= current_date - 400
        ), fits as (
          select t.d, count(distinct t.month) as months, count(distinct p.id) as paid
          from totals t join payments p on abs(t.total - p.cents) <= 1
            and p.occurred_on >= public.invoice_closing_date(t.month, t.d, due)
            and p.occurred_on <= public.day_in_month(t.month, due) + 10
          group by t.d
        )
        select d into best_day from fits where months >= 2 and paid >= 2
        order by least(months, paid) desc, least(abs(d - estimate), 31 - abs(d - estimate)), d
        limit 1;
        if best_day is not null then
          closing := best_day;
          origin := 'payments';
        elsif closing is null then
          closing := estimate;
          origin := 'estimate';
        end if;
      end if;
    end if;
  end if;

  -- O banco deixar de mandar o dia uma vez não troca um dia melhor por um pior.
  if public.closing_rank(origin, closing) < public.closing_rank(c.closing_day_source, c.closing_day) then
    closing := c.closing_day;
    origin := c.closing_day_source;
  end if;

  update public.cards set due_day = due, closing_day = closing, closing_day_source = origin,
    bills_read_at = case when jsonb_array_length(bills) > 0 then now() else bills_read_at end
  where id = p_card;
  perform public.recompute_invoice_months(p_card);
  return jsonb_build_object('closing_day', closing, 'source', origin);
end $$;

-- Lançamento do banco reconhecido como pagamento de fatura ou como a conta fixa do mês.
create table public.bank_matches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('invoice_payment', 'recurrence')),
  status text not null check (status in ('applied', 'suggested', 'rejected')),
  transaction_id uuid not null,
  card_id uuid,
  recurring_rule_id uuid,
  month date not null check (month = date_trunc('month', month)::date),
  -- Qual regra casou (BankMatchReason) e quando o usuário disse que está certo.
  reason text not null check (reason in ('learned', 'name', 'amount', 'total', 'near')),
  confirmed_at timestamptz,
  -- O necessário para desfazer.
  detail jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((kind = 'invoice_payment' and card_id is not null and recurring_rule_id is null)
    or (kind = 'recurrence' and recurring_rule_id is not null and card_id is null)),
  foreign key (user_id, transaction_id) references public.transactions (user_id, id) on delete cascade,
  foreign key (user_id, card_id) references public.cards (user_id, id) on delete cascade,
  foreign key (user_id, recurring_rule_id) references public.recurring_rules (user_id, id) on delete cascade
);
create unique index bank_matches_pair on public.bank_matches (user_id, transaction_id, (coalesce(card_id, recurring_rule_id)), month);
create index bank_matches_status on public.bank_matches (user_id, status);
alter table public.bank_matches enable row level security;
create policy owner_read on public.bank_matches for select to authenticated using ((select auth.uid()) = user_id);
revoke all on public.bank_matches from public, anon, authenticated;
grant select on public.bank_matches to authenticated;
grant select, insert, update, delete on public.bank_matches to service_role;

-- Descrições que dizem como se pagou, não quem recebeu (a mesma lista de learn_category).
create function public.generic_key(p_key text) returns boolean
language sql immutable set search_path = '' as $$
  select length(p_key) < 3 or p_key = any (array['pix', 'pix enviado', 'pix recebido', 'pix qr code', 'transferencia',
    'transferencia enviada', 'transferencia recebida', 'ted', 'doc', 'compra', 'compras', 'pagamento', 'debito', 'credito',
    'saque', 'lancamento', 'deposito'])
$$;

-- Palavras que dizem quem é, não como se pagou.
create function public.shares_words(a text, b text) returns boolean
language sql immutable set search_path = '' as $$
  select exists (
    select 1 from unnest(string_to_array(public.description_key(a), ' ')) as word
    where length(word) >= 4
      and word <> all (array['pagamento', 'pagto', 'enviado', 'enviada', 'recebido', 'recebida', 'boleto', 'conta',
        'transferencia', 'compra', 'debito', 'credito', 'fatura', 'banco', 'para', 'ltda', 'mensal', 'parcela',
        'automatico', 'code', 'cartao', 'deposito', 'saque', 'lancamento', 'compras', 'pagamentos'])
      and word = any (string_to_array(public.description_key(b), ' '))
  )
$$;

create function public.apply_bank_match(p_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  m public.bank_matches%rowtype;
  tx public.transactions%rowtype;
  rule public.recurring_rules%rowtype;
  other public.transactions%rowtype;
  invoice uuid;
  total bigint;
  paid bigint;
  used bigint;
  amount bigint;
  payment uuid;
  moved uuid[] := '{}';
  info jsonb := '{}';
begin
  select * into m from public.bank_matches where id = p_id for update;
  if not found or m.status = 'applied' then return false; end if;
  select * into tx from public.transactions where id = m.transaction_id and user_id = m.user_id for update;
  if not found or tx.status <> 'confirmed' then return false; end if;

  if m.kind = 'invoice_payment' then
    if tx.account_id is null or tx.amount_cents >= 0 then return false; end if;
    select coalesce(-sum(amount_cents), 0) into total from public.transactions
    where user_id = m.user_id and card_id = m.card_id and coalesce(invoice_month, date_trunc('month', occurred_on)::date) = m.month
      and status <> 'review' and kind in ('expense', 'refund');
    if total <= 0 then return false; end if;
    insert into public.invoices (user_id, card_id, month, amount_cents) values (m.user_id, m.card_id, m.month, total)
    on conflict (user_id, card_id, month) do update set amount_cents = excluded.amount_cents
    returning id into invoice;
    select coalesce(sum(amount_cents), 0) into paid from public.invoice_payments where user_id = m.user_id and invoice_id = invoice;
    select coalesce(sum(amount_cents), 0) into used from public.invoice_payments where user_id = m.user_id and transaction_id = tx.id;
    amount := least(-tx.amount_cents - used, total - paid);
    if amount <= 0 then return false; end if;
    insert into public.invoice_payments (user_id, invoice_id, transaction_id, amount_cents, paid_on)
    values (m.user_id, invoice, tx.id, amount, tx.occurred_on) returning id into payment;
    update public.transactions set kind = 'card_payment', allocated_amount_cents = used + amount where id = tx.id;
    info := jsonb_build_object('payment_id', payment, 'kind_before', tx.kind);
  else
    select * into rule from public.recurring_rules where id = m.recurring_rule_id and user_id = m.user_id;
    if not found or tx.recurring_rule_id is not null or date_trunc('month', tx.occurred_on)::date <> m.month then return false; end if;
    select * into other from public.transactions
    where user_id = m.user_id and recurring_rule_id = rule.id and date_trunc('month', occurred_on)::date = m.month for update;
    if found then
      -- O lançamento de "lançar sozinho" daria a despesa em dobro: sai e fica guardado para o desfazer.
      if other.source <> 'recurring' then return false; end if;
      select coalesce(array_agg(id), '{}') into moved from public.receipts where transaction_id = other.id;
      update public.receipts set transaction_id = tx.id where id = any (moved);
      delete from public.transactions where id = other.id;
      info := jsonb_build_object('replaced', to_jsonb(other), 'receipts', to_jsonb(moved));
    end if;
    info := info || jsonb_build_object('category_before', tx.category,
      'category_set', case when tx.category = 'Sem categoria' then rule.category else tx.category end);
    update public.transactions set recurring_rule_id = rule.id,
      category = case when category = 'Sem categoria' then rule.category else category end
    where id = tx.id;
  end if;

  update public.bank_matches set status = 'applied', detail = info, updated_at = now() where id = p_id;
  return true;
end $$;

-- Devolve a linha de "lançar sozinho" guardada num casamento, com os comprovantes, e diz em que linha ficaram. Se o mês
-- já foi lançado de novo, a guardada não volta: comprovantes, nota e etiquetas vão para a que está lá.
create function public.restore_replaced(m public.bank_matches) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  line jsonb := m.detail->'replaced';
  there uuid;
begin
  select t.id into there from public.transactions t
  where t.user_id = m.user_id and t.recurring_rule_id = (line->>'recurring_rule_id')::uuid and t.id <> m.transaction_id
    and date_trunc('month', t.occurred_on::timestamp) = date_trunc('month', (line->>'occurred_on')::timestamp)
  order by t.occurred_on limit 1;
  if there is not null then
    update public.receipts set transaction_id = there
    where user_id = m.user_id and id in (select value::uuid from jsonb_array_elements_text(m.detail->'receipts'));
    update public.transactions t set
      notes = case when coalesce(line->>'notes', '') = '' or line->>'notes' = t.notes then t.notes
        else concat_ws(E'\n', nullif(t.notes, ''), line->>'notes') end,
      tags = (t.tags || array(select x from jsonb_array_elements_text(coalesce(line->'tags', '[]')) as x where x <> all (t.tags)))[1:10]
    where t.id = there;
    return there;
  end if;
  -- Conta, cartão ou categoria apagados depois: a linha volta sem eles em vez de travar o desfazer.
  if not exists (select 1 from public.accounts where id = (line->>'account_id')::uuid) then line := line - 'account_id'; end if;
  if not exists (select 1 from public.cards where id = (line->>'card_id')::uuid) then line := line - 'card_id'; end if;
  if not exists (select 1 from public.categories where id = (line->>'category_id')::uuid) then line := line - 'category_id'; end if;
  insert into public.transactions select * from jsonb_populate_record(null::public.transactions, line);
  update public.receipts set transaction_id = (line->>'id')::uuid
  where user_id = m.user_id and id in (select value::uuid from jsonb_array_elements_text(m.detail->'receipts'));
  return (line->>'id')::uuid;
end $$;

-- Apagar o lançamento do banco que substituiu o "lançar sozinho" devolve a linha e os comprovantes. O nome do gatilho
-- começa em maiúscula para rodar antes das cascatas das chaves estrangeiras ("RI_..."): a ordem é alfabética.
create function public.restore_on_bank_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
declare m public.bank_matches%rowtype; line uuid;
begin
  -- Exclusão da conta inteira: não há para quem devolver.
  if not exists (select 1 from auth.users where id = old.user_id) then return null; end if;
  for m in select * from public.bank_matches
    where user_id = old.user_id and transaction_id = old.id and status = 'applied' and detail ? 'replaced' loop
    line := public.restore_replaced(m);
    -- Nota, etiquetas e comprovante postos no lançamento do banco depois do casamento vão junto.
    update public.receipts set transaction_id = line where user_id = old.user_id and transaction_id = old.id;
    update public.transactions t set
      notes = case when coalesce(old.notes, '') = '' or old.notes = t.notes then t.notes
        else concat_ws(E'\n', nullif(t.notes, ''), old.notes) end,
      tags = (t.tags || array(select x from unnest(old.tags) as x where x <> all (t.tags)))[1:10]
    where t.id = line;
  end loop;
  return null;
end $$;
create trigger "A_restore_on_bank_delete" after delete on public.transactions
  for each row execute function public.restore_on_bank_delete();

create function public.revert_bank_match(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  m public.bank_matches%rowtype;
  invoice uuid;
  used bigint;
begin
  select * into m from public.bank_matches where id = p_id for update;
  if not found then return; end if;
  if m.status = 'applied' and m.kind = 'invoice_payment' then
    delete from public.invoice_payments
    where id = (m.detail->>'payment_id')::uuid and user_id = m.user_id returning invoice_id into invoice;
    select sum(amount_cents) into used from public.invoice_payments where user_id = m.user_id and transaction_id = m.transaction_id;
    update public.transactions set allocated_amount_cents = used,
      kind = case when used is null then coalesce(m.detail->>'kind_before', kind) else kind end
    where id = m.transaction_id and user_id = m.user_id;
    delete from public.invoices i where i.id = invoice
      and not exists (select 1 from public.invoice_payments p where p.invoice_id = i.id);
  elsif m.status = 'applied' then
    update public.transactions set recurring_rule_id = null,
      -- Categoria trocada pelo usuário depois do casamento fica.
      category = case when category = m.detail->>'category_set' then coalesce(m.detail->>'category_before', category) else category end
    where id = m.transaction_id and user_id = m.user_id;
    if m.detail ? 'replaced' then perform public.restore_replaced(m); end if;
  end if;
  update public.bank_matches set status = 'rejected', detail = '{}', confirmed_at = null, updated_at = now() where id = p_id;
end $$;

/*
 * Cruza o que veio do banco com faturas em aberto e contas fixas dos últimos 12 meses. Só aplica sozinho o
 * casamento claro (um candidato de cada lado); o duvidoso vira sugestão. p_apply = false só conta, sem gravar.
 */
create function public.match_bank_data(p_user uuid, p_apply boolean default true) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'America/Sao_Paulo')::date;
  pair record;
  match uuid;
  counts jsonb := jsonb_build_object('recurrence_applied', 0, 'recurrence_suggested', 0, 'invoice_applied', 0, 'invoice_suggested', 0);
  bump text;
begin
  perform pg_advisory_xact_lock(hashtextextended('bank_matches:' || p_user::text, 0));
  begin
    -- Sugestão cujo alvo já foi resolvido não serve mais.
    delete from public.bank_matches m where m.user_id = p_user and m.status = 'suggested' and (
      (m.kind = 'recurrence' and exists (select 1 from public.transactions t where t.user_id = p_user
        and (t.id = m.transaction_id and t.recurring_rule_id is not null
          or t.recurring_rule_id = m.recurring_rule_id and t.source <> 'recurring' and date_trunc('month', t.occurred_on)::date = m.month)))
      or (m.kind = 'invoice_payment' and exists (select 1 from public.invoice_payments p
        join public.invoices i on i.id = p.invoice_id where p.user_id = p_user
          and (p.transaction_id = m.transaction_id or i.card_id = m.card_id and i.month = m.month))));

    -- Contas e receitas fixas.
    for pair in
      with months as (
        select generate_series(date_trunc('month', today) - interval '11 months', date_trunc('month', today), '1 month')::date as month
      ), due as (
        select r.id as rule_id, m.month, public.day_in_month(m.month, r.day_of_month) as on_date,
          r.amount_cents, r.card_id, r.kind, r.description
        from public.recurring_rules r join months m on m.month >= date_trunc('month', r.starts_on)::date
          and (r.ends_on is null or m.month <= r.ends_on)
        where r.user_id = p_user and public.day_in_month(m.month, r.day_of_month) <= today + 5
          and not exists (select 1 from public.transactions t where t.user_id = p_user and t.recurring_rule_id = r.id
            and date_trunc('month', t.occurred_on)::date = m.month and t.source <> 'recurring')
      ), candidates as (
        select d.rule_id, d.month, t.id as transaction_id,
          abs(t.amount_cents - d.amount_cents)::numeric / abs(d.amount_cents) as ratio,
          abs(t.occurred_on - d.on_date) as days,
          public.shares_words(d.description, t.description) as named,
          exists (select 1 from public.recurring_rules k where k.user_id = p_user
            and public.description_key(k.description) = public.description_key(d.description)
            and k.match_key = public.description_key(t.description))
            and not public.generic_key(public.description_key(t.description)) as learned
        from due d join public.transactions t on t.user_id = p_user and t.card_id is not distinct from d.card_id
          and t.source in ('pluggy', 'ofx', 'csv', 'invoice') and t.status = 'confirmed' and t.recurring_rule_id is null
          and date_trunc('month', t.occurred_on)::date = d.month and sign(t.amount_cents) = sign(d.amount_cents)
          and t.kind = any (case when d.kind = 'income' then array['income', 'uncategorized'] else array['expense', 'uncategorized'] end)
        where not exists (select 1 from public.bank_matches x where x.user_id = p_user and x.status = 'rejected'
          and x.transaction_id = t.id and x.recurring_rule_id = d.rule_id and x.month = d.month)
      ), scored as (
        select *,
          -- Valor igual sem nome que confirme nunca é aplicado sozinho: vira pergunta.
          (learned and ratio <= 0.10 and days <= 10) or (named and ratio <= 0.10 and days <= 7) as clear
        from candidates
      ), ranked as (
        select *,
          count(*) filter (where clear) over (partition by rule_id, month) as clear_for_rule,
          count(*) filter (where clear) over (partition by transaction_id) as clear_for_entry
        from scored
        where clear or (ratio = 0 and days <= 10) or (named and ratio <= 0.30) or (learned and ratio <= 0.25 and days <= 10)
          or (ratio <= 0.02 and days <= 3)
      )
      select *, clear and clear_for_rule = 1 and clear_for_entry = 1 as sure,
        case when learned then 'learned' when named then 'name' else 'amount' end as reason
      from ranked
      order by (clear and clear_for_rule = 1 and clear_for_entry = 1) desc, learned desc, named desc, ratio, days, month
    loop
      -- Uma conta por mês e um lançamento por conta.
      continue when exists (select 1 from public.bank_matches x where x.user_id = p_user and x.status <> 'rejected'
        and (x.transaction_id = pair.transaction_id or x.recurring_rule_id = pair.rule_id and x.month = pair.month and (x.status = 'applied' or not pair.sure)));
      if pair.sure then
        delete from public.bank_matches x where x.user_id = p_user and x.status = 'suggested'
          and x.recurring_rule_id = pair.rule_id and x.month = pair.month;
      end if;
      match := null;
      insert into public.bank_matches (user_id, kind, status, transaction_id, recurring_rule_id, month, reason)
      values (p_user, 'recurrence', 'suggested', pair.transaction_id, pair.rule_id, pair.month, pair.reason)
      on conflict do nothing returning id into match;
      continue when match is null;
      bump := 'recurrence_suggested';
      if pair.sure then
        if public.apply_bank_match(match) then bump := 'recurrence_applied';
        end if;
      end if;
      counts := jsonb_set(counts, array[bump], to_jsonb((counts->>bump)::int + 1));
    end loop;

    -- Faturas pagas.
    for pair in
      with invoices as (
        select t.card_id, coalesce(t.invoice_month, date_trunc('month', t.occurred_on)::date) as month, -sum(t.amount_cents) as total
        from public.transactions t
        where t.user_id = p_user and t.card_id is not null and t.status <> 'review' and t.kind in ('expense', 'refund')
          and t.occurred_on >= today - 400
        group by 1, 2
      ), open as (
        select i.card_id, i.month,
          i.total - coalesce((select sum(p.amount_cents) from public.invoice_payments p join public.invoices v on v.id = p.invoice_id
            where p.user_id = p_user and v.card_id = i.card_id and v.month = i.month), 0) as remaining,
          coalesce(o.due_on, public.day_in_month(i.month, c.due_day)) as due_on,
          coalesce(o.closing_on, public.invoice_closing_date(i.month, c.closing_day, c.due_day),
            public.day_in_month(i.month, c.due_day) - 10) as closing_on
        from invoices i
        join public.cards c on c.id = i.card_id and c.user_id = p_user and c.due_day is not null
        left join public.card_invoice_dates o on o.user_id = p_user and o.card_id = i.card_id and o.month = i.month
      ), payments as (
        select t.id, t.occurred_on,
          -t.amount_cents - coalesce((select sum(p.amount_cents) from public.invoice_payments p
            where p.user_id = p_user and p.transaction_id = t.id), 0) as cents
        from public.transactions t
        where t.user_id = p_user and t.account_id is not null and t.kind = 'card_payment' and t.status = 'confirmed'
          and t.source <> 'settlement' and t.amount_cents < 0 and t.occurred_on >= today - 400
      ), candidates as (
        select p.id as transaction_id, o.card_id, o.month, abs(o.remaining - p.cents) <= 1 as exact,
          abs(p.occurred_on - o.due_on) as days
        from payments p join open o on o.remaining > 0 and p.cents > 0
          and p.occurred_on >= o.closing_on - 1 and p.occurred_on <= o.due_on + 20
          and abs(o.remaining - p.cents) <= greatest(5000, o.remaining * 0.03)
        where not exists (select 1 from public.bank_matches x where x.user_id = p_user and x.status = 'rejected'
          and x.transaction_id = p.id and x.card_id = o.card_id and x.month = o.month)
      ), ranked as (
        select *,
          count(*) filter (where exact) over (partition by transaction_id) as exact_for_payment,
          count(*) filter (where exact) over (partition by card_id, month) as exact_for_invoice
        from candidates
      )
      select *, exact and exact_for_payment = 1 and exact_for_invoice = 1 as sure,
        case when exact then 'total' else 'near' end as reason
      from ranked
      order by (exact and exact_for_payment = 1 and exact_for_invoice = 1) desc, exact desc, days, month
    loop
      continue when exists (select 1 from public.bank_matches x where x.user_id = p_user and x.status <> 'rejected'
        and x.kind = 'invoice_payment'
        and (x.transaction_id = pair.transaction_id or x.card_id = pair.card_id and x.month = pair.month and (x.status = 'applied' or not pair.sure)));
      if pair.sure then
        delete from public.bank_matches x where x.user_id = p_user and x.status = 'suggested'
          and x.card_id = pair.card_id and x.month = pair.month;
      end if;
      match := null;
      insert into public.bank_matches (user_id, kind, status, transaction_id, card_id, month, reason)
      values (p_user, 'invoice_payment', 'suggested', pair.transaction_id, pair.card_id, pair.month, pair.reason)
      on conflict do nothing returning id into match;
      continue when match is null;
      bump := 'invoice_suggested';
      if pair.sure then
        if public.apply_bank_match(match) then bump := 'invoice_applied';
        end if;
      end if;
      counts := jsonb_set(counts, array[bump], to_jsonb((counts->>bump)::int + 1));
    end loop;

    if not p_apply then raise exception using errcode = 'BM000', message = 'dry run'; end if;
  exception when sqlstate 'BM000' then
    null; -- desfaz só o que o bloco gravou; a contagem fica.
  end;
  return counts;
end $$;

create function public.accept_bank_match(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.bank_matches%rowtype;
begin
  -- Sugestão ("Sim, é"), casamento já aplicado ("Está certo") ou desfeito ("Era esse mesmo").
  select * into m from public.bank_matches where id = p_id and user_id = auth.uid();
  if not found then raise exception 'Sugestão não encontrada.'; end if;
  if m.status <> 'applied' and not public.apply_bank_match(p_id) then
    raise exception 'Este lançamento não pode mais ser usado aqui.';
  end if;
  update public.bank_matches set confirmed_at = now() where id = p_id;
  if m.kind = 'recurrence' then
    -- Aprende quem é: nos próximos meses o casamento é automático.
    update public.recurring_rules set match_key = case when not public.generic_key(public.description_key(t.description))
      then public.description_key(t.description) else recurring_rules.match_key end
    from public.transactions t where recurring_rules.id = m.recurring_rule_id and t.id = m.transaction_id;
  end if;
  delete from public.bank_matches x where x.user_id = m.user_id and x.status = 'suggested' and x.id <> m.id
    and (x.transaction_id = m.transaction_id
      or x.month = m.month and (x.card_id = m.card_id or x.recurring_rule_id = m.recurring_rule_id));
end $$;

create function public.reject_bank_match(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.bank_matches where id = p_id and user_id = auth.uid() and status <> 'rejected') then
    raise exception 'Sugestão não encontrada.';
  end if;
  update public.recurring_rules r set match_key = null from public.bank_matches m
  where m.id = p_id and r.id = m.recurring_rule_id;
  perform public.revert_bank_match(p_id);
end $$;

revoke all on function public.day_in_month(date, int), public.invoice_month_of(date, int, int, int),
  public.generic_key(text), public.restore_replaced(public.bank_matches), public.restore_on_bank_delete(),
  public.keep_first_fix(), public.closing_rank(text, int),
  public.invoice_month_locked(uuid, uuid, date, int, int, boolean), public.purchase_month(public.transactions, int, int, boolean),
  public.invoice_closing_date(date, int, int), public.shares_words(text, text),
  public.recompute_invoice_months(uuid, boolean), public.card_closing_day_by_user(), public.card_cycle_changed(),
  public.invoice_month_by_user(), public.set_card_cycle(uuid, uuid, int, int, jsonb),
  public.apply_bank_match(uuid), public.revert_bank_match(uuid), public.match_bank_data(uuid, boolean),
  public.confirm_card_closing_day(uuid, int), public.accept_bank_match(uuid), public.reject_bank_match(uuid)
  from public, anon, authenticated;
grant execute on function public.set_card_cycle(uuid, uuid, int, int, jsonb), public.match_bank_data(uuid, boolean),
  public.recompute_invoice_months(uuid, boolean) to service_role;
grant execute on function public.confirm_card_closing_day(uuid, int), public.accept_bank_match(uuid),
  public.reject_bank_match(uuid) to authenticated;

-- Duas sincronizações ao mesmo tempo (bancos em paralelo) gravavam o patrimônio do dia uma por cima da outra.
-- A trava põe em fila por usuário; como a função é volátil, cada comando dela enxerga o que já foi gravado.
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
