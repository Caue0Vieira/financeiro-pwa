# Financeiro PWA

Aplicativo pessoal para acompanhar receitas, despesas, faturas, investimentos e metas. A interface usa português do Brasil e valores em reais.

## Produção

- [Abrir o Financeiro publicado](https://financeiro-pwa.cauevieira056.workers.dev/).
- A hospedagem é Cloudflare Workers. O Worker se chama `financeiro-pwa` e sua configuração fica em [`cloudflare.config.ts`](cloudflare.config.ts).
- Quando o usuário pedir o link do app rodando, use a URL de produção acima. Se o endereço mudar, confira **Domains & Routes** no painel do Worker e atualize este arquivo.
- O [`README.md`](README.md) descreve o fluxo de publicação. Para conferir o site que já está no ar, acesse a URL de produção.
- A publicação é automática: o merge na `master` dispara o workflow Deploy do GitHub ([`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)), que roda `npm test`, `npm run build` e `npx cf deploy` com os segredos do repositório. Acompanhe a execução na aba Actions. Não publique da máquina local: a CLI da Cloudflare pode estar logada em outra conta.

## Desenvolvimento

- O frontend usa React, TypeScript e Vite. Use a versão do Node indicada em [`.node-version`](.node-version) e instale as dependências com `npm ci`.
- Rode `npm run dev` para abrir o app localmente. Sem credenciais do Supabase, a demonstração usa dados fictícios e mantém as alterações em memória enquanto a página está aberta.
- Rode `npm test` para os testes de importação, do service worker e do banco com PGlite. Use `npm run build` para validar o TypeScript e gerar o pacote para a Cloudflare.

## Onde editar

- [`src/App.tsx`](src/App.tsx) gerencia sessão, seleção do backend e carregamento do painel. [`src/ui/`](src/ui/) contém as telas e os estilos principais.
- A abertura (o ícone Ascensão, com a luz que sobe pela seta) é desenhada em [`index.html`](index.html), antes de qualquer arquivo do app; a saída fica em [`public/assets/abertura-cintila-v2.js`](public/assets/abertura-cintila-v2.js) e a ligação com o app em [`src/opening.ts`](src/opening.ts). Mudou o script embutido? Atualize o hash em [`public/_headers`](public/_headers): o teste mostra qual, e o build confere a página construída.
- Ordem do CSS: o geral (importado por [`src/main.tsx`](src/main.tsx) e [`FinanceApp.tsx`](src/frontend/FinanceApp.tsx)) fica no `<body>`, depois da abertura, e o das telas preguiçosas entra sempre depois dele. Em empate de especificidade, vale o da tela. Quem garante isso no build é o `openingFirst()` do [`vite.config.ts`](vite.config.ts), e o build falha se ele deixar de funcionar: não ponha folha de estilo no `<head>` nem carregue CSS de tela por outro caminho.
- [`src/contracts.ts`](src/contracts.ts) define os contratos usados por [`src/data/demo.ts`](src/data/demo.ts) e [`src/data/supabase.ts`](src/data/supabase.ts).
- [`src/imports/`](src/imports/) contém a leitura e a revisão de extratos CSV e OFX e de faturas CSV. Use dados fictícios ao testar importações.
- [`src/worker/`](src/worker/) é o Worker da Cloudflare que responde só a `/api/*`: integração com a Pluggy (Open Finance) e o webhook, além da categorização automática ([`categorize.ts`](src/worker/categorize.ts): regras aprendidas das correções do usuário, tabela `category_rules` preenchida pelo gatilho `learn_category`, e Workers AI para o que sobra como "Sem categoria"). Os segredos ficam na Cloudflare; veja a seção Open Finance do README.
- [`public/`](public/) contém o manifesto, o service worker e a página offline. [`supabase/migrations/`](supabase/migrations/) contém o esquema e as políticas de acesso.
- Consulte [`supabase/README.md`](supabase/README.md) para mudanças em autenticação, migrações ou armazenamento. O frontend usa somente a URL e a chave publicável do Supabase. Mantenha os valores locais em `.env.local`, conforme [`.env.example`](.env.example).

## Git

- Não commite direto na `master`. Trabalhe em uma branch própria (nos agentes, com o prefixo do trilho, como `dev4/`), abra um PR e peça revisão. O merge na `master` publica em produção pelo GitHub Actions: só faça com o ok do Cauê.
- Inclua no commit somente os arquivos da alteração feita; não misture outras mudanças pendentes do working tree.
