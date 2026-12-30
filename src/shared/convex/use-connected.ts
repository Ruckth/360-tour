import { useConvexConnectionState } from "convex/react";
import { useSyncExternalStore } from "react";

function subscribeOnline(callback: () => void) {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

/** Whether the server can be reached now: the browser is online and the live connection is up. */
export function useConnected() {
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const state = useConvexConnectionState();
  // Before the first connection the page is still loading, not disconnected.
  return online && (!state.hasEverConnected || state.isWebSocketConnected);
}
