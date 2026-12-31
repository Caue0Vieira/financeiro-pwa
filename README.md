# Cintila · Finanças pessoais

Controle pessoal de receitas, despesas, faturas, investimentos e metas, em português e reais.

## Abrir localmente

Use o Node.js indicado em [.node-version](.node-version) ou um patch mais recente da mesma série LTS.

```sh
npm ci
npm test
npm run dev
```

Sem credenciais do Supabase, o servidor de desenvolvimento abre uma demonstração com dados fictícios. A demonstração guarda alterações apenas enquanto a página está aberta. Use **Importar arquivos** para testar extratos localmente e **Perfil** para alternar os temas.

## Estrutura

- [src/frontend](src/frontend) reúne as telas, os componentes, os gráficos e os estilos da interface.
- [src/backend](src/backend) reúne o adaptador do Supabase e a demonstração em memória. O esquema, as regras de acesso e as funções do banco ficam em [supabase/migrations](supabase/migrations).
- [src/App.tsx](src/App.tsx) carrega a sessão e conecta os adaptadores à interface pelos tipos definidos em [src/contracts.ts](src/contracts.ts). A leitura de CSV e OFX fica em [src/imports](src/imports) e roda no navegador.
- Só a tela inicial vem no primeiro carregamento. As outras são declaradas com `lazyScreen` ([src/frontend/screen.tsx](src/frontend/screen.tsx)) em [src/frontend/FinanceApp.tsx](src/frontend/FinanceApp.tsx): baixam ao abrir ou em segundo plano, logo depois do início. Importe telas novas do mesmo jeito.

## Configurar e publicar

1. Use um projeto Supabase Free em São Paulo. Aplique a migração em [supabase/migrations](supabase/migrations) e execute os advisors.
2. Em **Authentication → Sign In / Providers**, desative inscrições e entrada anônima. Em **Authentication → Users**, crie a sua conta com e-mail e senha, e confirme o usuário pelo painel. Digite a senha diretamente no Supabase.
3. Copie [.env.example](.env.example) para `.env.local`. Preencha a URL do projeto e a chave **publishable**. Configure o endereço de produção em **Authentication → URL Configuration → Site URL**.
4. Execute os comandos abaixo. O OAuth é feito no navegador e o frontend usa apenas a chave publicável.

```sh
npm run build
npx cf deploy --dry-run
npx cf auth login
npx cf deploy
```

### Deploy automático

Cada push na `master` dispara o workflow [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml), que roda os testes, gera o build e publica com `cf deploy`. Ele também pode ser executado manualmente em **Actions → Deploy → Run workflow**. Configure estes segredos no repositório, em **Settings → Secrets and variables → Actions**:

- `VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY`: os mesmos valores do `.env.production.local`.
- `CLOUDFLARE_API_TOKEN`: token criado no painel da Cloudflare com o modelo **Edit Cloudflare Workers**.
- `CLOUDFLARE_ACCOUNT_ID` (opcional): necessário só se o token tiver acesso a mais de uma conta.

### Open Finance (Pluggy)

O Worker em [src/worker](src/worker) responde só às rotas `/api/*` e guarda as credenciais da Pluggy e a chave `service_role` do Supabase como segredos da Cloudflare. O navegador chama essas rotas com o token da sessão e nunca recebe as credenciais. As compras novas chegam pelo webhook e pelo botão **Sincronizar** na tela **Open Finance**; o passo a passo do Meu Pluggy está em **Perfil → Ajuda e suporte**.

1. Aplique a migração [20261118230000_pluggy.sql](supabase/migrations/20261118230000_pluggy.sql) no SQL Editor do Supabase.
2. Publique com `npx cf deploy` e cadastre cada segredo com o comando abaixo, colando o valor quando o terminal pedir. Não salve esses valores em arquivos do projeto.

```sh
npx cf workers secrets update SUPABASE_URL --worker financeiro-pwa
npx cf workers secrets update SUPABASE_SERVICE_ROLE_KEY --worker financeiro-pwa
npx cf workers secrets update PLUGGY_CLIENT_ID --worker financeiro-pwa
npx cf workers secrets update PLUGGY_CLIENT_SECRET --worker financeiro-pwa
npx cf workers secrets update PLUGGY_WEBHOOK_SECRET --worker financeiro-pwa
```

- `SUPABASE_URL`: a mesma URL do projeto. `SUPABASE_SERVICE_ROLE_KEY`: em **Project Settings → API Keys** (chave secreta; ignora o RLS, por isso fica só no Worker).
- `PLUGGY_CLIENT_ID` e `PLUGGY_CLIENT_SECRET`: em **Applications** no painel da Pluggy.
- `PLUGGY_WEBHOOK_SECRET`: um token aleatório de 64 caracteres. No painel da Pluggy, crie o webhook com a URL `https://<seu-worker>/api/pluggy/webhook` e o evento `all`, e em **Headers personalizados** adicione `X-Webhook-Token` com esse mesmo token. Se a sua conta tiver **Generate signing secret**, o valor `whsec_…` também funciona, sem header. O Worker recusa notificações sem um dos dois. Para gerar o token já copiado para a área de transferência:

```powershell
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); (($b | ForEach-Object { $_.ToString('x2') }) -join '') | Set-Clipboard
```

#### Pluggy Passport (padrão para uso pessoal)

O caminho recomendado é o **Acesso via API** do [Pluggy Passport](https://passport.pluggy.ai/acesso-api): o Passport cria a aplicação pessoal sozinho, sem o Dashboard. Em **Acesso via API**, ative o acesso, marque os bancos em **Conexões na API** (conexões novas não entram sozinhas), copie o Client ID e use **Gerar novo secret** (aparece uma vez). Cole os dois em **Open Finance → Configuração → Sua aplicação da Pluggy** e, para cada banco, cole o `itemId` em **Vincular conexão do Passport**. A autenticação é a mesma (`POST /auth` e `X-API-KEY`), e o acesso pessoal não lista conexões (`GET /v2/items`), por isso o `itemId` é colado à mão.

**Webhook do Passport (opcional).** A Pluggy não deixa uma chave de API criar webhook (`POST /webhooks` responde 403): ele é criado pelo usuário no Passport, em **Webhooks → Adicionar webhook**, que só pede a URL. Em **Open Finance → Configuração**, o campo da URL (`https://<seu-worker>/api/pluggy/webhook?t=<token>`) vem mascarado, com os ícones de ver e copiar; a URL só é buscada quando o dono toca num deles (`GET /api/pluggy/app/webhook-url`). O Worker guarda o hash do token (`pluggy_credentials.webhook_token_hash`, que confere cada chamada) e uma cópia cifrada com `PLUGGY_CREDENTIALS_KEY` (`webhook_token_sealed`, migration `20261229160000`); quem tinha só o hash vê o campo vazio e gera outra quando quiser. Aceita o token no cabeçalho `X-Webhook-Token` ou em `?t=` e só processa eventos de conexões com `own_app = true` do dono do token. Gerar de novo invalida a URL anterior; salvar a aplicação de novo não mexe no token quando o app não criou webhook. Sem webhook, o cron de hora par e o botão **Sincronizar** cobrem. O token fica na URL: trate a URL como senha. O Observability do Worker está com `redact_query_string`, então o `?t=` não vai para os logs.

**Trocar de conexões (fluxo oficial).** Primeiro desconecte as antigas na aba Conexões (a linha local sai; contas, cartões e lançamentos ficam), depois salve as credenciais do Passport e só então vincule os itemIds novos. A primeira sincronização de um item novo reaproveita o banco e o cartão sem vínculo do mesmo nome e não importa de novo o que já existe com a mesma data, valor e descrição (conta a repetição, para não perder duas compras iguais do mesmo dia).

#### Uma aplicação da Pluggy por usuário

O Meu Pluggy só aceita as contas do titular, então cada pessoa com conta no app precisa da própria aplicação da Pluggy (grátis, pelo Passport acima ou em [dashboard.pluggy.ai](https://dashboard.pluggy.ai)). Ela cola o Client ID e o Client Secret em **Open Finance → Sua aplicação da Pluggy**. O Worker confere as credenciais com a Pluggy, cria nessa aplicação o webhook (evento `all`, header `X-Webhook-Token` com um token novo) e guarda o segredo cifrado com AES-GCM na tabela `pluggy_credentials`, que o navegador não acessa. O token do webhook fica só como hash. Conexões novas só são feitas com a aplicação do próprio usuário. As conexões antigas, feitas com a aplicação do servidor (`PLUGGY_CLIENT_ID`, `pluggy_items.own_app = false`), continuam funcionando até o dono cadastrar essa mesma aplicação na tela: aí elas passam a usar as credenciais do banco, sem reconectar. Depois disso, apague o webhook antigo no painel da Pluggy (o de header `PLUGGY_WEBHOOK_SECRET`) e os segredos `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET` e `PLUGGY_WEBHOOK_SECRET` da Cloudflare.

1. Aplique a migração [20261122120000_pluggy_own_app.sql](supabase/migrations/20261122120000_pluggy_own_app.sql).
2. Cadastre o segredo `PLUGGY_CREDENTIALS_KEY`, com 32 bytes aleatórios em hex (o mesmo comando do token acima gera um valor válido). Trocar essa chave invalida as aplicações já salvas: cada pessoa precisa cadastrar a dela de novo.

```sh
npx cf workers secrets update PLUGGY_CREDENTIALS_KEY --worker financeiro-pwa
```

Para trocar de aplicação ou removê-la, desconecte antes os bancos feitos com ela. O cron continua sincronizando uma conexão por vez, de qualquer usuário. Com mais conexões, cada uma demora mais para ser sincronizada pelo backup, mas o webhook continua chegando na hora.

### Contas e convites

As inscrições continuam desativadas no Supabase: só entra quem recebe um convite. Cada pessoa vê apenas os próprios dados (RLS em todas as tabelas).

1. Aplique a migração [20261211120000_ai_daily_quota.sql](supabase/migrations/20261211120000_ai_daily_quota.sql). Ela cria a cota diária do Nix por usuário (40 perguntas por dia, no horário de Brasília; constante `nixDailyLimit` em [src/worker/account.ts](src/worker/account.ts)). Sem a migração, o Nix continua respondendo, mas sem limite.
2. Cadastre quem pode convidar, com os e-mails separados por vírgula:

```sh
npx cf workers secrets update ADMIN_EMAILS --worker financeiro-pwa
```

3. Em **Authentication → URL Configuration**, deixe a **Site URL** com o endereço de produção e inclua esse endereço em **Redirect URLs**.

Quem é admin vê **Perfil → Convidar pessoas**: digita o e-mail e recebe um link de uso único para mandar por WhatsApp ou outro app. Quem abre o link cria a própria senha. Se o e-mail já tiver conta, o link serve para criar uma senha nova, o que resolve o "esqueci a senha" sem depender de e-mail.

O botão **Esqueci a senha** do login usa o envio de e-mail do Supabase. O SMTP padrão só entrega para os membros da equipe do projeto e tem limite baixo por hora, então para outras pessoas configure um SMTP próprio em **Authentication → Emails → SMTP Settings** (por exemplo, Resend). Até lá, gere o link pelo convite.

Em **Perfil → Segurança e privacidade → Excluir minha conta**, a pessoa confirma com a senha. O Worker remove as conexões e o webhook na Pluggy, os comprovantes e a foto no Storage e depois o usuário; as tabelas saem em cascata.

No iPhone, abra o endereço publicado no Safari. Toque em **Compartilhar → Adicionar à Tela de Início** e ative **Abrir como App da Web** quando essa opção aparecer.

### Notificações push

O Worker envia avisos por Web Push (VAPID): conta vencendo amanhã, fatura fechando em 2 dias, gasto alto que chegou pela Pluggy categoria (ou o mês) que passou de 80% e de 100% do limite e banco que pediu nova autorização ou parou de atualizar (na hora quando depende de você; depois de 24 h com erro ou 48 h sem sincronizar nos outros casos). Cada aparelho ativa em **Perfil → Notificações** e escolhe os avisos. No iPhone e no iPad, o push só funciona com o app instalado na tela de início.

1. Aplique a migração [20261121130000_push_notifications.sql](supabase/migrations/20261121130000_push_notifications.sql) no SQL Editor do Supabase. Ela cria as inscrições, o registro do que já foi avisado e os limites por categoria (editados em **Orçamento → Limites por categoria**).
2. Gere o par de chaves com `node scripts/vapid-keys.mjs` e cadastre os dois valores como segredos, colando cada um quando o terminal pedir. A chave pública não é secreta (o app a lê em `/api/push/key`), mas fica junto da privada para as duas não se separarem. Trocar as chaves invalida as inscrições: cada aparelho precisa ativar de novo.

```sh
npx cf workers secrets update VAPID_PUBLIC_KEY --worker financeiro-pwa
npx cf workers secrets update VAPID_PRIVATE_KEY --worker financeiro-pwa
```

O cron de hora em hora reveza o trabalho por causa do limite de 50 subrequisições do plano gratuito: nas horas pares (horário de Brasília) faz o backup do webhook da Pluggy e nas ímpares envia os avisos, entre 7h e 22h. Sem nenhum aparelho inscrito, o sync roda em todas as horas. O gasto alto também é avisado logo depois do webhook da Pluggy.

### Patrimônio total

Contas + investimentos + dinheiro guardado no banco (cofrinhos) − o que já foi gasto nos cartões, só com bancos e cartões ligados ao Open Finance ([src/netWorth.ts](src/netWorth.ts)). Um gatilho em `pluggy_items` guarda o total do dia a cada sincronização, sem chamada extra do Worker; a evolução começa no dia em que a migração [20261223180000_net_worth_bank_problems.sql](supabase/migrations/20261223180000_net_worth_bank_problems.sql) é aplicada. A mesma migração anota desde quando uma conexão está com problema, para o aviso de banco parado.

**Guardado.** O valor das reservas vem na própria leitura das contas, quando o banco informa (`bankData.reservedBalances`), e fica fora do saldo disponível e da sobra do mês. Uma leitura sem a informação mantém o último valor, com a data, e o total aparece como incompleto até o banco informar de novo. A reserva que o banco também manda como CDB, ou que ele passa a incluir no saldo, não é somada de novo. Aplique a migração [20261231120000_guarded_money.sql](supabase/migrations/20261231120000_guarded_money.sql) (conferência e volta em [supabase/manual](supabase/manual)); sem ela o app continua funcionando sem o Guardado.

### Resumo mensal

No dia 1, a partir das 9h, o cron gera o resumo do mês anterior de cada usuário com lançamentos (com os dias 2 e 3 de reserva, se algo falhar): entradas, saídas, saldo, as 3 categorias que mais cresceram, a meta de economia do mês (definida pelo cartão do resumo) e o maior gasto. Os números vêm de [src/summary.ts](src/summary.ts); o Workers AI só escreve um comentário curto e, se a resposta trouxer qualquer número, o app usa um texto próprio. O resumo aparece como cartão no painel, fica no histórico em **Orçamento e Análise → Análise** e chega como push. Aplique a migração [20261121140000_monthly_summaries.sql](supabase/migrations/20261121140000_monthly_summaries.sql); não há segredo novo.

### Assinaturas

A tela **Assinaturas** (em **Mais**) encontra cobranças recorrentes nos últimos 13 meses ([src/subscriptions.ts](src/subscriptions.ts)): o mesmo estabelecimento (descrição normalizada, sem códigos como `PG *`), com valor parecido (±15% de uma cobrança para a seguinte) e intervalo mensal ou anual. Mostra o custo por mês e por ano, marca as novas e as que ficaram mais caras e manda push nesses casos. Cada escolha ("É assinatura" ou "Ignorar") fica guardada por estabelecimento e vale para as próximas detecções. Aplique a migração [20261121160000_subscription_detector.sql](supabase/migrations/20261121160000_subscription_detector.sql).

### Lançamento rápido

No chat do assistente, frases como "gastei 45 no ifood ontem no nubank", "paguei 23,90 de uber no pix", "recebi 300 de freela" ou "comprei uma TV de 3 mil em 10x no inter" viram um cartão de cadastro para conferir e confirmar. O app entende valor, data (hoje, ontem, dia 12, 12/11, "na sexta"), cartão ou conta e estabelecimento sozinho, sem a IA ([parseQuickEntry](src/frontend/assistantActions.ts)), então funciona também na demonstração; frases fora desse padrão seguem para a IA, que pode propor o mesmo cadastro. No app instalado, segure o ícone e toque em **Novo gasto** para abrir o lançamento direto.

### Investimentos automáticos (Open Finance)

Nada precisa ser cadastrado. A cada sincronização (cron de hora em hora, webhook da Pluggy e **Sincronizar**), o Worker lê `/investments?itemId` e `/investments/{id}/transactions` de cada conexão ([investments.ts](src/worker/investments.ts)) e grava em `investments` e `investment_movements`, usando o id da Pluggy como chave (repetir a sincronização atualiza, não duplica). Classe, vencimento, valor aplicado, indexador e taxa vêm sozinhos dos campos da Pluggy. O que o usuário cadastrou à mão (`source = 'manual'`) não é tocado.

O Open Finance envia `amountProfit`, `annualRate` e as rentabilidades como `null`, então o app calcula ([src/investments/](src/investments/), regras portadas do Carteirada, veja [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)): renda fixa na curva (CDI, Selic, IPCA+ e prefixado, dias úteis ANBIMA) com o IR regressivo, Tesouro a preço de mercado e a rentabilidade mês a mês contra o CDI. CDI, Selic e IPCA vêm da API pública do Banco Central e os preços do Tesouro do Tesouro Transparente; o Worker os guarda em `market_rates` e `treasury_prices` (sem chave nem segredo).

Se uma conexão foi feita sem o produto de investimentos, a sincronização marca `pluggy_items.investments_status = 'reconnect'` e o app mostra, em Investimentos e em Conexões, "Atualize esta conexão no Pluggy Passport e toque em Sincronizar". É um passo único.

**Conectar o banco de novo.** Os mesmos investimentos podem voltar com outro id. A posição antiga só é trocada pela nova quando dá para ter certeza (mesma quantidade do mesmo código, mesma data de emissão, ou a antiga sumindo no momento em que a nova chega). Na dúvida, nada é encerrado: a nova fica fora da carteira, a sincronização avisa, e ela entra quando a dúvida acaba (a antiga volta a ser informada, o dono confirma o resgate ou desconecta a conexão antiga). Atualizar a conexão existente no Passport é melhor que **Desconectar**, que apaga as posições dela e o histórico. Depois que a nova entra, o **Desfazer** de um resgate confirmado na antiga é recusado, para o dinheiro não contar duas vezes (migration `20261229200000_investment_undo_replaced.sql`). O **Desfazer** também deixa de existir quando o banco volta a informar a posição (`20261229220000_investment_undo_reopened.sql`). Uma conexão antiga que ainda manda, sem valor, um id que já passou para a nova não tira nada dela.

O saldo mostrado é o líquido de IR e IOF (`balance`). O valor bruto (`amount`) fica em `gross_cents` e só entra na comparação com o CDI, que também é bruto. O ganho no período não conta aportes, resgates nem o saldo que já existia quando um banco foi conectado.

Antes de publicar, aplique as migrações `20261221120000_investments_pluggy.sql` e `20261223120000_investment_gross_value.sql` no Supabase. Sem a segunda, a sincronização dos investimentos falha.

### Nix e investimentos

Na carteira, cadastre classe, ticker ou CNPJ, vencimento e prazo de resgate. Em **Plano de investimentos**, defina objetivo, prazo, tolerância a oscilações, percentuais por classe e uma lista de ativos. Registre aportes, resgates e proventos retirados da carteira em **Movimentações**. Atualize as avaliações de saldo para estimar o resultado entre datas. O resultado considera apenas os fluxos registrados entre as avaliações.

No chat, experimente “vê se dah pra botá 1k em ações mes q vem”, “onde aportar R$ 1.000 seguindo meu plano”, “e se minha carteira cair 20%” ou “registra um aporte de 250 em PETR4”. As gravações pelo Nix exigem confirmação no cartão. Para alertas de vencimento, habilite **Perfil → Notificações → Vencimento de investimentos**.

Antes de publicar, aplique no Supabase as migrações de investimentos e confirmação do Nix de 03/12/2026, em ordem. Para ampliar a cobertura de mercado, configure o segredo `BRAPI_TOKEN` no Worker. A disponibilidade de fundos, Tesouro e fundamentos depende do plano no provedor. CDBs, LCIs e LCAs ofertados pela instituição podem ser comparados com as condições fornecidas pelo usuário.

O prompt mestre fica em [assistantPrompt.ts](src/worker/assistantPrompt.ts). Consultas locais evitam chamar Workers AI. As demais enviam o contexto por assunto. O Worker registra em `nix.chat` caracteres de entrada, quantidade de resultados, duração e tokens quando o provedor os retorna. As métricas excluem mensagens, valores financeiros e credenciais.

### Exportar dados

Em **Perfil → Exportar dados**: a planilha CSV de qualquer período (data, descrição, valor, tipo, categoria, situação, conta ou cartão, fatura, parcela e tags; separada por `;`, com vírgula decimal, abre direto no Excel em português) e o extrato de um mês em PDF, com totais, gastos por categoria e todos os lançamentos. Os dois arquivos são gerados no aparelho ([src/frontend/exports.ts](src/frontend/exports.ts) e um gerador de PDF mínimo em [src/frontend/pdf.ts](src/frontend/pdf.ts)), sem biblioteca nem servidor.

### Comprovantes

Ao abrir um lançamento salvo, a seção **Comprovantes** anexa fotos ou PDFs. A foto é reduzida no aparelho antes do envio (até 1600 px, JPEG, com uma miniatura de 320 px) e o PDF vai como está, até 5 MB. Os arquivos ficam no bucket privado `receipts` do Supabase Storage, sob o prefixo do `user_id` (como o avatar), e saem junto quando o lançamento é excluído. Aplique a migração [20261121170000_receipts.sql](supabase/migrations/20261121170000_receipts.sql); ela cria o bucket e as políticas.

### Tags e busca avançada

Cada lançamento aceita até 10 tags livres (campo **Tags** no editor; ficam em minúsculas, sem `#`). Em **Transações → Buscar**, o texto procura na descrição, na categoria e nas tags; em **Filtros** dá para combinar faixa de valor (sem importar o sinal), período, conta ou cartão, categoria e tag, e **Buscar em todos os meses** traz até 200 resultados com o total. **Análise** mostra os gastos por tag no período. Aplique a migração [20261121180000_tags.sql](supabase/migrations/20261121180000_tags.sql).

## Arquivos de importação

- Para o extrato da conta, selecione o CSV do Inter ou um OFX bancário. Revise períodos, tipos, categorias e possíveis duplicatas.
- Para a fatura CSV, selecione o apelido do cartão, o mês com vencimento e o mapeamento das colunas. Revise os vínculos sugeridos com parcelas existentes.
- Cadastre cartões em **Cartões**, com um banco ou como avulsos. Em **Contas a pagar → Faturas do cartão → Vincular pagamento**, associe os pagamentos do extrato. O indicador **A pagar** acompanha o saldo restante.

O arquivo original é lido no navegador. Após você confirmar, só os lançamentos revisados e os metadados necessários à deduplicação e cobertura são enviados ao Supabase.

## Validação

`npm test` executa testes do leitor CSV/OFX e da migração com papéis simulados de Supabase no Postgres do PGlite. Antes de usar dados pessoais, valide login, avatar, isolamento e advisors no projeto hospedado. Para medir a meta de 500 ms, use o menu **Perfil → Medir API do painel** no iPhone conectado, uma vez em Wi‑Fi e outra em 4G, e compare o p95 reportado.
