import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { ExternalLink } from "lucide-react";
import { useId, useState } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import type { CustomerId } from "@/components/checkout/types";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import Link from "@/platform/link";
import { cn } from "@/lib/utils";
import { Failure } from "./customer-parts";
import { customerPath, TOUCH, type ProfileTab } from "./customer-ui";
import { ProfileView } from "./ProfileView";

/** The customer read the quick view and its profile share. */
const useCustomerDetail = (customerId: CustomerId) => useQuery(api.pos.customers.getCustomer, { customerId });

/**
 * A customer's quick view (Customers redesign PR 5): the profile's header, numbers, alert lines and tabs
 * in a side panel on desktop and a bottom sheet on a phone. It is a modal dialog, so focus is trapped,
 * Esc closes it, and focus goes back to `returnFocus` (the row that opened it). The full page is one
 * link away and keeps `?tab=`'s default; nothing here is a second copy of the profile.
 */
export function CustomerQuickView({ customerId, onClose, onOpenFull, returnFocus }: {
  customerId: string;
  onClose: () => void;
  /** Called when "Open full profile" is used by a plain click, so the page remembers the list it came from. */
  onOpenFull?: () => void;
  /** The element to focus once the panel has closed; defaults to the element focused when it opened. */
  returnFocus?: () => HTMLElement | null | undefined;
}) {
  const [tab, setTab] = useState<ProfileTab | undefined>(undefined);
  const headingId = useId();
  const profile = useCustomerDetail(customerId as CustomerId);
  // Named for the customer once loaded (their h2); until then, and if not found, by a plain title.
  const named = Boolean(profile);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        panel
        data-testid="customer-quick-view"
        aria-labelledby={named ? headingId : undefined}
        className="md:w-[34rem] max-md:max-h-[92dvh] max-md:p-4 md:p-5"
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
        <DialogDescription className="sr-only">A summary of this customer with tabs for transactions, balances, activity and details.</DialogDescription>
        <div className="flex min-h-9 items-center gap-3 pr-10">
          <span className="admin-eyebrow">Quick view</span>
          <Link href={customerPath(customerId)} onClick={(event) => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && event.button === 0) onOpenFull?.(); }}
            className={cn("ml-auto inline-flex items-center gap-1 rounded-sm text-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring", TOUCH)}>
            Open full profile <ExternalLink aria-hidden className="size-3.5" />
          </Link>
        </div>
        <InlineErrorBoundary message="Couldn't load this customer." renderFallback={(retry) => <Failure className="p-0" message="Couldn't load this customer. Try again." retry={retry} />}>
          <QuickProfile profile={profile} headingId={headingId} tab={tab} onTab={setTab} />
        </InlineErrorBoundary>
      </DialogContent>
    </Dialog>
  );
}

function QuickProfile({ profile, headingId, tab, onTab }: { profile: ReturnType<typeof useCustomerDetail>; headingId: string; tab: ProfileTab | undefined; onTab: (tab: ProfileTab) => void }) {
  if (profile === undefined) return <SkeletonRows label="Loading customer" rows={5} />;
  if (profile === null) return <EmptyState compact>Customer not found. It may have been removed.</EmptyState>;
  return <ProfileView profile={profile} mode="drawer" tab={tab} onTab={onTab} headingId={headingId} />;
}
