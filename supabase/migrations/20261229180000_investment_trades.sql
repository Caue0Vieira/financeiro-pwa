-- Preço médio e compras: o que a Pluggy informa em cada movimentação (quantidade, preço por unidade,
-- valor bruto, taxas e o tipo original) e o custo que o banco informa na posição (amountOriginal),
-- separado de contributed_cents, que às vezes é somado das movimentações. history_gap marca a posição
-- com alguma compra, venda ou transferência que não pôde ser guardada (sem valor): o histórico dela
-- não vale para o preço médio. Um gatilho impede que uma releitura sem quantidade ou preço apague os
-- já lidos. Só acrescenta colunas vazias: a próxima sincronização as preenche. Quem lê e grava
-- continua o mesmo (RLS do dono).
-- Aplicar ANTES de publicar o código: o Worker grava nestas colunas.
--
-- Volta atrás (depois de voltar o código):
--   alter table public.investment_movements drop column pluggy_type, drop column quantity,
--     drop column unit_price, drop column gross_cents, drop column fees_cents;
--   alter table public.investments drop column bank_cost_cents, drop column history_gap;
--   (antes das colunas: drop trigger keep_movement_units on public.investment_movements;
--    drop function public.keep_movement_units();)

alter table public.investment_movements
  add column pluggy_type text check (char_length(pluggy_type) <= 40),
  add column quantity numeric check (quantity >= 0),
  add column unit_price numeric check (unit_price >= 0),
  add column gross_cents bigint check (gross_cents >= 0),
  add column fees_cents bigint check (fees_cents >= 0);

alter table public.investments
  add column bank_cost_cents bigint check (bank_cost_cents >= 0),
  add column history_gap boolean;

create function public.keep_movement_units() returns trigger language plpgsql set search_path = '' as $$
begin
  new.quantity := coalesce(nullif(new.quantity, 0), old.quantity);
  new.unit_price := coalesce(nullif(new.unit_price, 0), old.unit_price);
  return new;
end;
$$;

create trigger keep_movement_units before update on public.investment_movements
  for each row execute function public.keep_movement_units();
