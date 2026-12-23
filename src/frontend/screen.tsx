import { Component, use, useEffect, type ComponentType, type ReactNode } from "react";

type Download = { start: () => Promise<unknown>; forget: () => void };
const downloads: Download[] = [];
/** Lets screens that failed to download be tried again. */
const forgetFailures = () => downloads.forEach(({ forget }) => forget());

/**
 * A screen whose code is downloaded apart from the app's. Unlike React.lazy, once the code is here
 * it renders at once, without a flash of the placeholder.
 */
export function lazyScreen<P extends object>(load: () => Promise<ComponentType<P>>) {
  let Loaded: ComponentType<P> | undefined;
  let pending: Promise<ComponentType<P>> | undefined;
  let failed = false;
  // A failure is kept until the boundary shows it: rendering again would otherwise download forever.
  const start = () => pending ??= load().then((component) => (Loaded = component), (error) => {
    failed = true;
    throw error;
  });
  const forget = () => {
    if (failed) pending = undefined;
    failed = false;
  };
  downloads.push({ start, forget });
  return function Screen(props: P) {
    const Content = Loaded ?? use(start());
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
