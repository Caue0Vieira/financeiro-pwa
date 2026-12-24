import type { CSSProperties, ReactNode } from "react";

/**
 * The one Nix sprite (32×21 pixel grid) shared by the session check and every scene.
 * Parts are plain groups so each scene's CSS can switch eyes, arms and tail by class:
 * eyes .e-open/.e-happy/.e-half/.e-closed, arms .aR/.aL (down), .aU1/.aU2 (right up), .aUL/.aUL2 (left up).
 */
export function NixBody({ tail = true, rim = false, eyeLight }: { tail?: boolean; rim?: boolean; eyeLight?: ReactNode }) {
  return (
    <g className="hp">
      {tail && <g className="tail"><path fill="#474B54" d="M26 15h1v2h-1zM27 16h1v2h-1zM28 17h1v2h-1z" /></g>}
      <g className="nxg">
        <g className="ft"><path fill="#3B3F47" d="M8 18h3v2h-3zM21 18h3v2h-3z" /></g>
        <g className="bd">
          <g className="aR"><path fill="#474B54" d="M25 14h1v2h-1z" /></g>
          <g className="aL"><path fill="#474B54" d="M6 14h1v2h-1z" /></g>
          <g className="aU1"><path fill="#474B54" d="M25 9h1v3h-1z" /></g>
          <g className="aU2"><path fill="#474B54" d="M26 8h1v3h-1zM25 11h1v1h-1z" /></g>
          <g className="aUL"><path fill="#474B54" d="M6 9h1v3h-1z" /></g>
          <g className="aUL2"><path fill="#474B54" d="M5 8h1v3h-1zM6 11h1v1h-1z" /></g>
          <path fill="#2A2D33" d="M14 13h4v1h-4z" />
          <path fill="#474B54" d="M7 17h18v1h-18z" />
          <path fill="#5C616C" d="M10 6h12v1h-12zM7 7h2v10h-2zM23 7h2v10h-2zM9 8h14v5h-14zM9 13h5v4h-5zM18 13h5v4h-5zM15 14h2v3h-2zM14 15h1v2h-1zM17 15h1v2h-1z" />
          <path fill="#6E7480" d="M9 7h14v1h-14z" />
          <path fill="#848A96" d="M15 4h2v2h-2zM13 5h1v1h-1zM18 5h1v1h-1z" />
          <path fill="#A3A9B5" d="M7 4h1v2h-1zM24 4h1v2h-1zM8 5h1v2h-1zM23 5h1v2h-1zM9 6h1v1h-1zM22 6h1v1h-1z" />
          <path fill="#F2F5F8" d="M14 14h1v1h-1zM17 14h1v1h-1z" />
          <g className="look">
            {eyeLight}
            <g className="e-open"><path fill="#5EE6A8" d="M12 10h1v2h-1zM20 10h1v2h-1zM11 11h1v1h-1zM19 11h1v1h-1z" /><path fill="#F2F5F8" d="M11 10h1v1h-1zM19 10h1v1h-1z" /></g>
            <g className="e-happy"><path fill="#5EE6A8" d="M11 10h2v1h-2zM19 10h2v1h-2zM10 11h1v1h-1zM13 11h1v1h-1zM18 11h1v1h-1zM21 11h1v1h-1z" /></g>
            <g className="e-half"><path fill="#474B54" d="M11 10h2v1h-2zM19 10h2v1h-2z" /><path fill="#5EE6A8" d="M11 11h2v1h-2zM19 11h2v1h-2z" /></g>
            <g className="e-closed"><path fill="#2A2D33" d="M11 11h2v1h-2zM19 11h2v1h-2z" /></g>
          </g>
          {rim && <path fill="#474B54" d="M8 11h2v1h-2zM22 11h2v1h-2z" />}
        </g>
      </g>
    </g>
  );
}

/** A pixel-grid SVG around the sprite. Always decorative: screen readers get the text next to it. */
export function NixSvg({ viewBox, className = "", children }: { viewBox: string; className?: string; children: ReactNode }) {
  const [, , w, h] = viewBox.split(" ").map(Number);
  return (
    <svg
      className={`nx ${className}`.trim()}
      viewBox={viewBox}
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
      style={{ "--w": w, "--h": h } as CSSProperties}
    >
      {children}
    </svg>
  );
}
