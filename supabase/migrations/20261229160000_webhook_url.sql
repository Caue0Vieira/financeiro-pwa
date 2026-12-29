-- URL do webhook que o dono pode rever (olho e copiar em Open Finance > Configuração). O token passa a
-- ser guardado também cifrado (AES-GCM com PLUGGY_CREDENTIALS_KEY, como o client secret); o hash
-- continua sendo o que confere cada chamada. A tabela segue sem nenhum acesso pelo navegador.
-- Só acrescenta a coluna: nenhuma linha muda. Quem já tem só o hash continua assim até gerar outra URL.
--
-- Volta atrás (depois de voltar o código): alter table public.pluggy_credentials drop column webhook_token_sealed;

alter table public.pluggy_credentials add column webhook_token_sealed text;
