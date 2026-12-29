-- Posição que o banco parou de informar sem mostrar o resgate: o último valor fica, com o dia em que começou.
-- Rodar antes de publicar o Worker que usa a coluna.
alter table public.investments add column if not exists bank_silent_since date;
