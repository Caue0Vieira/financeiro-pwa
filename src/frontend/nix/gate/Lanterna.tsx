import { NixBody } from "../NixBody";
import "./lanterna.css";

/*
 * Direction A, "Lanterna": the light of his eyes sweeps his face while the session is checked.
 * Everything specific to this direction lives in this file and lanterna.css; to switch to
 * direction B ("Cofre"), replace both and keep SessionGate as it is.
 */
const halo = (
  <g className="halo">
    <path fill="#5EE6A8" fillOpacity=".26" d="M10 9h4v1h-4zM10 12h4v1h-4zM10 10h1v2h-1zM13 10h1v2h-1zM18 9h4v1h-4zM18 12h4v1h-4zM21 10h1v2h-1zM18 10h1v2h-1z" />
  </g>
);

export function GateArt() {
  return (
    <>
      <NixBody eyeLight={halo} />
      <g className="visor">
        <path fill="#5EE6A8" fillOpacity=".16" d="M6 9h1v4h-1zM10 9h1v4h-1z" />
        <path fill="#5EE6A8" fillOpacity=".4" d="M7 9h1v4h-1zM9 9h1v4h-1z" />
        <path fill="#5EE6A8" fillOpacity=".9" d="M8 9h1v4h-1z" />
      </g>
      <g className="waves">
        <g className="w1"><path className="wv" d="M4 9h1v1h-1zM3 10h1v3h-1zM4 13h1v1h-1zM27 9h1v1h-1zM28 10h1v3h-1zM27 13h1v1h-1z" /></g>
        <g className="w2"><path className="wv" d="M2 8h1v1h-1zM1 9h1v5h-1zM2 14h1v1h-1zM29 8h1v1h-1zM30 9h1v5h-1zM29 14h1v1h-1z" /></g>
      </g>
      <g className="check"><path className="ck" d="M18 0h2v1h-2zM17 1h2v1h-2zM13 2h2v1h-2zM16 2h2v1h-2zM14 3h3v1h-3z" /></g>
    </>
  );
}
