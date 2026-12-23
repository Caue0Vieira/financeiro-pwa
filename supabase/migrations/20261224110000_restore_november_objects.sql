-- Recria, de forma idempotente, objetos das migrations de novembro que podem faltar num banco criado
-- por outro caminho. Num banco que já os tem, nada muda.
-- 1. finance_private.settle_invoice: o "Pagar fatura" (public.settle_invoice) só repassa para ela.
-- 2. CHECK invoice_month_is_first em transactions (NOT VALID: vale para o que for gravado daqui em
--    diante; linhas antigas são conferidas depois, com VALIDATE, fora desta migration).
-- 3. Bucket privado "avatars" e as políticas por pasta do usuário (foto do Perfil).

create schema if not exists finance_private;
revoke all on schema finance_private from public, anon;
grant usage on schema finance_private to authenticated;

create or replace function finance_private.settle_invoice(p_payment_id uuid,p_card_id uuid,p_month date,p_amount bigint) returns void language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); payment public.transactions%rowtype; inv public.invoices%rowtype; total bigint; paid bigint; already_allocated bigint;
begin
 if uid is null or p_amount is null or p_amount<=0 or p_month is null then raise exception 'Invalid settlement'; end if;
 select * into payment from public.transactions where id=p_payment_id and user_id=uid for update;
 if not found or payment.account_id is null or payment.status<>'confirmed' or payment.amount_cents>=0 or payment.kind not in ('card_payment','uncategorized') then raise exception 'Invalid payment'; end if;
 if not exists(select 1 from public.cards where id=p_card_id and user_id=uid) then raise exception 'Card not found'; end if;
 p_month:=date_trunc('month',p_month)::date;
 select coalesce(-sum(amount_cents),0) into total from public.transactions where user_id=uid and card_id=p_card_id and coalesce(invoice_month,date_trunc('month',occurred_on)::date)=p_month and status<>'review' and kind in ('expense','refund');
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
revoke all on function finance_private.settle_invoice(uuid,uuid,date,bigint) from public, anon;
grant execute on function finance_private.settle_invoice(uuid,uuid,date,bigint) to authenticated, service_role;

create or replace function public.settle_invoice(p_payment_id uuid, p_card_id uuid, p_month date, p_amount bigint)
returns void language sql volatile security invoker set search_path = '' as $$
  select finance_private.settle_invoice(p_payment_id, p_card_id, p_month, p_amount);
$$;
revoke all on function public.settle_invoice(uuid,uuid,date,bigint) from public, anon;
grant execute on function public.settle_invoice(uuid,uuid,date,bigint) to authenticated, service_role;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.transactions'::regclass and conname = 'invoice_month_is_first') then
    alter table public.transactions add constraint invoice_month_is_first
      check (invoice_month is null or invoice_month = date_trunc('month', invoice_month)::date) not valid;
  end if;
end $$;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('avatars','avatars',false,2097152,array['image/jpeg','image/png','image/webp'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
drop policy if exists avatar_select on storage.objects;
drop policy if exists avatar_insert on storage.objects;
drop policy if exists avatar_update on storage.objects;
drop policy if exists avatar_delete on storage.objects;
create policy avatar_select on storage.objects for select to authenticated using (bucket_id='avatars' and (storage.foldername(name))[1]=(select auth.uid())::text);
create policy avatar_insert on storage.objects for insert to authenticated with check (bucket_id='avatars' and (storage.foldername(name))[1]=(select auth.uid())::text);
create policy avatar_update on storage.objects for update to authenticated using (bucket_id='avatars' and (storage.foldername(name))[1]=(select auth.uid())::text) with check (bucket_id='avatars' and (storage.foldername(name))[1]=(select auth.uid())::text);
create policy avatar_delete on storage.objects for delete to authenticated using (bucket_id='avatars' and (storage.foldername(name))[1]=(select auth.uid())::text);
