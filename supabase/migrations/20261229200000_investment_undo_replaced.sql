-- "Desfazer" não reabre uma posição quando outra igual entrou no lugar dela (o banco conectado de
-- novo a traz com outro id): as duas contariam. O "Já resgatei" passa a anotar as parecidas que já
-- existiam; uma parecida que apareça depois é a substituta. Só troca funções; nenhuma linha muda.

-- As posições do banco que podem ser o mesmo ativo (a regra de `lookalike` em investments.ts).
create or replace function public.lookalike_investments(p public.investments) returns setof uuid
language sql stable security invoker set search_path = '' as $$
  select i.id from public.investments i
  where i.user_id = p.user_id and i.id <> p.id and i.source = 'pluggy'
    and i.matures_on is not distinct from p.matures_on
    and (i.name = p.name or i.asset_code = p.asset_code)
    and (i.asset_code is null or p.asset_code is null or i.asset_code = p.asset_code)
    and (i.issued_on is null or p.issued_on is null or i.issued_on = p.issued_on)
    and (i.pluggy_item_id = p.pluggy_item_id or i.institution is null or p.institution is null or i.institution = p.institution)
$$;
revoke all on function public.lookalike_investments(public.investments) from public, anon, authenticated;

create or replace function public.confirm_investment_redeemed(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  update public.investments i set
    redeemed_undo = jsonb_build_object('value_cents', i.value_cents, 'gross_cents', i.gross_cents, 'as_of', i.as_of,
      'bank_silent_since', i.bank_silent_since, 'redeemed_on', today,
      'alike', (select coalesce(jsonb_agg(other), '[]'::jsonb) from public.lookalike_investments(i) other)),
    closed = true, value_cents = 0, gross_cents = 0, as_of = today, bank_silent_since = null
  where i.id = p_id and i.user_id = auth.uid() and i.source = 'pluggy' and not i.closed and i.bank_silent_since is not null;
  if not found then
    -- Repetir o toque não é erro.
    if exists (select 1 from public.investments i where i.id = p_id and i.user_id = auth.uid() and i.closed and i.redeemed_undo is not null) then
      return;
    end if;
    raise exception 'Este investimento não está esperando confirmação de resgate.' using errcode = 'P0002';
  end if;
  perform public.record_net_worth(auth.uid());
end
$$;

create or replace function public.undo_investment_redeemed(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  held public.investments;
  prior jsonb;
begin
  select * into held from public.investments i
  where i.id = p_id and i.user_id = auth.uid() and i.closed
    and (i.redeemed_undo->>'redeemed_on')::date >= (now() at time zone 'America/Sao_Paulo')::date - 7
  for update;
  prior := held.redeemed_undo;
  if prior is null then
    raise exception 'Não há resgate recente para desfazer neste investimento.' using errcode = 'P0002';
  end if;
  -- CT001: a tela mostra a mensagem.
  if exists (
    select 1 from public.investments n
    where n.id in (select public.lookalike_investments(held))
      and not coalesce(prior->'alike', '[]'::jsonb) ? n.id::text
      and (not n.closed or exists (select 1 from public.investment_valuations v where v.investment_id = n.id and v.value_cents > 0))
  ) then
    raise exception 'Este investimento já voltou como outra posição da carteira. Desfazer contaria o mesmo dinheiro duas vezes.'
      using errcode = 'CT001';
  end if;
  update public.investments i set closed = false, value_cents = (prior->>'value_cents')::bigint,
    gross_cents = (prior->>'gross_cents')::bigint, as_of = (prior->>'as_of')::date,
    bank_silent_since = (prior->>'bank_silent_since')::date, redeemed_undo = null
  where i.id = p_id and i.user_id = auth.uid();
  -- Os dias zerados pelo encerramento saem do histórico.
  delete from public.investment_valuations v
  where v.investment_id = p_id and v.user_id = auth.uid() and v.value_cents = 0 and v.snapshot_on > (prior->>'as_of')::date;
  perform public.record_net_worth(auth.uid());
end
$$;

-- "create or replace" mantém as permissões; repetidas aqui para a migration valer sozinha.
revoke all on function public.confirm_investment_redeemed(uuid), public.undo_investment_redeemed(uuid) from public, anon;
grant execute on function public.confirm_investment_redeemed(uuid), public.undo_investment_redeemed(uuid) to authenticated;
