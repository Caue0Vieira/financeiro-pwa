/**
 * Timing of the session-check cover. Pure, so it can be tested without a browser.
 * The cover only shows what already happened: the session check runs on its own,
 * and the screen below mounts as soon as it answers. The cover just finishes on top.
 */
export type GatePhase = "espera" | "entrada" | "verificando" | "aprovado" | "saida" | "semsessao" | "fim";
export type GateOutcome = "signed-in" | "signed-out";

/** Answers faster than this skip the mascot (cached session): no flash. */
export const SKIP_UNDER = 0.15;
/** The wake-up takes 0.32 s and starts after the skip window. */
export const ENTRY = 0.32;
/** Endings: fly to the bubble or wave goodbye (0.70 s); no bubble below: hop and fade (0.30 s). */
export const ENDING: Record<"aprovado" | "semsessao" | "saida", number> = { aprovado: 0.7, semsessao: 0.7, saida: 0.3 };
export const REDUCED_FADE = 0.18;
/** After this long without an answer the text says it is still checking. */
export const LATE_AFTER = 3;

export type GatePlan = {
  /** [phase, start in seconds since the cover appeared] */
  steps: [GatePhase, number][];
  /** When the cover is removed. */
  end: number;
};

/** When the ending starts: right away when skipped or reduced, else after the wake-up. */
export function endingStart(answeredAt: number, reduced: boolean): number {
  const at = Math.max(0, answeredAt);
  return at < SKIP_UNDER || reduced ? at : Math.max(at, SKIP_UNDER + ENTRY);
}

/** Which ending to play and for how long. The bubble is looked up when the ending starts. */
export function ending(outcome: GateOutcome, hasBubble: boolean, reduced: boolean): { phase: GatePhase; length: number } {
  if (reduced) return { phase: outcome === "signed-out" ? "semsessao" : "saida", length: REDUCED_FADE };
  if (outcome === "signed-out") return { phase: "semsessao", length: ENDING.semsessao };
  return hasBubble ? { phase: "aprovado", length: ENDING.aprovado } : { phase: "saida", length: ENDING.saida };
}

export function gatePlan(answeredAt: number, outcome: GateOutcome, hasBubble: boolean, reduced: boolean): GatePlan {
  const at = Math.max(0, answeredAt);
  if (at < SKIP_UNDER) return { steps: [["espera", 0], ["fim", at]], end: at };
  const start = endingStart(at, reduced);
  const { phase, length } = ending(outcome, hasBubble, reduced);
  const steps: [GatePhase, number][] = [["espera", 0]];
  if (reduced) steps.push(["verificando", SKIP_UNDER]);
  else {
    steps.push(["entrada", SKIP_UNDER]);
    if (start > SKIP_UNDER + ENTRY) steps.push(["verificando", SKIP_UNDER + ENTRY]);
  }
  steps.push([phase, start], ["fim", start + length]);
  return { steps, end: start + length };
}

/** What the status line says (read once per change by screen readers). */
export function gateMessage(phase: GatePhase, elapsed: number): string {
  if (phase === "semsessao") return "Sem sessão ativa. Indo para o login.";
  if (phase === "aprovado" || phase === "saida") return "Sessão confirmada.";
  return elapsed >= LATE_AFTER ? "Ainda verificando sua sessão…" : "Verificando sua sessão…";
}
