import { createRouter } from "@tanstack/react-router";
import { createGuardedHistory } from "@/platform/navigation";
import { parseUrlSearch, stringifyUrlSearch } from "@/platform/search";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  // The guarded history lets the leave-page guard hold Back/Forward before the router hears them.
  return createRouter({ routeTree, history: createGuardedHistory(), scrollRestoration: true, defaultPreload: "intent", parseSearch: parseUrlSearch, stringifySearch: stringifyUrlSearch });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
