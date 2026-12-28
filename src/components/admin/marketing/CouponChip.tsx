import { TicketPercent } from "lucide-react";
import { cn } from "@/lib/utils";

/** Coupon code chip: gold while the offer is live, grey when it isn't. */
export function CouponChip({ code, dim = false }: { code: string; dim?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-xs font-semibold",
        dim ? "border-border bg-muted text-muted-foreground" : "border-gold/40 bg-gold/10 text-gold-text",
      )}
    >
      <TicketPercent aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{code}</span>
    </span>
  );
}
