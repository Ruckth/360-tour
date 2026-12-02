import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

export function ApprovalRow({ onSelect, children }: { onSelect: () => void; children: ReactNode }) {
  return (
    <Button
      type="button"
      variant="ghost"
      onClick={onSelect}
      className="grid h-auto w-full min-w-0 grid-cols-1 justify-stretch gap-0.5 rounded-xl border-border bg-card px-4 py-3 text-left font-normal whitespace-normal [overflow-wrap:anywhere] hover:bg-muted/60"
    >
      {children}
    </Button>
  );
}
