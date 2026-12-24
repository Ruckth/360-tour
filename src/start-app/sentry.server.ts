import { init, wrapFetchWithSentry } from "@sentry/tanstackstart-react";
import { SENTRY_DATA_COLLECTION, scrubBreadcrumb, scrubEvent } from "@/lib/sentry-privacy";

/** Starts error reporting and returns the server entry that reports through it (server.ts). */
export function withSentry(handler: Parameters<typeof wrapFetchWithSentry>[0], dsn: string) {
  init({
    dsn, tracesSampleRate: 0, dataCollection: SENTRY_DATA_COLLECTION,
    beforeBreadcrumb: scrubBreadcrumb, beforeSend: scrubEvent,
  });
  return wrapFetchWithSentry(handler);
}
