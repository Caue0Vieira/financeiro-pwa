-- O "Desfazer" de um resgate confirmado só existe enquanto a posição está encerrada. Se o banco volta
-- a informá-la, o que ficou guardado deixa de valer: sem isso o "Desfazer" reapareceria quando o
-- banco a encerrasse e traria de volta um dinheiro que já saiu.
create or replace function public.drop_redeemed_undo() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.redeemed_undo := null;
  return new;
end
$$;
revoke all on function public.drop_redeemed_undo() from public, anon, authenticated;

drop trigger if exists drop_redeemed_undo on public.investments;
create trigger drop_redeemed_undo before update on public.investments
for each row when (not new.closed and new.redeemed_undo is not null)
execute function public.drop_redeemed_undo();

-- Posição já reaberta antes desta migration.
update public.investments set redeemed_undo = null where not closed and redeemed_undo is not null;
