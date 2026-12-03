create table public.investment_movements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  investment_id uuid not null,
  occurred_on date not null,
  kind text not null check (kind in ('contribution', 'withdrawal', 'distribution')),
  amount_cents bigint not null check (amount_cents between 1 and 10000000000),
  foreign key (user_id, investment_id) references public.investments(user_id, id) on delete cascade
);

create index investment_movements_owner_date
  on public.investment_movements (user_id, occurred_on desc, id desc);

alter table public.investment_movements enable row level security;
grant select, insert, update, delete on public.investment_movements to authenticated;
revoke all on public.investment_movements from anon;
create policy investment_movements_owner on public.investment_movements
  for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
