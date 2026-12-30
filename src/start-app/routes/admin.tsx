import { createFileRoute, Outlet } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { Suspense, useEffect, useState } from "react";
import { AdminShell } from "@/components/admin/AdminShell";
import { CommerceMessages } from "@/components/checkout/commerce-messages";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useHeldAuth } from "@/lib/react/held-session";
import type { AbstractIntlMessages } from "use-intl";
import { loadAdminTexts } from "@/components/admin/admin-texts";
import { isServerFnRpcRequest } from "../guest/room-route";
import { SHARED_ANSWER_HEADER } from "../shared-pages";
import {
  AdminClerkSetupRequired,
  StartAdminNotFound,
  StartAdminViewError,
} from "../admin/AdminBoundaries";
import {
  buildAdminHead,
  createAdminRedirect,
  resolveAdminRedirect,
} from "../admin/admin-route";

export const loadStartAdminLayoutServerFn = createServerFn({ method: "GET" })
  .handler(async () => {
    const [{ isStartClerkConfigured }, { getRequest, setResponseHeader }] = await Promise.all([
      import("../admin/admin-layout.server"),
      import("@tanstack/react-start/server"),
    ]);
    const clerkConfigured = isStartClerkConfigured();
    // Only the server's own render of a page is marked (shared-pages.ts), never the browser's call.
    if (clerkConfigured && !isServerFnRpcRequest(getRequest())) setResponseHeader(SHARED_ANSWER_HEADER, "static");
    return { clerkConfigured };
  });

export const Route = createFileRoute("/admin")({
  beforeLoad: ({ location }) => {
    const target = resolveAdminRedirect(location.pathname);
    if (target) {
      throw createAdminRedirect(target);
    }
  },
  loader: () => loadStartAdminLayoutServerFn(),
  // Per-deploy config (are Clerk keys set), so opening an admin page (even the current one again) never
  // calls the server function again.
  staleTime: Infinity,
  head: ({ matches }) => buildAdminHead(matches.at(-1)),
  component: StartAdminLayoutRoute,
  errorComponent: StartAdminViewError,
  notFoundComponent: StartAdminNotFound,
});

function StartAdminLayoutRoute() {
  const data = Route.useLoaderData();
  // Ahead of sign-in, so the words are usually here before Clerk is.
  useEffect(() => { void loadAdminTexts().catch(() => {}); }, []);
  if (!data.clerkConfigured) {
    return <AdminClerkSetupRequired />;
  }

  return (
    <Suspense fallback={null}>
      <AdminSession />
    </Suspense>
  );
}

function AdminSession() {
  // A sign-in that ended by itself still counts here: the page stays, under the sign-in window.
  const { isLoaded, isSignedIn, sessionId } = useHeldAuth();
  if (!isLoaded || !isSignedIn || !sessionId) return <AdminShell><Outlet /></AdminShell>;

  // Keyed: a changed session starts the admin from nothing.
  return <SignedInAdmin key={sessionId} />;
}

function SignedInAdmin() {
  const [messages, setMessages] = useState<AbstractIntlMessages | null>();

  useEffect(() => {
    let current = true;
    void loadAdminTexts().then(
      (loaded) => { if (current) setMessages(loaded); },
      () => { if (current) setMessages(null); },
    );
    return () => { current = false; };
  }, []);

  if (messages === undefined) {
    return <div className="grid min-h-dvh place-items-center"><Spinner label="Loading admin" className="size-6" /></div>;
  }
  if (!messages) {
    // A browser keeps a failed import for the life of the page, so only a reload can ask again.
    return (
      <main className="grid min-h-dvh place-content-center gap-4 px-5">
        <h1 role="alert" className="text-xl font-semibold">Admin messages could not load</h1>
        <Button onClick={() => window.location.reload()}>Try again</Button>
      </main>
    );
  }
  return <CommerceMessages messages={messages}><AdminShell><Outlet /></AdminShell></CommerceMessages>;
}
