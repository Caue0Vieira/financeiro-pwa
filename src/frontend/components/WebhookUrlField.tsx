import { useEffect, useState } from "react";
import type { BankConnections } from "../../contracts";
import { Icon } from "./common";

const mask = "•".repeat(32);
const reason = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

/**
 * The webhook URL the owner pastes in the Pluggy Passport. It works as a password, so it stays
 * masked and is only fetched when they tap to see or copy it. Making another one asks first,
 * because the previous URL stops working.
 */
export function WebhookUrlField({ connections, stored, onChanged, showNotice }: {
  connections: BankConnections;
  /** Whether the server keeps a URL that can be shown again. */
  stored: boolean;
  onChanged: () => Promise<void>;
  showNotice: (message: string, kind?: "success" | "error") => void;
}) {
  /** Known only after the owner asked for it (or just made it). */
  const [url, setUrl] = useState<string>();
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const has = stored || Boolean(url);
  // Without a stored copy a URL just made can't be fetched again, so it is shown right away.
  const visible = Boolean(url) && (shown || !stored);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const fetchUrl = async () => {
    if (url) return url;
    const found = await connections.storedWebhookUrl();
    setUrl(found);
    return found;
  };

  async function toggle() {
    if (visible) return setShown(false);
    try {
      await fetchUrl();
      setShown(true);
    } catch (error) {
      showNotice(reason(error, "Não foi possível mostrar a URL."), "error");
    }
  }

  function copy() {
    const text = fetchUrl();
    // Safari only lets a tap write to the clipboard if the write starts inside it: hand it the promise.
    const written = typeof ClipboardItem === "function" && navigator.clipboard?.write
      ? navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((value) => new Blob([value], { type: "text/plain" })) })])
      : text.then((value) => navigator.clipboard.writeText(value));
    written.then(
      () => setCopied(true),
      () => text.then(
        () => {
          setShown(true);
          showNotice("Não foi possível copiar. Selecione a URL e copie à mão.", "error");
        },
        (error) => showNotice(reason(error, "Não foi possível copiar a URL."), "error"),
      ),
    );
  }

  async function generate() {
    setBusy(true);
    try {
      setUrl(await connections.webhookUrl());
      setShown(false);
      setConfirming(false);
      setCopied(false);
      await onChanged();
      showNotice("URL nova gerada. Cole no Passport, em Webhooks.");
    } catch (error) {
      showNotice(reason(error, "Não foi possível gerar a URL."), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="webhook-row">
        <div className="webhook-field">
          <input
            readOnly
            aria-label="URL do webhook"
            value={visible ? url : has ? mask : ""}
            placeholder="Sem URL guardada"
            onFocus={(event) => event.currentTarget.select()}
          />
          {has && (
            <>
              <button type="button" className="icon-button" aria-label="Mostrar URL do webhook" aria-pressed={visible} title={visible ? "Ocultar" : "Mostrar"} onClick={() => void toggle()}>
                <Icon name={visible ? "eyeOff" : "eye"} size={18} />
              </button>
              <button type="button" className="icon-button" aria-label="Copiar URL do webhook" title="Copiar" onClick={copy}>
                <Icon name={copied ? "check" : "copy"} size={18} />
              </button>
            </>
          )}
          <span role="status">{copied && <span className="webhook-copied">Copiado</span>}</span>
        </div>
        <button
          type="button"
          className={has ? "button secondary icon-only" : "button secondary"}
          aria-label={has ? "Gerar outra URL do webhook" : "Gerar URL do webhook"}
          title={has ? "Gerar de novo" : "Gerar URL"}
          aria-expanded={confirming}
          disabled={busy}
          // A new application has no URL anybody pasted; a kept hash may have one, so ask first.
          onClick={() => setConfirming((open) => !open)}
        >
          <Icon name="refresh" size={18} />
          {!has && " Gerar"}
        </button>
      </div>
      {confirming && (
        <div className="webhook-confirm" role="group" aria-label="Confirmar nova URL">
          <p className="subtle">Gerar outra URL? Se você já colou uma no Passport, ela para de funcionar.</p>
          <button type="button" className="button secondary" disabled={busy} onClick={() => setConfirming(false)}>Cancelar</button>
          <button type="button" className="button" disabled={busy} onClick={() => void generate()}>{busy ? "Gerando…" : "Gerar"}</button>
        </div>
      )}
    </>
  );
}
