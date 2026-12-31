import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ExternalLink } from "lucide-react";
import { useCallback, useId, useState } from "react";
import { escapeClosesInfoTipFirst } from "@/components/ui/info-tip";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import type { CustomerId } from "@/components/checkout/types";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import Link from "@/platform/link";
import { cn } from "@/lib/utils";
import { Failure } from "./customer-parts";
import { customerPath, TOUCH, type ProfileTab } from "./customer-ui";
import { PageLink } from "./PageLink";
import type { AppHref } from "@/platform/href";
import { ProfileView } from "./ProfileView";
import { DeskQuickView } from "./DeskQuickView";
import { useCustomerLens } from "./use-customer-lens";
import { useForToday } from "./use-for-today";
import { useAskProfile } from "./ask-profile";
import { useResortBusinessDate } from "@/shared/format/dates";
import { refusalData } from "@/shared/format/errors";
import { RecordSteps } from "@/components/admin/RecordSteps";

/** The customer read the quick view and its profile share (skipped in desk mode, which never reads the profile). */
const useCustomerDetail = (customerId: CustomerId, skip = false) => useQuery(api.pos.customers.getCustomer, useForToday(skip ? "skip" : { customerId }));

/**
 * A customer's quick view (Customers redesign PR 5): the profile's header, numbers, alert lines and tabs
 * in a side panel on desktop and a bottom sheet on a phone. It is a modal dialog, so focus is trapped,
 * Esc closes it, and focus goes back to `returnFocus` (the row that opened it). The full page is one
 * link away and keeps `?tab=`'s default; nothing here is a second copy of the profile.
 * `mode="desk"` (PR 6): Checkout's trimmed front-desk view, fed only by pos.customers.customerQuickView.
 * "Open full profile" shows only to viewers whose lens opens the Customers pages (`directory`).
 */
export function CustomerQuickView({ customerId, onClose, onOpenFull, returnFocus, mode = "profile", onOpenBill, previousId, nextId, onStep }: {
  customerId: string;
  onClose: () => void;
  /** `profile`: the Customers directory's panel. `desk`: Checkout's front-desk view. */
  mode?: "profile" | "desk";
  /** Desk mode: opens one of the customer's open bills in Checkout. */
  onOpenBill?: (orderId: Id<"orders">) => void;
  /** Called when "Open full profile" is used by a plain click, so the page remembers the list it came from. */
  onOpenFull?: () => void;
  /** The element to focus once the panel has closed; defaults to the element focused when it opened. */
  returnFocus?: () => HTMLElement | null | undefined;
  /** The customers before and after this one in the list behind, and the way to them. */
  previousId?: string;
  nextId?: string;
  onStep?: (customerId: string) => void;
}) {
  const [tab, setTab] = useState<ProfileTab | undefined>(undefined);
  // Set while Erase or Adjust credit is the panel's content: the way back to the profile.
  const [back, setBack] = useState<(() => Promise<boolean>) | null>(null);
  const onPane = useCallback((next: (() => Promise<boolean>) | null) => setBack(() => next), []);
  // ✕ closes it all, unless the open step has something to ask or is saving.
  const close = async () => { if (!back || await back()) onClose(); };
  const headingId = useId();
  const desk = mode === "desk";
  // Desk mode: a merged profile's kept customer opens in place.
  const [shown, setShown] = useState(customerId);
  // The arrows moved the panel to another customer: it starts as that one.
  const [opened, setOpened] = useState(customerId);
  if (opened !== customerId) {
    setOpened(customerId);
    setShown(customerId);
    setTab(undefined);
  }
  const today = useResortBusinessDate();
  const { lens, status } = useCustomerLens();
  const profile = useCustomerDetail(customerId as CustomerId, desk);
  useAskProfile(customerId as CustomerId, !desk && profile === undefined);
  const quick = useQuery(api.pos.customers.customerQuickView, desk && lens?.quickView ? { customerId: shown as CustomerId, today } : "skip");
  // Named for the customer once loaded (their h2); until then, and if not found, by a plain title.
  const named = Boolean(desk ? quick : profile);
  // The profile panel is only reached from the Customers pages, so it keeps the link while the lens loads.
  const full = desk ? Boolean(lens?.directory) : lens ? lens.directory : true;
  const target = desk ? shown : customerId;
  const fullLink = (href: AppHref) => (
    <Link href={href} onClick={(event) => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && event.button === 0) onOpenFull?.(); }}
      className={cn("ml-auto inline-flex items-center gap-1 rounded-sm text-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring", TOUCH)}>
      Open full profile <ExternalLink aria-hidden className="size-3.5" />
    </Link>
  );
  return (
    <Dialog open onOpenChange={(open) => { if (!open) void close(); }}>
      <DialogContent
        panel
        data-testid="customer-quick-view"
        aria-labelledby={named ? headingId : undefined}
        className="md:w-[34rem] max-md:max-h-[92dvh] max-md:p-4 max-md:[--pane-pad:1rem] md:p-5 md:[--pane-pad:1.25rem]"
        // Escape, browser Back and a press outside leave an open step first; the panel closes from the profile.
        onEscapeKeyDown={(event) => {
          escapeClosesInfoTipFirst(event);
          if (event.defaultPrevented || !back) return;
          event.preventDefault();
          void back();
        }}
        onPointerDownOutside={(event) => { if (back) { event.preventDefault(); void back(); } }}
        // First focus goes to Close, not to the first control inside (Show contact).
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document.querySelector<HTMLElement>('[data-testid="customer-quick-view"] [data-slot="dialog-close"]')?.focus();
        }}
        onCloseAutoFocus={(event) => {
          const target = returnFocus?.();
          if (!target) return;
          event.preventDefault();
          target.focus({ preventScroll: true });
        }}
      >
        {named ? null : <DialogTitle className="sr-only">Customer quick view</DialogTitle>}
        <DialogDescription className="sr-only">{desk
          ? "A summary of this customer for the front desk: stays and visits, open bills and usable balances."
          : "A summary of this customer with tabs for transactions, balances, activity and details."}</DialogDescription>
        {/* The arrows are left out of a step: it is about this customer. */}
        <div className={cn("flex min-h-9 items-center gap-3 pr-10", back && "hidden")}>
          <span className="admin-eyebrow">Quick view</span>
          {onStep && !back ? <RecordSteps what="customer" onPrevious={previousId ? () => onStep(previousId) : undefined} onNext={nextId ? () => onStep(nextId) : undefined} /> : null}
          <PageLink target={{ customerId: target }} off={full ? fullLink(customerPath(target)) : null}>{href => fullLink(href)}</PageLink>
        </div>
        <InlineErrorBoundary resetKey={`${target} ${today}`} message="Couldn't load this customer." renderFallback={(retry, error) => refusalData(error)?.code === "customer_unavailable" ? <EmptyState compact>This customer isn’t open to you today.</EmptyState>
          : <Failure className="p-0" message="Couldn't load this customer. Try again." retry={retry} />}>
          {!desk ? <QuickProfile profile={profile} headingId={headingId} tab={tab} onTab={setTab} onPane={onPane} />
            : lens ? <DeskQuickView key={shown} view={quick} headingId={headingId} lens={lens} onOpenBill={onOpenBill} onOpenCustomer={setShown} />
            : status === "error" ? <Failure className="p-0" message="Couldn't check what you can see here. Close this and try again." retry={() => window.location.reload()} />
            : <SkeletonRows label="Loading customer" rows={4} />}
        </InlineErrorBoundary>
      </DialogContent>
    </Dialog>
  );
}

function QuickProfile({ profile, headingId, tab, onTab, onPane }: { profile: ReturnType<typeof useCustomerDetail>; headingId: string; tab: ProfileTab | undefined; onTab: (tab: ProfileTab) => void; onPane: (back: (() => Promise<boolean>) | null) => void }) {
  if (profile === undefined) return <SkeletonRows label="Loading customer" rows={5} />;
  if (profile === null) return <EmptyState compact>Customer not found. It may have been removed.</EmptyState>;
  // Keyed: nothing typed about one customer is ever left for the next.
  return <ProfileView key={profile._id} profile={profile} mode="drawer" tab={tab} onTab={onTab} headingId={headingId} onPane={onPane} />;
}
