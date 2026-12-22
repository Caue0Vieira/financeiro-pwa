-- Dados de mercado (CDI, Selic, IPCA e Tesouro) atualizados pelo próprio banco.
-- O cron do Worker rodava sem gravar nada; o Supabase alcança o BCB e o Tesouro Transparente, então um
-- pg_cron em hora ímpar de São Paulo (hora par em UTC) faz a mesma atualização por aqui. O caminho do Worker
-- continua como está: os dois usam a mesma regra de frescor, e quem chegar primeiro atualiza.
-- Cada tentativa grava o resultado em market_refresh_log (detail começa com "db:").

-- O teste do esquema (PGlite) não tem http nem pg_cron: sem as duas extensões a migration não instala nada.
do $do$
begin
  if not exists (select 1 from pg_available_extensions where name = 'http')
     or not exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    raise notice 'extensões http e pg_cron indisponíveis: atualização de mercado pelo banco não instalada';
    return;
  end if;
  execute $mig$
create extension if not exists http with schema extensions;
create extension if not exists pg_cron;

create or replace function public.log_market_refresh(p_source text, p_ok boolean, p_rows integer, p_detail text)
returns void
language sql
set search_path = public
as $$
  insert into public.market_refresh_log (source, attempted_at, ok, rows, detail)
  values (p_source, now(), p_ok, greatest(p_rows, 0), left(p_detail, 600))
  on conflict (source) do update
    set attempted_at = excluded.attempted_at, ok = excluded.ok, rows = excluded.rows, detail = excluded.detail;
$$;

-- CDI, Selic (% ao dia) e IPCA (% ao mês) do Banco Central (SGS). Série vazia carrega desde 2021; as outras, os últimos 20 dias.
create or replace function public.refresh_market_rates(p_force boolean default false)
returns integer
language plpgsql
set search_path = public, extensions
as $$
declare
  s record;
  last_fetch timestamptz;
  v_from date;
  v_today date := (now() at time zone 'America/Sao_Paulo')::date;
  resp extensions.http_response;
  n integer;
  total integer := 0;
  errs text := '';
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '30000');
  perform extensions.http_set_curlopt('CURLOPT_CONNECTTIMEOUT_MS', '10000');
  if not p_force and coalesce((select max(fetched_at) from public.market_rates), '-infinity') > now() - interval '6 hours' then
    perform public.log_market_refresh('market_rates', true, 0, 'db: fresh: nothing to fetch');
    return 0;
  end if;
  for s in select * from (values ('cdi', 12), ('selic', 11), ('ipca', 433)) as t(name, code) loop
    begin
      select max(fetched_at) into last_fetch from public.market_rates where series = s.name;
      if not p_force and last_fetch > now() - interval '6 hours' then
        continue;
      end if;
      v_from := case when last_fetch is null then date '2021-01-01' else v_today - 20 end;
      resp := extensions.http_get(format(
        'https://api.bcb.gov.br/dados/serie/bcdata.sgs.%s/dados?formato=json&dataInicial=%s&dataFinal=%s',
        s.code, to_char(v_from, 'DD/MM/YYYY'), to_char(v_today, 'DD/MM/YYYY')));
      -- O BCB responde 404 "Value(s) not found" quando não há valor novo na janela (o IPCA sai uma vez por mês): não é erro.
      if resp.status = 404 and resp.content ilike '%not found%' then
        continue;
      end if;
      if resp.status <> 200 then
        raise exception 'BCB % (GET sgs.%): %', resp.status, s.code, left(resp.content, 120);
      end if;
      insert into public.market_rates (series, ref_date, value, fetched_at)
        select s.name, to_date(e ->> 'data', 'DD/MM/YYYY'), (e ->> 'valor')::numeric, now()
        from jsonb_array_elements(resp.content::jsonb) as e
        where (e ->> 'valor') ~ '^-?[0-9]+(\.[0-9]+)?$'
        on conflict (series, ref_date) do update set value = excluded.value, fetched_at = excluded.fetched_at;
      get diagnostics n = row_count;
      total := total + n;
    exception when others then
      errs := errs || s.name || ': ' || sqlerrm || ' | ';
    end;
  end loop;
  perform public.log_market_refresh('market_rates', errs = '', total, 'db: ' || coalesce(nullif(errs, ''), 'ok'));
  return total;
end;
$$;

-- Preços do Tesouro Direto: o arquivo tem ~15 MB com todos os dias desde 2002, mais novo primeiro; o banco
-- baixa tudo (a extensão http não corta o fluxo) e guarda só os 3 dias mais novos. Não apaga nada.
create or replace function public.refresh_treasury_prices(p_force boolean default false)
returns integer
language plpgsql
set search_path = public, extensions
as $$
declare
  resp extensions.http_response;
  chunk text;
  header text;
  n integer := 0;
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '100000');
  perform extensions.http_set_curlopt('CURLOPT_CONNECTTIMEOUT_MS', '10000');
  if not p_force and coalesce((select max(fetched_at) from public.treasury_prices), '-infinity') > now() - interval '12 hours' then
    perform public.log_market_refresh('treasury_prices', true, 0, 'db: fresh: nothing to fetch');
    return 0;
  end if;
  begin
    resp := extensions.http(('GET',
      'https://www.tesourotransparente.gov.br/ckan/dataset/df56aa42-484a-4a59-8184-7676580c81e3/resource/796d2059-14e9-44e3-80c9-2d9e30b405c1/download/PrecoTaxaTesouroDireto.csv',
      array[extensions.http_header('user-agent', 'Mozilla/5.0 (financeiro-pwa)')], null, null)::extensions.http_request);
    if resp.status <> 200 then
      raise exception 'Tesouro % : %', resp.status, left(resp.content, 120);
    end if;
    chunk := replace(left(resp.content, 150000), E'\r', '');
    header := lower(split_part(chunk, E'\n', 1));
    if header <> 'tipo titulo;data vencimento;data base;taxa compra manha;taxa venda manha;pu compra manha;pu venda manha;pu base manha' then
      raise exception 'cabeçalho do Tesouro mudou: %', left(header, 160);
    end if;
    with lines as (
      select l, i from regexp_split_to_table(chunk, E'\n') with ordinality as t(l, i)
    ), parsed as (
      select string_to_array(l, ';') as c
      from lines
      where i > 1 and i < (select max(i) from lines) -- sem o cabeçalho e sem a última linha, que pode estar cortada
    ), rows_ as (
      select trim(c[1]) as bond,
             to_date(trim(c[2]), 'DD/MM/YYYY') as matures_on,
             to_date(trim(c[3]), 'DD/MM/YYYY') as ref_date,
             nullif(replace(replace(trim(c[6]), '.', ''), ',', '.'), '')::numeric as buy_pu,
             nullif(replace(replace(trim(c[7]), '.', ''), ',', '.'), '')::numeric as sell_pu,
             nullif(replace(replace(trim(c[5]), '.', ''), ',', '.'), '')::numeric as sell_rate
      from parsed
      where array_length(c, 1) >= 8 and trim(c[1]) <> ''
    ), newest as (
      select *, dense_rank() over (order by ref_date desc) as day_rank from rows_
    ), ins as (
      insert into public.treasury_prices (bond, matures_on, ref_date, buy_pu, sell_pu, sell_rate, fetched_at)
        select distinct on (bond, matures_on, ref_date) bond, matures_on, ref_date, buy_pu, sell_pu, sell_rate, now()
        from newest where day_rank <= 3
        on conflict (bond, matures_on, ref_date) do update
          set buy_pu = excluded.buy_pu, sell_pu = excluded.sell_pu, sell_rate = excluded.sell_rate, fetched_at = excluded.fetched_at
        returning 1
    )
    select count(*) into n from ins;
    if n = 0 then
      raise exception 'arquivo do Tesouro sem preços';
    end if;
    perform public.log_market_refresh('treasury_prices', true, n, 'db: ok');
  exception when others then
    perform public.log_market_refresh('treasury_prices', false, 0, 'db: ' || sqlerrm);
    n := 0;
  end;
  return n;
end;
$$;

create or replace function public.refresh_market_data(p_force boolean default false)
returns void
language plpgsql
set search_path = public
as $$
begin
  perform public.refresh_market_rates(p_force);
  perform public.refresh_treasury_prices(p_force);
end;
$$;

-- Só o próprio banco (pg_cron, dono) chama; ninguém pela API.
revoke all on function public.log_market_refresh(text, boolean, integer, text) from public, anon, authenticated;
revoke all on function public.refresh_market_rates(boolean) from public, anon, authenticated;
revoke all on function public.refresh_treasury_prices(boolean) from public, anon, authenticated;
revoke all on function public.refresh_market_data(boolean) from public, anon, authenticated;

-- 5 minutos depois das horas pares de UTC (= horas ímpares de São Paulo), longe do cron do Worker, que roda na hora cheia.
select cron.schedule('market-refresh', '5 */2 * * *', 'select public.refresh_market_data()');
  $mig$;
end
$do$;
