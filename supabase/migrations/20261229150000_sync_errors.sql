-- O que falhou numa sincronização, para a tela mostrar. Só etapa e código curto: nada de mensagem, nome ou valor.
create table public.sync_errors (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  item_id text not null,
  stage text not null check (stage in ('sync', 'webhook', 'cron', 'bills', 'settle', 'investments', 'status')),
  code text not null check (code ~ '^[A-Za-z0-9_]{1,40}$'),
  created_at timestamptz not null default now()
);
create index sync_errors_item on public.sync_errors (user_id, item_id, created_at desc);
alter table public.sync_errors enable row level security;
create policy owner_reads on public.sync_errors for select to authenticated using ((select auth.uid()) = user_id);
revoke all on public.sync_errors from public, anon, authenticated;
grant select on public.sync_errors to authenticated;
grant select, insert, delete on public.sync_errors to service_role;

-- Guarda 30 dias, sem gastar chamada do Worker com limpeza.
create function public.prune_sync_errors() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.sync_errors where user_id in (select distinct user_id from added) and created_at < now() - interval '30 days';
  return null;
end $$;
revoke all on function public.prune_sync_errors() from public, anon, authenticated;
create trigger sync_errors_prune after insert on public.sync_errors
  referencing new table as added for each statement execute function public.prune_sync_errors();
