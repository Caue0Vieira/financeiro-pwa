alter table public.investments
  add column asset_class text check (asset_class in ('stock', 'fund', 'fixed_income', 'other')),
  add column asset_code text check (char_length(asset_code) between 1 and 32),
  add column matures_on date,
  add column liquidity_days integer check (liquidity_days between 0 and 3650);

comment on column public.investments.liquidity_days is
  'Prazo informado pelo usuário em dias úteis. NULL indica prazo desconhecido.';
