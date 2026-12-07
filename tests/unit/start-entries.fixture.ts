/**
 * Start's virtual router, Start and manifest entries, for tests that drive the real request pipeline
 * (vitest.config.ts aliases all three here). A test sets them with setStartEntries before serving.
 */
let routerFactory: (() => unknown) | null = null;
export let startInstance: unknown;

export function setStartEntries(entries: { getRouter: () => unknown; startInstance?: unknown }) {
  routerFactory = entries.getRouter;
  startInstance = entries.startInstance;
}

export function getRouter() {
  if (!routerFactory) throw new Error("Call setStartEntries before running the Start handler.");
  return routerFactory();
}

export const tsrStartManifest = () => ({ routes: {} });
