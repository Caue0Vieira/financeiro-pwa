-- "Dia de aporte": o lembrete mensal para investir. É uma escolha da conta (não do aparelho), desligada
-- até a pessoa ligar. O Worker lê no cron e avisa uma vez por mês (chave no notification_log).
create table public.contribution_reminders (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  -- Dia fixo do mês (mês mais curto usa o último dia); vazio = primeira segunda-feira.
  day_of_month smallint check (day_of_month between 1 and 31),
  -- O plano da pessoa, em poucas palavras. Aparece só dentro do app, nunca na notificação.
  note text not null default '' check (length(note) <= 140),
  -- Desde quando a regra vale (São Paulo): uma data que já tinha passado quando foi escolhida não avisa.
  since date not null default (now() at time zone 'America/Sao_Paulo')::date
);
alter table public.contribution_reminders enable row level security;
create policy owner_access on public.contribution_reminders for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
revoke all on public.contribution_reminders from public, anon, authenticated;
grant select on public.contribution_reminders to authenticated;
grant insert (enabled, day_of_month, note) on public.contribution_reminders to authenticated;
grant update (enabled, day_of_month, note) on public.contribution_reminders to authenticated;
grant all on public.contribution_reminders to service_role;

-- Ligar de novo ou trocar o dia recomeça a contagem; mudar só o texto não.
create function public.date_contribution_reminder() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (new.enabled and not old.enabled) or new.day_of_month is distinct from old.day_of_month then
    new.since := (now() at time zone 'America/Sao_Paulo')::date;
  end if;
  return new;
end $$;
revoke all on function public.date_contribution_reminder() from public, anon, authenticated;
create trigger date_contribution_reminder before update on public.contribution_reminders
  for each row execute function public.date_contribution_reminder();
