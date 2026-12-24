/**
 * Timing of the opening cover. Pure, so it can be tested without a browser.
 * The cover only shows what already happened: session check and dashboard load run on their
 * own, and the screen below mounts as soon as the session answers. It never decides access.
 */
export type GatePhase = "espera" | "entrada" | "verificando" | "aprovado" | "saida" | "semsessao" | "fim";
/**
 * checking: no session answer yet. loading: signed in, dashboard on the way.
 * panel: dashboard on screen. direct: signed in but another screen (load error, password setup).
 * offline: the offline screen. signed-out: welcome or login.
 */
export type GateState = "checking" | "loading" | "panel" | "direct" | "offline" | "signed-out";

/** Everything resolved faster than this skips the mascot: no flash. */
export const SKIP_UNDER = 0.15;
/** The wake-up takes 0.32 s and starts after the skip window. */
export const ENTRY = 0.32;
/** Longest wait for the dashboard after the session answers; then the skeleton shows. */
export const PANEL_CAP = 1.2;
/** Endings: fly to the bubble or wave goodbye (0.70 s); no bubble below: hop and fade (0.30 s). */
export const ENDING: Record<"aprovado" | "semsessao" | "saida", number> = { aprovado: 0.7, semsessao: 0.7, saida: 0.3 };
export const REDUCED_FADE = 0.18;
/** After this long without a session answer the text says it is still checking. */
export const LATE_AFTER = 3;

export type GateStep = { skip: true } | { skip: false; at: number };

/**
 * What to do when the app reaches `state` (seconds since the cover appeared): skip the cover,
 * or start the ending at `at`. While loading, `at` is the cap; an earlier change replaces it.
 */
export function gateStep(state: Exclude<GateState, "checking">, answeredAt: number, changedAt: number, reduced: boolean): GateStep {
  const awake = reduced ? 0 : SKIP_UNDER + ENTRY;
  if (state === "loading") return { skip: false, at: Math.max(awake, answeredAt + PANEL_CAP) };
  if (changedAt < SKIP_UNDER) return { skip: true };
  return { skip: false, at: Math.max(awake, changedAt) };
}

/** Which ending to play and for how long. The bubble is looked up when the ending starts. */
export function ending(state: GateState, hasBubble: boolean, reduced: boolean): { phase: GatePhase; length: number } {
  if (reduced) return { phase: state === "signed-out" ? "semsessao" : "saida", length: REDUCED_FADE };
  if (state === "signed-out") return { phase: "semsessao", length: ENDING.semsessao };
  return hasBubble ? { phase: "aprovado", length: ENDING.aprovado } : { phase: "saida", length: ENDING.saida };
}

export type GatePlan = {
  /** [phase, start in seconds since the cover appeared] */
  steps: [GatePhase, number][];
  /** State the ending started from (undefined when skipped). */
  from?: GateState;
  /** When the cover is removed. */
  end: number;
};

/**
 * The whole run for a list of [seconds, state] changes, using the same rules as the component.
 * `hasBubble`: whether a bubble (real or the skeleton's) is on screen when the ending starts.
 */
export function gatePlan(changes: [number, GateState][], hasBubble: boolean, reduced: boolean): GatePlan {
  let answeredAt: number | undefined;
  let leave: { at: number; from: GateState } | undefined;
  for (const [at, state] of changes) {
    if (leave && leave.at <= at) break;
    if (state === "checking") continue;
    answeredAt ??= at;
    const step = gateStep(state, answeredAt, at, reduced);
    if (step.skip) return { steps: [["espera", 0], ["fim", at]], end: at };
    leave = { at: step.at, from: state };
  }
  const steps: [GatePhase, number][] = [["espera", 0]];
  if (reduced) steps.push(["verificando", SKIP_UNDER]);
  else {
    steps.push(["entrada", SKIP_UNDER]);
    if (!leave || leave.at > SKIP_UNDER + ENTRY) steps.push(["verificando", SKIP_UNDER + ENTRY]);
  }
  if (!leave) return { steps, end: Infinity };
  const { phase, length } = ending(leave.from, hasBubble, reduced);
  steps.push([phase, leave.at], ["fim", leave.at + length]);
  return { steps, from: leave.from, end: leave.at + length };
}

/** What the status line says (read once per change by screen readers). */
export function gateMessage(phase: GatePhase, state: GateState, late: boolean): string {
  if (phase === "semsessao") return "Sem sessão ativa. Indo para o login.";
  if ((phase === "aprovado" || phase === "saida") && state !== "offline") return "Sessão confirmada.";
  if (state === "loading") return "Abrindo seu painel…";
  return late ? "Ainda verificando sua sessão…" : "Verificando sua sessão…";
}
