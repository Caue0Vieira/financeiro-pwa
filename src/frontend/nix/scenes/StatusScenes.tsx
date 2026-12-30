import { Brand } from "../../components/common";
import type { RetryState } from "../retry";
import { useSceneTimeline, type Timeline } from "../stage";
import { NixBody, NixSvg } from "../NixBody";
import "../nix.css";
import "./status.css";

const asleep: Timeline<"entrada" | "repouso"> = [["entrada", .6], ["repouso", 0]];
const waking: Timeline<"volta" | "fim"> = [["volta", .7], ["fim", 0]];

/**
 * Offline screen: he dozes off with the cable unplugged. When the connection comes back
 * (`back`), it covers the app (already loading below) for 0.7 s while he plugs it in, then fades.
 * Title and text change together, so it never says "Sem conexão" once it is back.
 */
export function ConnectionScene({ back }: { back: boolean }) {
  const phase = useSceneTimeline<string>(back ? waking : asleep, back);
  return (
    <main className={`boot nix-status nxs${back ? " nix-cover" : ""}`} data-s="conexao" data-ph={phase}>
      <Brand />
      <ConnectionArt />
      {back ? (
        <h1 role="status">Conexão de volta.</h1>
      ) : (
        <>
          <h1>Sem conexão</h1>
          <p className="boot-message" role="status">Conecte-se à internet para abrir seu painel financeiro.</p>
        </>
      )}
    </main>
  );
}
/** Seconds the cover stays after the connection is back: 0.7 s scene + 0.3 s fade. */
ConnectionScene.backFor = 1;


const timelines: Record<RetryState, Timeline<string>> = {
  idle: [["entrada", .5], ["repouso", 0]],
  trying: [["tentando", 0]],
  failed: [["falha", .6], ["repouso", 0]],
  ok: [["ok", .7], ["fim", 0]],
};

/**
 * Load error: helpful, no alarm. "Tentar novamente" keeps this screen with the arrow turning
 * until the dashboard arrives (a check, then it fades over the app) or fails again (he shrugs).
 */
export function LoadErrorScene({ retry, title, message, onRetry, kept }: {
  retry: RetryState;
  /** Set when the server did not answer: it says so instead of only "could not load". */
  title?: string;
  message?: string;
  onRetry: () => void;
  /** The panel kept on this device, when there is one to fall back on. */
  kept?: { label: string; onOpen: () => void };
}) {
  const phase = useSceneTimeline(timelines[retry], retry);
  const text = retry === "trying" ? "Tentando de novo…" : retry === "ok" ? "" : message;
  return (
    <main className={`boot nix-status nxs${retry === "ok" ? " nix-cover" : ""}`} data-s="erro" data-ph={phase}>
      <Brand />
      <ErrorArt />
      <div className="boot-message">
        {title && retry !== "ok" && <h1>{title}</h1>}
        <p role="status">{text}</p>
        <button className="button" onClick={onRetry} disabled={retry === "trying" || retry === "ok"}>Tentar novamente</button>
        {kept && retry !== "ok" && <button type="button" className="text-button" onClick={kept.onOpen}>{kept.label}</button>}
      </div>
    </main>
  );
}
/** The arrow turns at least this long, so a fast answer does not flicker. */
LoadErrorScene.minTrying = .5;
/** Seconds the cover stays once loaded: 0.7 s check + 0.3 s fade. */
LoadErrorScene.okFor = 1;

function ConnectionArt() {
  return (
    <NixSvg viewBox="-10 0 43 21">
      <path className="cb" d="M6 17h1v3h-1z" />
      <g className="cabh"><path className="cb" d="M5 16h2v1h-2z" /></g>
      <path fill="#A3A9B5" d="M-9 14h4v6h-4z" />
      <path fill="#848A96" d="M-5 14h1v6h-1z" />
      <path fill="#2A2D33" d="M-5 15h1v1h-1zM-5 17h1v1h-1zM-8 15h1v1h-1z" />
      <g className="ledon"><path fill="#5EE6A8" d="M-8 15h1v1h-1z" /><path fill="#5EE6A8" fillOpacity=".3" d="M-9 14h3v3h-3z" /></g>
      <g className="plug">
        <path fill="#848A96" d="M1 14h4v5h-4z" />
        <path fill="#A3A9B5" d="M1 14h4v1h-4z" />
        <path fill="#6E7480" d="M2 17h2v1h-2z" />
        <path fill="#F2F5F8" d="M-1 15h2v1h-2zM-1 17h2v1h-2z" />
      </g>
      <g className="spark"><path fill="#5EE6A8" d="M-6 13h1v1h-1zM-3 13h1v1h-1zM-4 12h1v1h-1z" /></g>
      <NixBody />
      <g className="zz z1"><path className="zc" transform="translate(26 6)" d="M0 0h3v1h-3zM1 1h1v1h-1zM0 2h3v1h-3z" /></g>
      <g className="zz z2"><path className="zc" transform="translate(28 1)" d="M0 0h3v1h-3zM2 1h1v1h-1zM1 2h1v1h-1zM0 3h1v1h-1zM0 4h3v1h-3z" /></g>
    </NixSvg>
  );
}

function ErrorArt() {
  return (
    <NixSvg viewBox="0 0 37 21">
      <NixBody />
      <g className="icw">
        <g transform="translate(29 3)">
          <g className="ic"><path className="icp" d="M1 0h4v1h-4zM0 1h1v1h-1zM4 1h3v1h-3zM0 2h1v1h-1zM5 2h1v1h-1zM0 3h1v1h-1zM0 4h1v1h-1zM6 4h1v1h-1zM0 5h1v1h-1zM6 5h1v1h-1zM1 6h5v1h-5z" /></g>
          <g className="ckw"><path className="ck" d="M6 0h1v1h-1zM5 1h2v1h-2zM0 2h1v1h-1zM4 2h2v1h-2zM0 3h2v1h-2zM3 3h2v1h-2zM1 4h3v1h-3zM2 5h1v1h-1z" /></g>
        </g>
      </g>
    </NixSvg>
  );
}
