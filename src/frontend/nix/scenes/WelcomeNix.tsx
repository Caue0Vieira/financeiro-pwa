import { NixBody, NixSvg } from "../NixBody";
import { useTimeline, type Timeline } from "../stage";
import "../nix.css";
import "./welcome.css";

const hello: Timeline<"espera" | "entrada" | "acena" | "repouso"> = [["entrada", .5], ["acena", 1.2], ["repouso", 0]];
const waiting: Timeline<"espera"> = [["espera", 0]];

/**
 * Welcome (first open only): he lands on the button and waves. Decorative, inside the button.
 * Waits while the session-check cover is still leaving (`ready` false), so only one Nix shows.
 */
export function WelcomeNix({ ready = true }: { ready?: boolean }) {
  const phase = useTimeline(ready ? hello : waiting, ready);
  return (
    <span className="nxs nix-welcome" data-s="boas" data-ph={phase} aria-hidden="true">
      <WelcomeArt />
    </span>
  );
}

function WelcomeArt() {
  return <NixSvg viewBox="2 3 28 17"><NixBody /></NixSvg>;
}
