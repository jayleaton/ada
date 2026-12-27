/** Runs `callback` once the page is idle, or after a delay in Safari, which has no idle callback. */
export function onIdle(callback: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(callback, { timeout: 10_000 });
    return () => window.cancelIdleCallback(handle);
  }
  const handle = window.setTimeout(callback, 2_000);
  return () => window.clearTimeout(handle);
}
