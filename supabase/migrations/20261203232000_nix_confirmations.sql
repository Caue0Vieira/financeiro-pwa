create table public.nix_confirmed_creations (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  proposal_id uuid not null,
  operation text not null check (operation in ('recurrence', 'card_installments')),
  payload_hash bytea not null,
  primary key (user_id, proposal_id)
);
alter table public.nix_confirmed_creations enable row level security;
grant select, insert on public.nix_confirmed_creations to authenticated;
revoke all on public.nix_confirmed_creations from anon;
create policy nix_confirmed_creations_owner on public.nix_confirmed_creations
  for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create function public.confirm_nix_creation(p_proposal uuid, p_operation text, p_payload jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.nix_confirmed_creations (proposal_id, operation, payload_hash)
  values (p_proposal, p_operation, sha256(convert_to(p_payload::text, 'UTF8')))
  on conflict (user_id, proposal_id) do nothing;
  if not found then
    if not exists (
      select 1 from public.nix_confirmed_creations
      where proposal_id = p_proposal and user_id = auth.uid()
        and operation = p_operation and payload_hash = sha256(convert_to(p_payload::text, 'UTF8'))
    ) then
      raise exception 'A proposta mudou. Peça uma nova proposta ao Nix.';
    end if;
    return;
  end if;

  if p_operation = 'recurrence' then
    perform public.save_recurrence(p_payload - 'id' - 'autoRecord', null);
  elsif p_operation = 'card_installments' then
    perform public.add_installments(
      (p_payload->>'card')::uuid, p_payload->>'description', p_payload->>'category',
      (p_payload->>'total')::bigint, (p_payload->>'count')::int, (p_payload->>'first')::date
    );
  end if;
end;
$$;
revoke all on function public.confirm_nix_creation(uuid, text, jsonb) from public, anon;
grant execute on function public.confirm_nix_creation(uuid, text, jsonb) to authenticated;
