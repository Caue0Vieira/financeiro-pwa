import { Icon } from "./common";

/** Step-by-step for connecting banks through the Pluggy Passport (personal API access, free), shown in Ajuda e suporte. */
export function OpenFinanceGuide({ onOpenConnections }: { onOpenConnections: () => void }) {
  return (
    <div className="open-finance-guide">
      <h3>Conectar seus bancos (Open Finance)</h3>
      <p className="subtle">
        As compras do cartão e as movimentações da conta entram sozinhas, já na fatura certa. Usa o Pluggy Passport, que é
        grátis para uso pessoal (só das suas contas).
      </p>
      <ol>
        <li>
          Em <strong>passport.pluggy.ai</strong>, entre e conecte os seus bancos na <strong>Carteira</strong>. Cada banco
          precisa ficar conectado; se aparecer "Reconexão necessária", atualize a conexão no Passport e depois toque em{" "}
          <strong>Sincronizar</strong> aqui.
        </li>
        <li>
          Abra <strong>Acesso via API</strong> e ative o acesso. Escolha os bancos em <strong>Conexões na API</strong>:
          conexões novas não entram sozinhas, marque cada uma que quiser usar.
        </li>
        <li>
          Copie o <strong>Client ID</strong>, toque em <strong>Gerar novo secret</strong> e copie o secret (ele aparece uma
          vez só). Cole os dois em <strong>Open Finance → Configuração → Sua aplicação da Pluggy</strong>.
        </li>
        <li>
          Em <strong>Conexões na API</strong>, espere aparecer <strong>Disponível na API</strong> e copie o{" "}
          <strong>itemId</strong> de cada banco. Ele tem o formato <code>00000000-0000-0000-0000-000000000000</code>.
        </li>
        <li>
          Na tela <strong>Open Finance → Configuração</strong> (no menu lateral ou em <strong>Mais</strong>, no celular),
          cole o itemId em <strong>Vincular conexão do Passport</strong> e toque em <strong>Vincular</strong>. Repita para
          cada banco.
        </li>
        <li>
          Opcional, para as compras chegarem na hora: em <strong>Open Finance → Configuração</strong>, copie a URL do
          webhook (se o campo estiver vazio, toque em <strong>Gerar</strong>). No Passport, abra <strong>Webhooks</strong> →{" "}
          <strong>Adicionar webhook</strong> e cole a URL.
        </li>
      </ol>
      <p className="subtle">
        Depois disso, os dados atualizam sozinhos uma vez por dia pela Pluggy. <strong>Sincronizar</strong> traz na hora o
        que a Pluggy já tem.
      </p>
      <details className="form-details">
        <summary>Se algo der errado</summary>
        <ul>
          <li>
            <strong>"Conexão não encontrada"</strong>: o itemId foi copiado errado, o banco não está marcado em Conexões na
            API ou o Client ID é de outra aplicação.
          </li>
          <li>
            <strong>Banco com "Precisa reconectar"</strong>: reconecte o banco no Passport, confira que ele continua marcado
            em Conexões na API e toque em Sincronizar. Se o itemId mudar, vincule o novo.
          </li>
          <li>
            <strong>Trocou o secret</strong>: gere o secret novo no Passport e salve a aplicação de novo; o webhook continua o
            mesmo.
          </li>
          <li>
            <strong>Compras que não aparecem</strong>: transações pendentes entram só depois de confirmadas pelo banco.
          </li>
        </ul>
      </details>
      <button type="button" className="button secondary" onClick={onOpenConnections}>
        <Icon name="bank" size={15} /> Abrir Open Finance
      </button>
    </div>
  );
}
