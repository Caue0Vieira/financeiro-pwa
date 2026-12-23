import { useState } from "react";
import type { BankConnections } from "../../contracts";
import { BankConnectionsPanel } from "../components/BankConnectionsPanel";
import { PageHeading } from "../components/common";
import type { Page } from "../types";

/** Bank connections (Meu Pluggy / Pluggy): link, sync and disconnect. Cartões stays cards-only. */
export default function OpenFinance({
  connections,
  onImported,
  showNotice,
  navigate,
}: {
  connections?: BankConnections;
  onImported: () => Promise<void>;
  showNotice: (message: string, kind?: "success" | "error") => void;
  navigate: (page: Page) => void;
}) {
  const [tab, setTab] = useState<"connections" | "config">("connections");
  return (
    <>
      <PageHeading title="Open Finance" description="Compras e movimentações dos seus bancos entram sozinhas." />
      {connections && (
        <div className="segmented open-finance-tabs" role="group" aria-label="Open Finance">
          <button type="button" aria-pressed={tab === "connections"} onClick={() => setTab("connections")}>Conexões</button>
          <button type="button" aria-pressed={tab === "config"} onClick={() => setTab("config")}>Configuração</button>
        </div>
      )}
      <BankConnectionsPanel
        connections={connections}
        onImported={onImported}
        showNotice={showNotice}
        onOpenHelp={() => navigate("profile")}
        view={tab}
        onOpenConfig={() => setTab("config")}
      />
    </>
  );
}
