-- Fatura em que o banco cobra mais que a soma das compras (juros, arredondamento, compra que não veio): o
-- pagamento passa a poder ser ligado até o total do banco. Sem fatura do banco, ou com total menor, nada muda.
-- Só troca funções; nenhuma linha é alterada ao aplicar.

-- O limite do vínculo: o maior entre a soma das compras e o total da fatura do banco daquele cartão e mês.
create function finance_private.invoice_link_limit(p_user uuid, p_card uuid, p_month date) returns bigint
language sql stable set search_path = '' as $$
  select greatest(
    (select coalesce(-sum(amount_cents), 0) from public.transactions
      where user_id = p_user and card_id = p_card and coalesce(invoice_month, date_trunc('month', occurred_on)::date) = p_month
        and status <> 'review' and kind in ('expense', 'refund'))::bigint,
    -- Com mais de uma fatura no mês, a de vencimento mais recente, como o app (buildInvoices).
    coalesce((select total_cents from public.card_bills
      where user_id = p_user and card_id = p_card and month = p_month order by due_on desc, id limit 1), 0))
$$;
revoke all on function finance_private.invoice_link_limit(uuid, uuid, date) from public, anon, authenticated;

-- O app pergunta o mesmo limite antes de sugerir um valor (só do próprio usuário).
create function public.invoice_link_limit(p_card_id uuid, p_month date) returns bigint
language sql stable security definer set search_path = '' as $$
  select finance_private.invoice_link_limit(auth.uid(), p_card_id, date_trunc('month', p_month)::date)
$$;
revoke all on function public.invoice_link_limit(uuid, date) from public, anon;
grant execute on function public.invoice_link_limit(uuid, date) to authenticated;

-- As três funções abaixo são as mesmas de antes, só com o limite novo. "create or replace" mantém dono e permissões.
create or replace function finance_private.settle_invoice(p_payment_id uuid,p_card_id uuid,p_month date,p_amount bigint) returns void language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); payment public.transactions%rowtype; inv public.invoices%rowtype; total bigint; paid bigint; already_allocated bigint;
begin
 if uid is null or p_amount is null or p_amount<=0 or p_month is null then raise exception 'Invalid settlement'; end if;
 select * into payment from public.transactions where id=p_payment_id and user_id=uid for update;
 if not found or payment.account_id is null or payment.status<>'confirmed' or payment.amount_cents>=0 or payment.kind not in ('card_payment','uncategorized') then raise exception 'Invalid payment'; end if;
 if not exists(select 1 from public.cards where id=p_card_id and user_id=uid) then raise exception 'Card not found'; end if;
 p_month:=date_trunc('month',p_month)::date;
 total:=finance_private.invoice_link_limit(uid,p_card_id,p_month);
 if total<=0 then raise exception 'Invoice has no balance'; end if;
 insert into public.invoices(user_id,card_id,month,amount_cents) values(uid,p_card_id,p_month,total) on conflict(user_id,card_id,month) do nothing;
 select * into inv from public.invoices where user_id=uid and card_id=p_card_id and month=p_month for update;
 select coalesce(sum(amount_cents),0) into paid from public.invoice_payments where user_id=uid and invoice_id=inv.id;
 if p_amount>total-paid then raise exception 'Payment exceeds remaining invoice balance'; end if;
 select coalesce(sum(amount_cents),0) into already_allocated from public.invoice_payments where user_id=uid and transaction_id=payment.id;
 if p_amount > -payment.amount_cents-already_allocated then raise exception 'Payment allocation exceeds remaining amount'; end if;
 update public.invoices set amount_cents=total where id=inv.id;
 insert into public.invoice_payments(user_id,invoice_id,transaction_id,amount_cents,paid_on) values(uid,inv.id,payment.id,p_amount,payment.occurred_on);
 update public.transactions set kind='card_payment',allocated_amount_cents=already_allocated+p_amount where id=payment.id;
end $$;

create or replace function public.apply_bank_match(p_id uuid) returns boolean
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
    total := finance_private.invoice_link_limit(m.user_id, m.card_id, m.month);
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

create or replace function public.match_bank_data(p_user uuid, p_apply boolean default true) returns jsonb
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
          finance_private.invoice_link_limit(p_user, i.card_id, i.month) - done.paid as remaining,
          -- O que falta só pelas compras: um pagamento desse valor continua valendo, mesmo com o banco cobrando mais.
          i.total - done.paid as purchases_remaining,
          coalesce(o.due_on, public.day_in_month(i.month, c.due_day)) as due_on,
          coalesce(o.closing_on, public.invoice_closing_date(i.month, c.closing_day, c.due_day),
            public.day_in_month(i.month, c.due_day) - 10) as closing_on
        from invoices i
        join public.cards c on c.id = i.card_id and c.user_id = p_user and c.due_day is not null
        left join public.card_invoice_dates o on o.user_id = p_user and o.card_id = i.card_id and o.month = i.month
        cross join lateral (
          select coalesce(sum(p.amount_cents), 0) as paid from public.invoice_payments p join public.invoices v on v.id = p.invoice_id
          where p.user_id = p_user and v.card_id = i.card_id and v.month = i.month
        ) done
      ), payments as (
        select t.id, t.occurred_on,
          -t.amount_cents - coalesce((select sum(p.amount_cents) from public.invoice_payments p
            where p.user_id = p_user and p.transaction_id = t.id), 0) as cents
        from public.transactions t
        where t.user_id = p_user and t.account_id is not null and t.kind = 'card_payment' and t.status = 'confirmed'
          and t.source <> 'settlement' and t.amount_cents < 0 and t.occurred_on >= today - 400
      ), candidates as (
        select p.id as transaction_id, o.card_id, o.month,
          abs(o.remaining - p.cents) <= 1 or abs(o.purchases_remaining - p.cents) <= 1 as exact,
          abs(p.occurred_on - o.due_on) as days
        from payments p join open o on o.remaining > 0 and p.cents > 0
          and p.occurred_on >= o.closing_on - 1 and p.occurred_on <= o.due_on + 20
          and (abs(o.remaining - p.cents) <= greatest(5000, o.remaining * 0.03)
            or o.purchases_remaining > 0 and abs(o.purchases_remaining - p.cents) <= greatest(5000, o.purchases_remaining * 0.03))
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
