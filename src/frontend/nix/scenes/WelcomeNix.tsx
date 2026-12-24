import { NixBody, NixSvg } from "../NixBody";
import { useSceneTimeline, type Timeline } from "../stage";
import "../nix.css";
import "./welcome.css";

const hello: Timeline<"entrada" | "acena" | "repouso"> = [["entrada", .5], ["acena", 1.2], ["repouso", 0]];
const goodbye: Timeline<"saida"> = [["saida", 0]];

/** Welcome (first open only): he lands on the button, waves and hops when it is tapped. Decorative. */
export function WelcomeNix({ leaving = false }: { leaving?: boolean }) {
  const phase = useSceneTimeline(leaving ? goodbye : hello, leaving);
  return (
    <span className="nxs nix-welcome" data-s="boas" data-ph={phase} aria-hidden="true">
      <WelcomeArt />
    </span>
  );
}

function WelcomeArt() {
  return <NixSvg viewBox="2 3 28 17"><NixBody /></NixSvg>;
}
