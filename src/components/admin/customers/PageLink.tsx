import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useQuery } from "convex/react";
import { useMemo, type ReactNode } from "react";
import { customerVisitPath } from "@/components/admin/customer-visit/page/visit-links";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { useStaffAccess } from "@/components/admin/staff-access";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import type { AppHref } from "@/platform/href";
import { useKeptQueryStatus } from "@/shared/convex/kept-queries";
import { useForToday } from "./use-for-today";

type PageTarget = { visit: string } | { customerId: string };
type Found = FunctionReturnType<typeof api.visits.pageLink.target>;
type Props = {
  target: PageTarget;
  /** What useTodayLinks says about this visit: no question of its own then. */
  known?: Found | "asked";
  /** What this place showed before the visit page, unchanged: shown while the page is off. */
  off: ReactNode;
  /** The link, only when its page opens for this person. */
  children: (href: AppHref, customerId: string | null, name: string | null) => ReactNode;
  /** While the page is on and this one doesn't open for them. */
  closed?: ReactNode;
};

/** Whether this person's links into the visit page are asked for. Without a switch of their own nothing of it opens, and the read would refuse. */
export const asksForLinks = (access: Pick<StaffAccessView, "role" | "customerPages" | "customerSwitches">) =>
  access.customerSwitches?.visit === true && (access.role === "owner" || access.customerPages === true);

/** The links of the visits Today lists, asked in one question beside the lists. A visit it does not answer is asked by its own link. */
export function useTodayLinks(): (visit: string) => Found | "asked" | undefined {
  const { data, status } = useKeptQueryStatus(api.visits.pageLink.today, useForToday(asksForLinks(useStaffAccess()) ? {} : "skip"));
  return useMemo(() => {
    const links = new Map(data?.map(({ visit, found }) => [visit, found]));
    return (visit) => status === "pending" ? "asked" : links.get(visit);
  }, [data, status]);
}

/** A link from another desk page into the customer visit page. */
export function PageLink({ target, known, off, closed = null, children }: Props) {
  const access = useStaffAccess();
  if (access.customerSwitches?.visit !== true) return off;
  if (!asksForLinks(access)) return closed;
  if (known === "asked") return closed;
  if (known !== undefined) return linkTo(target, known, closed, children);
  return (
    <InlineErrorBoundary resetKey={"visit" in target ? target.visit : target.customerId} message="" renderFallback={() => closed}>
      <Target target={target} closed={closed}>{children}</Target>
    </InlineErrorBoundary>
  );
}

function Target({ target, closed, children }: Pick<Props, "target" | "closed" | "children">) {
  const found = useQuery(api.visits.pageLink.target, useForToday("visit" in target ? { visit: target.visit } : { customerId: target.customerId as Id<"customers"> }));
  return linkTo(target, found, closed, children);
}

function linkTo(target: PageTarget, found: Found | undefined, closed: ReactNode, children: Props["children"]) {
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
