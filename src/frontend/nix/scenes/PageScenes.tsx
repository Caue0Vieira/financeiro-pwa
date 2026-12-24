import { useEffect, type CSSProperties, type ReactNode } from "react";
import { useHideBubble, useSceneTimeline, useTimeline, type Timeline } from "../stage";
import { NixBody, NixSvg } from "../NixBody";
import "../nix.css";
import "./pages.css";

const peek: Timeline<"entrada" | "repouso"> = [["entrada", .7], ["repouso", 0]];

/**
 * Empty list (the whole screen is empty): he peeks out of a box with the list's label.
 * `con` (bills) uses the compact version beside the text, so the page does not grow.
 */
export function EmptyScene({ kind, children }: { kind: "mov" | "con" | "ass"; children: ReactNode }) {
  const phase = useSceneTimeline(peek);
  // While the cover is up the bubble is left alone: a flight never aims at a hidden one.
  useHideBubble(phase !== "espera");
  return (
    <div className={`nxs nix-empty${kind === "con" ? " is-compact" : ""}`} data-s="vazia" data-k={kind} data-ph={phase}>
      <EmptyArt />
      {children}
    </div>
  );
}

const party: Timeline<"festa" | "saida" | "fim"> = [["festa", 1.6], ["saida", .4], ["fim", 0]];

/** "Meta batida!" seal over the goal row for 1.6 s. The screen puts the status line outside the row. */
export function GoalParty({ name, onEnd }: { name: string; onEnd: () => void }) {
  const phase = useTimeline(party);
  useHideBubble(phase !== "fim");
  useEffect(() => { if (phase === "fim") onEnd(); }, [phase, onEnd]);
  if (phase === "fim") return null;
  return (
    <span className="nxs nix-goal" data-s="meta" data-ph={phase} aria-hidden="true">
      <span className="pty">
        <GoalArt />
        <span className="ptx"><b>Meta batida!</b><span>{name}</span></span>
      </span>
    </span>
  );
}

const cheer: Timeline<"entrada" | "festa" | "repouso" | "saida" | "fim"> = [
  ["entrada", .6], ["festa", .8], ["repouso", 3], ["saida", .3], ["fim", 0],
];

/** Import finished: small and happy next to the summary, then he leaves and the bubble returns. */
export function ImportDone({ children }: { children: ReactNode }) {
  const phase = useTimeline(cheer);
  useHideBubble(phase !== "fim");
  return (
    <p role="status" className="nix-import">
      {phase !== "fim" && <span className="nxs" data-s="importacao" data-ph={phase} aria-hidden="true"><ImportArt /></span>}
      <span>{children}</span>
    </p>
  );
}

/** The label on the box: coin (activity), barcode (bills), cycle (subscriptions). */
function EmptyArt() {
  return (
    <NixSvg viewBox="3 3 26 21">
      <NixBody tail={false} rim />
      <g className="bx">
        <path className="sh" d="M5 12h22v1h-22z" />
        <path className="s2" d="M6 13h20v9h-20z" />
        <path className="s1" d="M6 13h1v9h-1zM25 13h1v9h-1z" />
        <path className="sd" d="M6 22h20v1h-20z" />
        <path className="d1" d="M10 14h12v7h-12z" />
        <g className="gl g-mov"><path className="d2" d="M14 15h4v1h-4zM13 16h6v1h-6zM13 17h6v1h-6zM13 18h6v1h-6zM14 19h4v1h-4z" /><path fill="#F2F5F8" fillOpacity=".7" d="M14 16h1v1h-1z" /></g>
        <g className="gl g-con"><path className="d2" d="M12 15h1v5h-1zM14 15h2v5h-2zM17 15h1v5h-1zM19 15h1v5h-1z" /></g>
        <g className="gl g-ass"><path className="d2" d="M14 15h4v1h-4zM13 16h1v1h-1zM17 16h2v1h-2zM13 17h1v1h-1zM13 18h1v1h-1zM18 18h1v1h-1zM14 19h4v1h-4z" /></g>
      </g>
    </NixSvg>
  );
}

const confetti: [cls: string, x: number, y: number, dx: number, dy: number, delay: number][] = [
  ["c1", 15, 7, -12, -5, 0], ["c2", 17, 7, 11, -6, .02], ["c3", 14, 6, -6, -7, .04], ["c4", 18, 6, 6, -7, .01],
  ["c2", 13, 9, -13, 0, .06], ["c1", 19, 9, 12, 1, .03], ["c4", 15, 5, -3, -4, .05], ["c3", 17, 5, 3, -5, .07],
  ["c4", 12, 8, -9, 5, .08], ["c3", 20, 8, 9, 4, .04], ["c1", 16, 4, -1, -3, .09], ["c3", 11, 6, -10, -3, .1],
];

function GoalArt() {
  return (
    <NixSvg viewBox="0 0 32 20">
      <NixBody />
      {confetti.map(([cls, x, y, dx, dy, delay], index) => (
        <rect key={index} className={`cf ${cls}`} x={x} y={y} width="1" height="1" style={{ "--x": dx, "--y": dy, "--d": `${delay}s` } as CSSProperties} />
      ))}
    </NixSvg>
  );
}

function ImportArt() {
  const sparkle = "M1 0h1v1h-1zM0 1h3v1h-3zM1 2h1v1h-1z";
  return (
    <NixSvg viewBox="0 3 32 17">
      <NixBody />
      <g className="sp sp1"><path className="spk" transform="translate(1 4)" d={sparkle} /></g>
      <g className="sp sp2"><path className="spk" transform="translate(28 3)" d={sparkle} /></g>
    </NixSvg>
  );
}
