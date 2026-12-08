import { defineErrorHandler } from "nitro";
import { SECRET_ROUTE_HEADERS, isSecretPath, withHeaders } from "./guest/secret-route";

/**
 * Nitro answers a few requests before Start runs, such as h3's 400 for a path with a malformed
 * percent-escape (`/trip/<token>%`). Those answers never pass privateResponses (server.ts), so a
 * secret-link path gets the same private headers here. Unparseable request URLs fail closed with the
 * same private headers; other paths fall through to Nitro's own answer.
 */
export default defineErrorHandler(async (error, event, { defaultHandler }) => {
  let pathname: string | undefined;
  try {
    const url = "url" in event && event.url instanceof URL ? event.url : new URL(event.req.url);
    pathname = url.pathname;
  } catch {
    // Malformed Host/port (e.g. :99999) makes URL parsing throw; fail closed with private headers.
  }
  if (pathname !== undefined && !isSecretPath(pathname)) return;
  const { body, ...init } = await defaultHandler(error, event, { json: true });
  return withHeaders(new Response(typeof body === "string" ? body : JSON.stringify(body), init), SECRET_ROUTE_HEADERS);
});
