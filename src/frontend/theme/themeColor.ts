import { isOpening } from "../../opening.ts";

/**
 * The colour around the page (browser bar, clock area of the installed app): the page's background,
 * or the top of the gradient on the phone's Início (`--home-top`, styles/home.css).
 */
let onHome = false;

/** "color(srgb 0.55 0.85 0.76)", how browsers give a mixed colour, as the "rgb(…)" every one of them takes. */
export function plainColor(color: string) {
  const parts = /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)/.exec(color);
  if (!parts) return color;
  const [r, g, b] = parts.slice(1).map((value) => Math.round(Math.min(1, Math.max(0, Number(value))) * 255));
  return `rgb(${r}, ${g}, ${b})`;
}

export function paintThemeColor(home = onHome) {
  onHome = home;
  // The opening has its own colour up to the edge; main.tsx paints again once it is gone.
  if (isOpening()) return;
  const root = document.documentElement;
  let color = getComputedStyle(root).backgroundColor;
  if (home && window.matchMedia("(max-width: 820px)").matches) {
    const probe = document.createElement("i");
    probe.style.cssText = "display:none;background-color:var(--home-top)";
    root.append(probe);
    color = getComputedStyle(probe).backgroundColor;
    probe.remove();
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", plainColor(color));
}
