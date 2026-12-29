import { createRouter } from "@tanstack/react-router";
import { createGuardedHistory, pageSettled } from "@/platform/navigation";
import { parseUrlSearch, stringifyUrlSearch } from "@/platform/search";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  // The guarded history lets the leave-page guard hold Back/Forward before the router hears them.
  const router = createRouter({ routeTree, history: createGuardedHistory(), scrollRestoration: true, defaultPreload: "intent", parseSearch: parseUrlSearch, stringifySearch: stringifyUrlSearch });
  if (typeof window !== "undefined") router.subscribe("onResolved", pageSettled);
  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
