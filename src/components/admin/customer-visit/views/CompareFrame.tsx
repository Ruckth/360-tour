import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useQueries } from "convex/react";
import { X } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

/** Whose this is, for the header of every view; asked like the page does, so it is there for everyone who may open them. */
export function useCustomerName(customerId: Id<"customers">, visit?: string) {
  const requests = useMemo(() => ({ page: { query: api.visits.visit.open, args: { customerId, ...(visit ? { visit } : {}) } } }), [customerId, visit]);
  const page = useQueries(requests).page as FunctionReturnType<typeof api.visits.visit.open> | Error | undefined;
  return page instanceof Error ? undefined : page?.customer?.name;
}

/** The whole-screen frame of Compare, with whose it is under the title in every view. */
export function CompareFrame({ name, description, onClose, children }: { name?: string; description: string; onClose: () => void; children: ReactNode }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent showCloseButton={false} className="flex h-dvh max-h-dvh w-screen max-w-none flex-col gap-0 rounded-none border-0 p-0 pt-(--strip) max-md:max-h-dvh max-md:rounded-none max-md:pb-0">
        <div className="flex items-center gap-2 border-b border-border px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2">
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-base">Compare</DialogTitle>
            {name ? <p data-testid="compare-name" className="text-sm font-medium [overflow-wrap:anywhere]">{name}</p> : null}
          </div>
          <DialogDescription className="sr-only">{description}</DialogDescription>
          <Button type="button" variant="ghost" size="icon" aria-label="Close" onClick={onClose}><X aria-hidden className="size-5" /></Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <div className="mx-auto grid w-full min-w-0 max-w-5xl content-start gap-4">{children}</div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default CompareFrame;
