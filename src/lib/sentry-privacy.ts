import type { init } from "@sentry/tanstackstart-react";
import { redactSecretText } from "@/start-app/guest/secret-route";

type DataCollection = NonNullable<NonNullable<Parameters<typeof init>[0]>["dataCollection"]>;

/**
 * Sentry 11 removed `sendDefaultPii`; the old `sendDefaultPii: false` was silently ignored and the
 * new defaults collect user info, cookies, headers, bodies and local variables. Guest messages and
 * contact details travel in request bodies, so every category is disabled explicitly.
 */
export const SENTRY_DATA_COLLECTION: DataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
};

/**
 * Every URL or path in a report's text, with its secrets removed (see secret-route.ts): a guest
 * secret-link page keeps only its route template, with no query or fragment, and on any other URL the
 * values of `token`, `proposal`, the display's `pair` and the like, or a value pointing at a secret page,
 * become `[redacted]`. Encoded and localized forms count too.
 */
export const redactSecrets = redactSecretText;

/** A field named like a secret (`token`, `accessToken`, `proposal`, the display's `pair`): its value never goes. */
const SECRET_FIELD = /token|secret|^proposal$|^pair$/i;

/**
 * Strings anywhere in a value (objects and arrays a few levels deep), redacted; a secret-named field's
 * value is replaced whatever it holds; deeper values are dropped.
 */
function scrubValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return redactSecrets(value);
  if (!value || typeof value !== "object") return value;
  if (depth >= 4) return "[omitted]";
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, SECRET_FIELD.test(key) && item !== null && item !== undefined ? "[redacted]" : scrubValue(item, depth + 1)]));
}

type Crumb = { message?: string; data?: { [key: string]: unknown } };
type ReportedEvent = {
  request?: { url?: string };
  transaction?: string;
  message?: string;
  logentry?: { message?: string; params?: unknown[] };
  exception?: { values?: { value?: string; mechanism?: { data?: { [key: string]: unknown } } }[] };
  breadcrumbs?: Crumb[];
  extra?: { [key: string]: unknown };
  contexts?: { [key: string]: unknown };
  tags?: { [key: string]: unknown };
};

/** The message and every string in the breadcrumb's data (navigation, fetch and XHR URLs, console arguments). */
export function scrubBreadcrumb<T extends Crumb>(crumb: T): T {
  if (crumb.message) crumb.message = redactSecrets(crumb.message);
  if (crumb.data) crumb.data = scrubValue(crumb.data) as T["data"];
  return crumb;
}

/**
 * The event's URL, name, message, exception messages, breadcrumbs (for any recorded before this filter
 * ran), and its structured data: `extra` (where the SDK serializes a thrown non-Error object), contexts
 * and tags.
 */
export function scrubEvent<T extends ReportedEvent>(event: T): T {
  if (event.request?.url) event.request.url = redactSecrets(event.request.url);
  if (event.transaction) event.transaction = redactSecrets(event.transaction);
  if (event.message) event.message = redactSecrets(event.message);
  if (event.logentry) event.logentry = scrubValue(event.logentry) as T["logentry"];
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = redactSecrets(exception.value);
    if (exception.mechanism?.data) exception.mechanism.data = scrubValue(exception.mechanism.data) as typeof exception.mechanism.data;
  }
  event.breadcrumbs?.forEach(scrubBreadcrumb);
  for (const field of ["extra", "contexts", "tags"] as const) {
    if (event[field]) event[field] = scrubValue(event[field]) as T[typeof field];
  }
  return event;
}
