-- "Cobrança estranha": o que a pessoa respondeu sobre uma cobrança que o app perguntou, para não
-- perguntar de novo; e as compras que o banco cobrou em outra moeda (gravadas só pelo Worker).

create table public.charge_answers (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  key text not null check (length(key) between 1 and 300),
  answer text not null check (answer in ('ok', 'unknown')),
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.charge_answers enable row level security;
create policy owner_access on public.charge_answers for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
revoke all on public.charge_answers from public, anon, authenticated;
grant select, insert, update, delete on public.charge_answers to authenticated;
grant select, insert, update, delete on public.charge_answers to service_role;

create table public.foreign_charges (
  user_id uuid not null references auth.users(id) on delete cascade,
  external_id text not null check (length(external_id) between 1 and 200),
  occurred_on date not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  amount_cents bigint not null check (amount_cents > 0),
  primary key (user_id, external_id)
);
alter table public.foreign_charges enable row level security;
create policy owner_read on public.foreign_charges for select to authenticated using ((select auth.uid()) = user_id);
revoke all on public.foreign_charges from public, anon, authenticated;
grant select on public.foreign_charges to authenticated;
grant select, insert, update, delete on public.foreign_charges to service_role;
