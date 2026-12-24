import { clerkMiddleware } from "@clerk/tanstack-react-start/server";
import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";
import { SECRET_ROUTE_HEADERS, secretLinkRequest } from "./guest/secret-route";
import { isSharedPageRequest } from "./shared-pages";

const siteRequests = createMiddleware().server(async ({ next, request, handlerType }) => {
  if (handlerType === "router") {
    const { siteRedirect } = await import("./site-redirect.server");
    if (process.env.VERCEL_ENV === "preview") {
      const { setResponseHeader } = await import("@tanstack/react-start/server");
      const versions = process.versions;
      setResponseHeader("x-start-runtime", versions.bun ? `bun/${versions.bun}` : `node/${versions.node}`);
    }
    const redirect = await siteRedirect(request);
    if (redirect) return redirect;
  }
  return next();
});

export const startInstance = createStart(() => {
  const clerk = clerkMiddleware({ publishableKey: import.meta.env.VITE_CLERK_PUBLISHABLE_KEY });
  /**
   * Clerk's server check must never see a URL holding a secret: its handshake redirect carries the whole
   * URL to Clerk. The router's own match decides (guest/secret-route.ts, secretLinkRequest): the
   * anonymous secret-link routes skip it, other secret-looking addresses get a bare private 404, and an
   * ordinary page whose query points at a secret page loads again without it. Every other page and every
   * server function keeps Clerk. The browser SDK still loads on the secret-link pages and finds any
   * session itself, so they must not call Clerk's server `auth()`. Their private headers are set around
   * the whole server entry (server.ts). A shared public page (shared-pages.ts) skips it too: one copy
   * serves every visitor, so it holds no sign-in state and the browser SDK finds the session there as well.
   */
  const clerkUnlessSecretLink = createMiddleware().server(async (args) => {
    if (args.handlerType !== "router") return clerk.options.server!(args);
    const { matchedRouteId } = await import("./guest/route-match.server");
    const request = secretLinkRequest(args.pathname, new URL(args.request.url).search, matchedRouteId(args.pathname));
    if (request.action === "skip-clerk") return args.next();
    if (request.action === "not-found") return new Response("404", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    if (request.action === "strip") return new Response(null, { status: 307, headers: { ...SECRET_ROUTE_HEADERS, location: request.location } });
    return isSharedPageRequest(args.request) ? args.next() : clerk.options.server!(args);
  });
  return {
    requestMiddleware: [
      createCsrfMiddleware({ filter: ({ handlerType }) => handlerType === "serverFn" }),
      clerkUnlessSecretLink,
      siteRequests,
    ],
  };
});
