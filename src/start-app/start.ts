import { clerkMiddleware } from "@clerk/tanstack-react-start/server";
import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";
import { SECRET_ROUTE_HEADERS, secretLinkRequest } from "./guest/secret-route";

const siteRequests = createMiddleware().server(async ({ next, request, handlerType }) => {
  if (handlerType === "router") {
    const { siteRedirect } = await import("./site-redirect.server");
    if (process.env.VERCEL_ENV === "preview") {
      const { setResponseHeader } = await import("@tanstack/react-start/server");
      if (process.env.START_VERIFY_PROVIDER_ISOLATION === "1") {
        const { default: disabledProviderKeys } = await import("@/lib/server/disabled-provider-keys.json");
        if (disabledProviderKeys.some((key) => process.env[key])) {
          return new Response("Preview fixture unavailable", { status: 503 });
        }
        setResponseHeader("x-start-provider-isolation", "verified");
      }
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
   * the whole server entry (server.ts).
   */
  const clerkUnlessSecretLink = createMiddleware().server(async (args) => {
    if (args.handlerType !== "router") return clerk.options.server!(args);
    const { matchedRouteId } = await import("./guest/route-match.server");
    const request = secretLinkRequest(args.pathname, new URL(args.request.url).search, matchedRouteId(args.pathname));
    if (request.action === "skip-clerk") return args.next();
    if (request.action === "not-found") return new Response("404", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    if (request.action === "strip") return new Response(null, { status: 307, headers: { ...SECRET_ROUTE_HEADERS, location: request.location } });
    return clerk.options.server!(args);
  });
  return {
    requestMiddleware: [
      createCsrfMiddleware({ filter: ({ handlerType }) => handlerType === "serverFn" }),
      clerkUnlessSecretLink,
      siteRequests,
    ],
  };
});
