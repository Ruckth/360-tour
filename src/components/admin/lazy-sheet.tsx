import type { ComponentType } from "react";
import LoadFailed, { lazyPart, type LazyPart } from "@/components/admin/customer-visit/load/lazy-part";
import { Spinner } from "@/components/ui/spinner";

/**
 * A sheet whose code comes when it is opened; call `preload` on hover, focus or touch of what opens it.
 * Until it is here the screen says so, and a load that fails offers to try again, where the sheet would be.
 */
export function lazySheet<Module, Name extends keyof Module>(load: () => Promise<Module>, name: Name) {
  return lazyPart(load, name, {
    waiting: () => (
      <div className="pointer-events-auto fixed inset-0 z-50 grid place-items-center bg-black/20"><Spinner label="Loading" className="size-6" /></div>
    ),
    failed: (props, failure) => (
      <div className="pointer-events-auto fixed inset-x-4 bottom-24 z-50 mx-auto max-w-md rounded-lg border border-border bg-card p-4 shadow-xl">
        <LoadFailed {...failure} close={(props as { onClose?: () => void }).onClose} />
      </div>
    ),
  }) as LazyPart<Module[Name] extends ComponentType<infer Props> ? Props : never>;
}
