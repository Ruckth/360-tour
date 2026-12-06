import { defineErrorHandler } from "nitro";
import { SECRET_ROUTE_HEADERS, isSecretPath, withHeaders } from "./guest/secret-route";

/**
 * Nitro answers a few requests before Start runs, such as h3's 400 for a path with a malformed
 * percent-escape (`/trip/<token>%`). Those answers never pass privateResponses (server.ts), so a
 * secret-link path gets the same private headers here. Other paths fall through to Nitro's own answer.
 */
export default defineErrorHandler(async (error, event, { defaultHandler }) => {
  if (!isSecretPath(new URL(event.req.url).pathname)) return;
  const { body, ...init } = await defaultHandler(error, event, { json: true });
  return withHeaders(new Response(typeof body === "string" ? body : JSON.stringify(body), init), SECRET_ROUTE_HEADERS);
});
