import { useSyncExternalStore } from "react";
import type * as navigation from "@/platform/navigation";

/** The app's router, kept in memory: a guide can follow a link inside its scene but never leaves the frame. */
let pathname = "/", params = new URLSearchParams(), entry = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function openPath(href: string) {
  const url = new URL(href, "https://stage.invalid");
  pathname = url.pathname;
  params = url.searchParams;
  entry++;
  listeners.forEach((listener) => listener());
}
const go = async (href: string) => openPath(href);
const router = {
  push: go, replace: go, back: () => undefined, forward: () => undefined, refresh: () => undefined, prefetch: () => undefined,
  latestLocation: () => ({ pathname, search: params.toString() }),
};
export const useRouter = () => router as unknown as ReturnType<typeof navigation.useRouter>;
export const usePathname = () => useSyncExternalStore(subscribe, () => pathname);
export const useSearchParams = () => useSyncExternalStore(subscribe, () => params);
export const usePagePathname = usePathname;
export const usePageSearchParams = useSearchParams;
export const useSettledEntry = () => useSyncExternalStore(subscribe, () => entry);
export function useSelectedLayoutSegment(parent: string) {
  const path = usePathname();
  return path.startsWith(`${parent}/`) ? path.slice(parent.length + 1).split("/")[0] || null : null;
}
export const crossesSecretBoundary = () => false;
export const useNavigationPending = () => false;
export const usePageChange = () => undefined;
export const useNavigationBlocker = () => undefined;
export const useNavigationStayed = () => undefined;
