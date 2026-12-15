import { useSyncExternalStore } from "react";

const noSubscription = () => () => undefined;

/** Whether the system share sheet exists here; false on the server so hydration matches. */
export const useCanShare = () => useSyncExternalStore(noSubscription, () => typeof navigator.share === "function", () => false);
