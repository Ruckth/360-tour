import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { StockSellMode } from "convex/shared/commerce/stock";
import { ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { StatusBadge } from "@/components/admin/StatusBadge";
import type { Tone } from "@/components/admin/status-tones";
import { useConnected } from "@/components/checkout/pay-desk-backend";
import { Toast, useToast } from "@/components/ui/toast";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { staffTime } from "@/shared/format/dates";
import type { StockModeAccess } from "./StockSettingsSheet";
import { nearby, StockSettingsSheet } from "./lazy-sheets";

/** StatusBadge tones for the checkout stock mode: Off neutral, Warn warning, Block danger. */
const MODE_TONE: Record<StockSellMode, Tone> = { off: "neutral", warn: "warning", block: "danger" };

/**
 * The selected branch's checkout stock mode, at the top of every Stock page. The owner's chip opens
 * Stock settings; anyone else with a stock role sees it passive. Staff without a stock role see none.
 */
export function StockModeChip() {
  const { current: branch } = useAdminBranch();
  // The same subscription the Stock pages already hold for this branch.
  const access = useQuery(api.commerce.stock.access, branch ? { branchId: branch.id } : "skip");
  if (!branch || !access || !(access.read || access.canChangeMode)) return null;
  return <ModeChip key={branch.id} branchId={branch.id} branchName={branch.name} access={access} />;
}

/** Whether the admin lost its connection, and when (null until the effect records it). */
function useOffline() {
  const connected = useConnected();
  const [since, setSince] = useState<number | null>(null);
  useEffect(() => {
    if (connected) return;
    const mark = () => setSince(Date.now());
    mark();
    return () => setSince(null);
  }, [connected]);
  return { offline: !connected, since: connected ? null : since };
}

function ModeChip({ branchId, branchName, access }: { branchId: Id<"branches">; branchName: string; access: StockModeAccess }) {
  const t = useTranslations("Commerce.stock.mode");
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const { offline, since } = useOffline();
  const mode = access.sellMode;
  const label = t("chipLabel", { state: t(mode) });
  const help = t(`help.${mode}`);
  // Offline, the chip keeps what was loaded, dimmed, with the time it was last read, and can't open.
  const asOf = since === null ? null : t("asOf", { time: staffTime(since) });
  const sentence = [`${label}. ${help}`, since === null ? null : t("offline", { time: staffTime(since) })].filter(Boolean).join(" ");
  const badge = (
    <StatusBadge
      aria-hidden
      tone={MODE_TONE[mode]}
      label={asOf ? `${label} · ${asOf}` : label}
      className={cn("text-sm", offline && "opacity-60")}
    />
  );

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2" data-testid="stock-mode-chip" data-mode={mode} data-offline={offline ? "" : undefined}>
      {access.canChangeMode ? (
        <button
          type="button"
          aria-label={sentence}
          aria-haspopup="dialog"
          disabled={offline}
          {...nearby(StockSettingsSheet)} onClick={() => setOpen(true)}
          className="inline-flex min-h-11 items-center gap-1 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed"
        >
          {badge}
          <ChevronDown aria-hidden className={cn("size-4 text-muted-foreground", offline && "opacity-60")} />
        </button>
      ) : (
        <TooltipProvider delayDuration={150}>
          <Tooltip>
            <TooltipTrigger asChild>
              {/*
                Focusable so the tooltip opens from the keyboard. Screen readers hear the label once: the
                tooltip only repeats it for sighted users, so it doesn't describe the chip as well.
              */}
              <span
                tabIndex={0}
                role="img"
                aria-label={`${sentence} ${t("ownerOnly")}`}
                aria-describedby={undefined}
                className="inline-flex min-h-11 items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {badge}
              </span>
            </TooltipTrigger>
            <TooltipContent className="max-w-xs text-pretty">{help} {t("ownerOnly")}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
      {open ? (
        <StockSettingsSheet
          branchId={branchId}
          branchName={branchName}
          access={access}
          offline={offline}
          onClose={() => setOpen(false)}
          onSaved={toast.show}
        />
      ) : null}
      <Toast current={toast.current} dismiss={toast.dismiss} />
    </div>
  );
}
