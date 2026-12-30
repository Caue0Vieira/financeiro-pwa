import gsap from "gsap";

/**
 * Choreographed first paint: sidebar → topbar → page content → side widgets.
 * Skipped entirely when the user prefers reduced motion. Returns the undo.
 * With `covered` (the opening cover is up), the part Nix flies to is left where it is: he aims at it.
 */
export function playEntrance(root: HTMLElement, covered = false) {
  const mm = gsap.matchMedia();
  mm.add("(prefers-reduced-motion: no-preference)", () => {
    const q = gsap.utils.selector(root);
    const content = q(
      ".screen > :not(.home-layout), .home-layout > :not(.home-aside), .home-aside > *",
    ).filter((part: Element) => !covered || !part.querySelector(".nix-spot"));
    const tl = gsap.timeline({ defaults: { ease: "expo.out", duration: 0.9, clearProps: "transform,opacity,visibility" } });
    tl.from(q(".sidebar"), { autoAlpha: 0, x: -24 })
      .from(q(".sidebar .nav button"), { autoAlpha: 0, x: -10, stagger: 0.035, duration: 0.6, ease: "power3.out" }, "<0.12")
      .from(q(".topbar"), { autoAlpha: 0, y: -12, ease: "power3.out" }, 0.12)
      .from(content, { autoAlpha: 0, y: 18, stagger: 0.07 }, 0.2)
      .from(q(".tabbar"), { autoAlpha: 0, y: 24 }, 0.3);
  });
  return () => mm.revert();
}
