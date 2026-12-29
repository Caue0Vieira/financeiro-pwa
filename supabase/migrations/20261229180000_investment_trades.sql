-- Preço médio e compras: o que a Pluggy informa em cada movimentação (quantidade, preço por unidade,
-- valor bruto, taxas e o tipo original) e o custo que o banco informa na posição (amountOriginal),
-- separado de contributed_cents, que às vezes é somado das movimentações. Só acrescenta colunas
-- vazias: a próxima sincronização as preenche. Quem lê e grava continua o mesmo (RLS do dono).
-- Aplicar ANTES de publicar o código: o Worker grava nestas colunas.
--
-- Volta atrás (depois de voltar o código):
--   alter table public.investment_movements drop column pluggy_type, drop column quantity,
--     drop column unit_price, drop column gross_cents, drop column fees_cents;
--   alter table public.investments drop column bank_cost_cents;

alter table public.investment_movements
  add column pluggy_type text check (char_length(pluggy_type) <= 40),
  add column quantity numeric check (quantity >= 0),
  add column unit_price numeric check (unit_price >= 0),
  add column gross_cents bigint check (gross_cents >= 0),
  add column fees_cents bigint check (fees_cents >= 0);

alter table public.investments add column bank_cost_cents bigint check (bank_cost_cents >= 0);
