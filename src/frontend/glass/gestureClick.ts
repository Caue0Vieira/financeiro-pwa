/**
 * The click that ends a gesture already applied on release. iOS sends it tens of ms after the finger
 * lifts, so for a short window the next click is that one. A new touch or key closes the window, and
 * a click with no press behind it (keyboard, screen reader: `detail` 0) is never taken.
 */
export function gestureClick(wait = 400) {
  let timer: number | undefined;
  const close = () => {
    window.clearTimeout(timer);
    timer = undefined;
    window.removeEventListener("pointerdown", close, true);
    window.removeEventListener("keydown", close, true);
  };
  return {
    expect() {
      close();
      window.addEventListener("pointerdown", close, true);
      window.addEventListener("keydown", close, true);
      timer = window.setTimeout(close, wait);
    },
    /** True once, for the click that belongs to the gesture. */
    take(click: Event) {
      if (timer === undefined || !(click as MouseEvent).detail) return false;
      close();
      return true;
    },
  };
}
