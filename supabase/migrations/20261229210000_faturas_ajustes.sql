-- Conta grande demais para uma execução: parte do histórico não entrou. Fica marcado enquanto a conexão existir.
alter table public.pluggy_accounts add column history_incomplete boolean not null default false;

-- Desfazer o vencimento vale também quando o dia já voltou sozinho (15, 14 e 15 de novo): deixa de ser trocado.
create or replace function public.undo_card_due_day(p_card uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare before jsonb;
begin
  select f.old into before from public.data_fixes f
  join public.cards c on c.id = f.row_id and c.user_id = f.user_id and c.due_day_source = 'bills'
  where f.fix = 'due_day_bills' and f.row_id = p_card and f.user_id = auth.uid();
  if before is null then raise exception 'Não há ajuste de vencimento para desfazer.'; end if;
  perform set_config('nitido.keep_closing_source', 'on', true);
  update public.cards set due_day = (before->>'due_day')::int, due_day_source = 'user',
    closing_day = case when closing_day_source = 'estimate' then (before->>'closing_day')::int else closing_day end
  where id = p_card and user_id = auth.uid();
  perform set_config('nitido.keep_closing_source', '', true);
end $$;
