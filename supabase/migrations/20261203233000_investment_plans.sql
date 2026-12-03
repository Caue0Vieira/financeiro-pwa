create table public.investment_plans (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  objective text not null check (char_length(objective) between 1 and 100),
  horizon_months integer not null check (horizon_months between 1 and 600),
  risk text not null check (risk in ('low', 'medium', 'high')),
  stock_pct integer not null check (stock_pct between 0 and 100),
  fund_pct integer not null check (fund_pct between 0 and 100),
  fixed_income_pct integer not null check (fixed_income_pct between 0 and 100),
  watchlist text[] not null default '{}' check (cardinality(watchlist) <= 12),
  check (stock_pct + fund_pct + fixed_income_pct = 100)
);
alter table public.investment_plans enable row level security;
grant select, insert, update, delete on public.investment_plans to authenticated;
revoke all on public.investment_plans from anon;
create policy investment_plans_owner on public.investment_plans for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
