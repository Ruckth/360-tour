import { env } from '../_generated/server';
import { refuse } from '../shared/refuse';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Whether a deployment URL names a local backend (127.0.0.1, localhost or ::1). A malformed URL or none is not one. */
export function isLocalBackendUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * Eval and test-fixture commands deploy to every deployment, production included, like every function. Call this
 * first in their handlers: it refuses unless this deployment's own URL is a local backend, before anything is read,
 * written or sent to a model. `what` names the command for the operator, e.g. "The AI booking eval". The refusal is a
 * ConvexError (code `local_backend_only`), so a `--prod` run shows the operator why instead of "Server Error".
 */
export function requireLocalBackend(what: string): void {
  if (isLocalBackendUrl(env.CONVEX_CLOUD_URL)) return;
  refuse('local_backend_only', `${what} runs only on a local backend; this deployment is not one. Point the Convex CLI at a local or anonymous deployment and run it there.`);
}
