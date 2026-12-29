-- Sininho do Início: os avisos de cada conta, com título, texto, tela de destino, data e lido ou não.
-- Tabela nova em vez de ampliar notification_log: lá é a memória do que já foi ao celular (e tem linhas
-- de diagnóstico que ninguém pode ver nem perder); aqui é o que a pessoa lê e marca.

-- Uma linha por coisa avisada (mesma chave do notification_log). Sem título, a linha não aparece:
-- é só a memória que impede o aviso de voltar.
create table public.notices (
  id bigint generated always as identity unique,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind ~ '^[a-z_]{3,40}$'),
  ref text not null check (length(ref) between 1 and 200),
  title text check (length(title) between 1 and 200),
  body text check (length(body) <= 500),
  -- Só caminhos do próprio app: a tela, a fatura de um cartão ou os resumos (ver src/notices.ts).
  url text check (url ~ '^/\?abrir=([a-z-]{2,30}|commitments&cartao=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}&mes=[0-9]{4}-(0[1-9]|1[0-2])|analytics&aba=resumos)$'),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  primary key (user_id, kind, ref)
);
create index notices_list on public.notices (user_id, id desc) where title is not null;
alter table public.notices enable row level security;
create policy owner_read on public.notices for select to authenticated
  using ((select auth.uid()) = user_id and title is not null);
create policy owner_mark on public.notices for update to authenticated
  using ((select auth.uid()) = user_id and title is not null) with check ((select auth.uid()) = user_id);
-- A conta lê e marca como lido; quem cria e escreve o texto é só o Worker.
revoke all on public.notices from public, anon, authenticated;
grant select on public.notices to authenticated;
grant update (read_at) on public.notices to authenticated;
grant all on public.notices to service_role;
revoke all on sequence public.notices_id_seq from public, anon, authenticated;

-- As últimas escolhas de avisos da conta: continuam valendo depois que o último aparelho sai.
create table public.notice_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  preferences jsonb not null
);
alter table public.notice_preferences enable row level security;
revoke all on public.notice_preferences from public, anon, authenticated;
grant all on public.notice_preferences to service_role;

create function public.remember_notice_preferences() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.notice_preferences (user_id, preferences) values (new.user_id, new.preferences)
  on conflict (user_id) do update set preferences = excluded.preferences;
  return new;
end $$;
revoke all on function public.remember_notice_preferences() from public, anon, authenticated;
create trigger remember_notice_preferences after insert or update of preferences on public.push_subscriptions
  for each row execute function public.remember_notice_preferences();

-- Quem tem lista (todas as contas, com ou sem aparelho), as escolhas de cada aparelho e a última
-- salva na conta. O que isso tira ou não da lista é decidido no Worker (listChoices em src/notices.ts).
create function public.notice_audience(p_user uuid default null)
returns table (user_id uuid, preferences jsonb, last_choice jsonb)
language sql stable security definer set search_path = '' as $$
  select u.id,
    coalesce((select jsonb_agg(s.preferences) from public.push_subscriptions s where s.user_id = u.id), '[]'::jsonb),
    p.preferences
  from auth.users u left join public.notice_preferences p on p.user_id = u.id
  where p_user is null or u.id = p_user
  limit 500;
$$;
revoke all on function public.notice_audience(uuid) from public, anon, authenticated;
grant execute on function public.notice_audience(uuid) to service_role;

-- Depois de 90 dias o aviso sai da lista e perde o texto; a chave fica, para não voltar.
create function public.prune_notices(p_now timestamptz default now()) returns void
language sql security invoker set search_path = '' as $$
  update public.notices set title = null, body = null, url = null
  where title is not null and created_at < p_now - interval '90 days';
$$;
revoke all on function public.prune_notices(timestamptz) from public, anon, authenticated;
grant execute on function public.prune_notices(timestamptz) to service_role;

-- A limpeza roda no próprio banco (não gasta chamada do Worker). O teste (PGlite) não tem pg_cron.
do $do$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    execute 'create extension if not exists pg_cron';
    execute $cron$ select cron.schedule('notices-prune', '20 7 * * *', 'select public.prune_notices()') $cron$;
  end if;
end
$do$;

-- O que já foi ao celular antes do sininho entra como memória: não reaparece na lista como novidade.
insert into public.notices (user_id, kind, ref, created_at)
select user_id, kind, ref, sent_at from public.notification_log where kind not like 'diag\_%'
on conflict do nothing;

insert into public.notice_preferences (user_id, preferences)
select distinct on (user_id) user_id, preferences from public.push_subscriptions order by user_id, created_at desc
on conflict do nothing;
