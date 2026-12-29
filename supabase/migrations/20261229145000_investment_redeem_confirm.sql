-- "Já resgatei": o dono encerra uma posição que o banco parou de informar (bank_silent_since), e
-- pode desfazer. O que ela valia fica guardado na própria linha até o desfazer.
alter table public.investments add column if not exists redeemed_undo jsonb;

create or replace function public.confirm_investment_redeemed(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  update public.investments i set
    redeemed_undo = jsonb_build_object('value_cents', i.value_cents, 'gross_cents', i.gross_cents, 'as_of', i.as_of,
      'bank_silent_since', i.bank_silent_since, 'redeemed_on', today),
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
  prior jsonb;
begin
  select i.redeemed_undo into prior from public.investments i
  where i.id = p_id and i.user_id = auth.uid() and i.closed
    and (i.redeemed_undo->>'redeemed_on')::date >= (now() at time zone 'America/Sao_Paulo')::date - 7
  for update;
  if prior is null then
    raise exception 'Não há resgate recente para desfazer neste investimento.' using errcode = 'P0002';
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

revoke all on function public.confirm_investment_redeemed(uuid), public.undo_investment_redeemed(uuid) from public, anon;
grant execute on function public.confirm_investment_redeemed(uuid), public.undo_investment_redeemed(uuid) to authenticated;
