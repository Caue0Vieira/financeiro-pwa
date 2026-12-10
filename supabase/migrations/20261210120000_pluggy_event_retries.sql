-- Webhook updates and deletes from Pluggy that failed after the 2xx (Pluggy won't resend them).
-- The Worker (service role) queues them and the hourly cron tries again; nobody else reads them.
create table public.pluggy_event_retries (
  event_id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  payload jsonb not null,
  attempts int not null default 0,
  created_at timestamptz not null default now()
);
create index pluggy_event_retries_created on public.pluggy_event_retries (created_at);
alter table public.pluggy_event_retries enable row level security;
revoke all on public.pluggy_event_retries from public, anon, authenticated;
