-- Última tentativa e resultado real do refresh dos dados de mercado (CDI, Selic, IPCA e Tesouro).
-- Uma linha por fonte, gravada só pelo Worker (service role); sem política, ninguém mais lê nem escreve.

create table public.market_refresh_log (
  source text primary key check (source in ('market_rates', 'treasury_prices')),
  attempted_at timestamptz not null,
  ok boolean not null,
  rows integer not null default 0 check (rows >= 0),
  detail text not null default '' check (char_length(detail) <= 600)
);

alter table public.market_refresh_log enable row level security;
