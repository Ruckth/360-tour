import { useConvex } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Suspense, useEffect, type ReactNode } from "react";
import { askAhead, askVisit } from "./load/ask-ahead";
import LoadFailed, { lazyPart } from "./load/lazy-part";
import { loadVisitCode } from "./page/visit-code";
import type { VisitSearch } from "./page/visit-url";
import { useMyPermissions } from "./use-my-permissions";

// A list that didn't arrive leaves the page without it.
const ListBeside = lazyPart(() => import("./list/parts/ListBeside"), "default", { failed: ({ children }) => children });
const VisitPage = lazyPart(() => import("./page/VisitPage"), "default", {
  failed: ({ children }, failure) => <><div className="px-4 py-2 sm:px-6"><LoadFailed {...failure} /></div>{children}</>,
});

/**
 * The visit page with today's list beside it, at a customer's address or a visit's own. `children`: what the
 * address shows someone the page isn't open to.
 */
export default function VisitRoute({ customerId, children, ...search }: VisitSearch & { customerId: string | null; children: ReactNode }) {
  const client = useConvex();
  const permissions = useMyPermissions();
  const { visit, tab = "visit" } = search;
  // The code of the page, its steps and cards, and what it asks first (page/use-page-data) come together. Left to
  // themselves the page waits for the list around it, the visit for the page, and the steps for the visit.
  useEffect(() => {
    if (!permissions.length) return;
    VisitPage.preload();
    if (tab === "visit") loadVisitCode();
    const known = { customerId: customerId as Id<"customers"> | null, visit };
    if (tab === "visit") askAhead(client, permissions, known);
    else askVisit(client, known);
  }, [client, permissions, customerId, visit, tab]);
  // What this person may see of a profile, the same for every customer: the Profile tab asks for its parts by it.
  useEffect(() => permissions.length ? client.watchQuery(api.pos.customers.customerLens, {}).onUpdate(() => {}) : undefined, [client, permissions]);
  return <Suspense><ListBeside visit={visit}><VisitPage key={customerId ?? visit} customerId={customerId} {...search}>{children}</VisitPage></ListBeside></Suspense>;
}
