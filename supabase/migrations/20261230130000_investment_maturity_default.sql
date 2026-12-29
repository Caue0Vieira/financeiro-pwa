-- "Vencimento de investimentos" passou a vir ligado. O app antigo gravava o padrão inteiro, com este aviso
-- desligado, ao ativar as notificações ou mudar qualquer chave; tira só esse false, e o aparelho passa a
-- valer o padrão. As outras preferências e quem tem true ficam como estão.
--
-- RODAR DEPOIS do Deploy do app ficar verde: o app antigo grava o false de novo.
-- Rodar de novo em seguida não muda nada. Não rodar dias depois: apagaria também quem desligou no app novo.
update public.push_subscriptions
set preferences = preferences - 'investmentMaturity'
where preferences -> 'investmentMaturity' = 'false'::jsonb;
