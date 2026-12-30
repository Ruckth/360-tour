import { X } from "lucide-react";
import type { Id } from "convex/_generated/dataModel";
import { DialogClose } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export type Display = { _id: Id<"displays">; name: string; lastSeenAt: number | null };

const ONLINE_MS = 60_000;
export const isOnline = (display: Display, now: number) => display.lastSeenAt !== null && now - display.lastSeenAt < ONLINE_MS;

export function StatusDot({ online }: { online: boolean }) {
  return <span aria-hidden className={cn("size-2 shrink-0 rounded-full", online ? "bg-emerald-500" : "bg-muted-foreground/40")} />;
}

export function CloseButton() {
  return (
    <DialogClose className="absolute right-3 top-3 rounded-full p-2 text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <X aria-hidden className="h-4 w-4" />
      <span className="sr-only">Close</span>
    </DialogClose>
  );
}
