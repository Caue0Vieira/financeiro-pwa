-- Investimentos importados sozinhos da Pluggy (Open Finance), sem cadastro manual.
-- O Worker (service role) grava; o dono lê e, como antes, pode editar os seus. O id da Pluggy
-- (external_id) é a chave: sincronizar de novo atualiza a linha em vez de duplicar. Ativos
-- cadastrados à mão ficam com source = 'manual' e external_id nulo, e nada neles muda.

alter table public.investments
  add column source text not null default 'manual' check (source in ('manual', 'pluggy')),
  add column external_id text check (char_length(external_id) between 1 and 100),
  add column pluggy_item_id text references public.pluggy_items(item_id) on delete cascade,
  add column pluggy_type text check (char_length(pluggy_type) <= 40),
  add column pluggy_subtype text check (char_length(pluggy_subtype) <= 40),
  -- Como o título rende: % do CDI (rate_pct 110), CDI/Selic + taxa, IPCA + taxa ou prefixado a.a.
  add column indexer text check (indexer in ('cdi', 'selic', 'ipca', 'prefixed', 'other')),
  add column rate_pct numeric check (rate_pct >= 0 and rate_pct < 10000),
  add column issued_on date,
  add column quantity numeric check (quantity >= 0),
  -- Resgatado por inteiro (TOTAL_WITHDRAWAL) ou sumiu da Pluggy: sai da carteira, o histórico fica.
  add column closed boolean not null default false,
  add column synced_at timestamptz,
  add column movements_synced_at timestamptz,
  add constraint investments_external_key unique (user_id, external_id),
  add constraint investments_source_external check ((source = 'pluggy') = (external_id is not null));

create index investments_pluggy_item on public.investments (user_id, pluggy_item_id) where pluggy_item_id is not null;

alter table public.investment_movements
  add column source text not null default 'manual' check (source in ('manual', 'pluggy')),
  add column external_id text check (char_length(external_id) between 1 and 100),
  add constraint investment_movements_external_key unique (user_id, external_id),
  add constraint investment_movements_source_external check ((source = 'pluggy') = (external_id is not null));

-- Se a conexão já traz investimentos ou se precisa ser refeita uma vez (o app avisa sozinho).
alter table public.pluggy_items
  add column investments_status text check (investments_status in ('synced', 'none', 'reconnect', 'error')),
  add column investments_synced_at timestamptz;

-- Séries públicas do Banco Central (CDI e Selic diários em % ao dia, IPCA mensal em %) e preços
-- do Tesouro Direto. São iguais para todos: o Worker grava, qualquer usuário logado lê.
create table public.market_rates (
  series text not null check (series in ('cdi', 'selic', 'ipca')),
  ref_date date not null,
  value numeric not null,
  fetched_at timestamptz not null default now(),
  primary key (series, ref_date)
);

create table public.treasury_prices (
  bond text not null,
  matures_on date not null,
  ref_date date not null,
  buy_pu numeric,
  sell_pu numeric,
  sell_rate numeric,
  fetched_at timestamptz not null default now(),
  primary key (bond, matures_on, ref_date)
);

alter table public.market_rates enable row level security;
alter table public.treasury_prices enable row level security;
revoke all on public.market_rates, public.treasury_prices from public, anon, authenticated;
grant select on public.market_rates, public.treasury_prices to authenticated;
create policy market_rates_read on public.market_rates for select to authenticated using (true);
create policy treasury_prices_read on public.treasury_prices for select to authenticated using (true);
