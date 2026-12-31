/** How long a save, or reading it back, may take before it counts as failed. */
export const waitLimit = 8000;

export class TimeLimit extends Error {}

/** Runs `task`, giving up after `waitLimit`. The signal cancels its request. */
export function withLimit<T>(task: (signal: AbortSignal) => Promise<T>, request = new AbortController()) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      request.abort();
      reject(new TimeLimit());
    }, waitLimit);
  });
  return Promise.race([task(request.signal), late]).finally(() => clearTimeout(timer));
}
