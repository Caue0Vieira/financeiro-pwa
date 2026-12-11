-- Daily Nix (/api/chat) quota per user: the Workers AI allowance is shared by every account,
-- so one person must not use it up for everyone. Only the Worker (service_role) reads or writes.
create table public.ai_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  requests integer not null default 0 check (requests >= 0),
  primary key (user_id, day)
);
alter table public.ai_usage enable row level security;
revoke all on public.ai_usage from anon, authenticated;
grant select, insert, update, delete on public.ai_usage to service_role;

-- Counts one request and says whether it fits in the day's limit (atomic: one upsert per call).
-- Rows older than a week are removed on the way, so the table stays small.
create function public.consume_ai_quota(p_user uuid, p_day date, p_limit integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare used integer;
begin
  delete from public.ai_usage where day < p_day - 7;
  insert into public.ai_usage as u (user_id, day, requests) values (p_user, p_day, 1)
  on conflict (user_id, day) do update set requests = u.requests + 1
  returning requests into used;
  return used <= p_limit;
end $$;
revoke all on function public.consume_ai_quota(uuid, date, integer) from public, anon, authenticated;
grant execute on function public.consume_ai_quota(uuid, date, integer) to service_role;
