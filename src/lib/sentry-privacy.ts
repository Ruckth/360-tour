import type { init } from "@sentry/tanstackstart-react";
import { maskVoucherCodes } from "convex/shared/voucherCode";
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
 * become `[redacted]`. Encoded and localized forms count too. A gift voucher's code, which spends its money,
 * keeps its last four characters only.
 */
/** A private file's address names its row (/api/customer-file/<id>); reports keep the route only. */
const FILE_ADDRESS = /(\/api\/customer-file\/)(?!upload(?![\w-]))[^/?#\s"']+/g;
export const redactSecrets = (text: string): string => maskVoucherCodes(redactSecretText(text).replace(FILE_ADDRESS, "$1[redacted]"));

/** A field named like a secret (`token`, `accessToken`, `proposal`, the display's `pair`): its value never goes. */
const SECRET_FIELD = /token|secret|^proposal$|^pair$/i;

/**
 * Strings anywhere in a value (objects and arrays a few levels deep), redacted; a secret-named field's
 * value is replaced whatever it holds; deeper values are dropped.
 */
function scrubValue(value: unknown, depth = 0): unknown {
  // The SDK writes a logged element as its selector, labels and all.
  if (typeof value === "string") return value.includes("[HTMLElement: ") ? "[element]" : redactSecrets(value);
  if (!value || typeof value !== "object") return value;
  // An element's own fields include what the page rendered it with, so none of it goes.
  if ("nodeType" in value && "nodeName" in value) return "[element]";
  if (depth >= 4) return "[omitted]";
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, SECRET_FIELD.test(key) && item !== null && item !== undefined ? "[redacted]" : scrubValue(item, depth + 1)]));
}

type Crumb = { category?: string; message?: string; data?: { [key: string]: unknown } };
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

/*
 * A click or keypress breadcrumb. The SDK describes the element with its `aria-label`, `title`, `alt` and
 * `name`, which here hold results, names and phone numbers. Only the tag, id, role and test id may go.
 */
type ElementLike = { tagName?: unknown; getAttribute?: (name: string) => string | null; parentNode?: unknown };
const PLAIN_PATH = /^[a-z][a-z0-9-]*(#[\w:«»-]+)?(\[role="[a-z]+"\])?(\[data-testid="[\w:-]+"\])?( > [a-z][a-z0-9-]*(#[\w:«»-]+)?(\[role="[a-z]+"\])?(\[data-testid="[\w:-]+"\])?)*$/;

function elementPath(target: unknown): string | undefined {
  const path: string[] = [];
  for (let element = target as ElementLike | null | undefined; path.length < 5; element = element.parentNode as ElementLike | null) {
    if (!element || typeof element.tagName !== "string" || !element.getAttribute) break;
    const tag = element.tagName.toLowerCase();
    if (tag === "html") break;
    const id = element.getAttribute("id"), role = element.getAttribute("role"), testId = element.getAttribute("data-testid");
    path.unshift(`${tag}${id ? `#${id}` : ""}${role ? `[role="${role}"]` : ""}${testId ? `[data-testid="${testId}"]` : ""}`);
  }
  const text = path.join(" > ");
  return PLAIN_PATH.test(text) ? text : undefined;
}

/**
 * The message and every string in the breadcrumb's data (navigation, fetch and XHR URLs, console arguments).
 * A `ui.*` breadcrumb keeps no data, and its element is described again from the event the SDK hands over.
 */
export function scrubBreadcrumb<T extends Crumb>(crumb: T, hint?: { [key: string]: unknown }): T {
  if (crumb.category?.startsWith("ui.")) {
    const event = hint?.event as { target?: unknown } | undefined;
    const kept = crumb.message && PLAIN_PATH.test(crumb.message) ? crumb.message : "[element]";
    crumb.message = elementPath(event?.target ?? event) ?? kept;
    delete crumb.data;
    return crumb;
  }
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
  event.breadcrumbs?.forEach((crumb) => scrubBreadcrumb(crumb));
  for (const field of ["extra", "contexts", "tags"] as const) {
    if (event[field]) event[field] = scrubValue(event[field]) as T[typeof field];
  }
  return event;
}
