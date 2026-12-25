import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useQuery } from "convex/react";
import type { ReactNode } from "react";
import { customerVisitPath } from "@/components/admin/customer-visit/page/visit-links";
import { useStaffAccess } from "@/components/admin/staff-access";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import type { AppHref } from "@/platform/href";
import { useForToday } from "./use-for-today";

type PageTarget = { visit: string } | { customerId: string };
type Props = {
  target: PageTarget;
  /** What this place showed before the visit page, unchanged: shown while the page is off. */
  off: ReactNode;
  /** The link, only when its page opens for this person. */
  children: (href: AppHref, customerId: string | null, name: string | null) => ReactNode;
  /** While the page is on and this one doesn't open for them. */
  closed?: ReactNode;
};

/** A link from another desk page into the customer visit page. */
export function PageLink({ target, off, closed = null, children }: Props) {
  const access = useStaffAccess();
  if (access.customerSwitches?.visit !== true) return off;
  // Without a switch of their own nothing of the page opens, and the read would refuse.
  if (access.role !== "owner" && !access.customerPages) return closed;
  return (
    <InlineErrorBoundary resetKey={"visit" in target ? target.visit : target.customerId} message="" renderFallback={() => closed}>
      <Target target={target} closed={closed}>{children}</Target>
    </InlineErrorBoundary>
  );
}

function Target({ target, closed, children }: Pick<Props, "target" | "closed" | "children">) {
  const found = useQuery(api.visits.pageLink.target, useForToday("visit" in target ? { visit: target.visit } : { customerId: target.customerId as Id<"customers"> }));
  if (!found) return closed ?? null;
  const visit = "visit" in target ? target.visit : undefined;
  return children(found.customerId ? customerVisitPath(found.customerId, visit ? { visit } : {}) : `/admin/customers/visit/${visit}` as AppHref, found.customerId, found.name);
}

/** The visit page for a customer, or `erased` for a record that was erased: it has no visit page. */
export function UnlessErased({ customerId, erased, children }: { customerId: string; erased: ReactNode; children: ReactNode }) {
  const access = useStaffAccess();
  if (access.role !== "owner" && !access.customerPages) return children;
  return (
    <InlineErrorBoundary resetKey={customerId} message="" renderFallback={() => children}>
      <Erased customerId={customerId} erased={erased}>{children}</Erased>
    </InlineErrorBoundary>
  );
}

function Erased({ customerId, erased, children }: { customerId: string; erased: ReactNode; children: ReactNode }) {
  return useQuery(api.visits.pageLink.erased, { customerId: customerId as Id<"customers"> }) ? erased : children;
}
