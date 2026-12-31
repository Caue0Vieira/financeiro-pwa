import { Component, use, useEffect, type ComponentType, type ReactNode } from "react";
import { recoverMissingFile } from "../update";

type Download = { start: () => Promise<unknown>; forget: () => void };
const downloads: Download[] = [];
/** Lets screens that failed to download be tried again. */
const forgetFailures = () => downloads.forEach(({ forget }) => forget());

/**
 * A screen whose code is downloaded apart from the app's. Unlike React.lazy, once the code is here
 * it renders at once, without a flash of the placeholder.
 */
export function lazyScreen<P extends object>(load: () => Promise<ComponentType<P>>) {
  let pending: Promise<ComponentType<P>> | undefined;
  let failed = false;
  // A failure is kept until the boundary shows it: rendering again would otherwise download forever.
  // The promise carries its outcome in `status`, `value` and `reason`, the fields `use` reads: once the
  // download is done, `use` gives the screen back at once (no placeholder) instead of suspending again.
  const start = () => pending ??= (() => {
    const tracked: Promise<ComponentType<P>> = load().then((component) => {
      Object.assign(tracked, { status: "fulfilled", value: component });
      return component;
    }, async (error) => {
      // Replaced by a new version: the placeholder stays while the app reloads on it.
      if (await recoverMissingFile()) await new Promise((resolve) => setTimeout(resolve, 10_000));
      failed = true;
      Object.assign(tracked, { status: "rejected", reason: error });
      throw error;
    });
    Object.assign(tracked, { status: "pending" });
    return tracked;
  })();
  const forget = () => {
    if (failed) pending = undefined;
    failed = false;
  };
  downloads.push({ start, forget });
  return function Screen(props: P) {
    // Always `use`: React gives the component at once when the download is done (no placeholder),
    // and a hook that is called conditionally would break when the download ends mid-render.
    const Content = use(start());
    return <Content {...props} />;
  };
}

/** Once the first screen is up, brings the others one at a time so opening them does not wait for the network. */
export function usePreloadScreens() {
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(async () => {
      for (const { start, forget } of downloads) {
        if (!active) return;
        await start().catch(forget);
      }
    }, 1500);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);
}

type BoundaryProps = { children: ReactNode; fallback?: ReactNode; onError?: () => void };

/** Keeps the rest of the app working when a screen cannot be downloaded (offline, or an update replaced its file). */
export class ScreenBoundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() {
    forgetFailures();
    this.props.onError?.();
  }
  render() { return this.state.failed ? this.props.fallback ?? null : this.props.children; }
}

/** Runs `onReady` when the screen beside it is actually on the page, not its placeholder. */
export function ScreenReady({ onReady }: { onReady: () => void }) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(onReady, []);
  return null;
}
