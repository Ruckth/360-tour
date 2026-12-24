import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { privateResponses } from "./guest/secret-route";
import { sharedResponses } from "./shared-pages";
import { acceptsInvalidation } from "./villa-invalidation.server";

// Loaded only when it is on: the SDK is most of the files a cold server reads before its first page.
const entry = process.env.SENTRY_DSN
  ? (await import("./sentry.server")).withSentry(handler, process.env.SENTRY_DSN)
  : handler;

// Outermost, so a secret-link page's private headers are on every final answer (see secret-route.ts).
export default privateResponses(sharedResponses(createServerEntry(entry), {
  clearable: acceptsInvalidation,
}));
