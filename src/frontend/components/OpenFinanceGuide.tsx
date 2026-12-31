import { Icon } from "./common";

/** Step-by-step for connecting banks through the Pluggy Passport (personal API access, free), a screen of Ajuda e suporte. */
export function OpenFinanceGuide({ onOpenConnections }: { onOpenConnections: () => void }) {
  return (
    <>
      <section className="panel cfg-card">
        <p>
          As compras do cartão e as movimentações da conta entram sozinhas. Usa o Pluggy Passport, grátis para uso pessoal.
        </p>
        <ol className="cfg-steps">
          <li>
            <span>
              Em <strong>passport.pluggy.ai</strong>, entre e conecte os seus bancos na <strong>Carteira</strong>. Se aparecer
              "Reconexão necessária", atualize no Passport e toque em <strong>Sincronizar</strong> aqui.
            </span>
          </li>
          <li>
            <span>
              Abra <strong>Acesso via API</strong>, ative o acesso e marque cada banco em <strong>Conexões na API</strong>.
              Conexões novas não entram sozinhas.
            </span>
          </li>
          <li>
            <span>
              Copie o <strong>Client ID</strong>, toque em <strong>Gerar novo secret</strong> e copie o secret (aparece uma vez
              só). Cole os dois em <strong>Open Finance → Configuração</strong>.
            </span>
          </li>
          <li>
            <span>
              Em <strong>Conexões na API</strong>, espere aparecer <strong>Disponível na API</strong> e copie o{" "}
              <strong>itemId</strong> de cada banco.
            </span>
          </li>
          <li>
            <span>
              Em <strong>Open Finance → Configuração</strong>, cole o itemId em <strong>Vincular conexão do Passport</strong> e
              toque em <strong>Vincular</strong>. Repita para cada banco.
            </span>
          </li>
          <li>
            <span>
              Opcional, para as compras chegarem na hora: em <strong>Open Finance → Configuração</strong>, copie a URL do
              webhook (se o campo estiver vazio, toque em <strong>Gerar</strong>). No Passport, abra <strong>Webhooks</strong> →{" "}
              <strong>Adicionar webhook</strong> e cole a URL.
            </span>
          </li>
        </ol>
      </section>
      <button type="button" className="button cfg-wide" onClick={onOpenConnections}>
        <Icon name="bank" size={17} /> Abrir Open Finance
      </button>
    </>
  );
}

const problems = [
  ['"Conexão não encontrada"', "O itemId foi copiado errado, o banco não está marcado em Conexões na API ou o Client ID é de outra aplicação."],
  ['"Precisa reconectar"', "Reconecte o banco no Passport, confira que ele continua marcado em Conexões na API e toque em Sincronizar. Se o itemId mudar, vincule o novo."],
  ["Trocou o secret", "Gere o secret novo no Passport e salve a aplicação de novo. O webhook continua o mesmo."],
  ["Compras que não aparecem", "Transações pendentes entram só depois de confirmadas pelo banco."],
];

/** What may go wrong with the connections, the other screen of Ajuda e suporte. */
export function OpenFinanceProblems() {
  return (
    <>
      {problems.map(([title, text]) => (
        <section className="panel cfg-card" key={title}>
          <h2>{title}</h2>
          <p>{text}</p>
        </section>
      ))}
    </>
  );
}
