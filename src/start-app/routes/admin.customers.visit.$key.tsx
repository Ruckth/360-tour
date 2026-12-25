import { createFileRoute, notFound } from "@tanstack/react-router";
import { Suspense } from "react";
import LoadFailed, { lazyPart } from "@/components/admin/customer-visit/load/lazy-part";
import { useStaffAccess } from "@/components/admin/staff-access";
import { parseVisitKey } from "convex/shared/visitKey";
import { StartAdminNotFound, StartAdminViewError } from "../admin/AdminBoundaries";

// A list that didn't arrive leaves the page without it.
const ListBeside = lazyPart(() => import("@/components/admin/customer-visit/list/parts/ListBeside"), "default", { failed: ({ children }) => children });
const VisitPage = lazyPart(() => import("@/components/admin/customer-visit/page/VisitPage"), "default", {
  failed: ({ children }, failure) => <><div className="px-4 py-2 sm:px-6"><LoadFailed {...failure} /></div>{children}</>,
});

/** A visit without a linked customer. Not there while the visit page is off. */
export const Route = createFileRoute("/admin/customers/visit/$key")({
  beforeLoad: ({ params }) => {
    if (!parseVisitKey(params.key)) throw notFound();
  },
  component: StartAdminVisitRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminVisitRoute() {
  const { key } = Route.useParams();
  const missing = <StartAdminNotFound />;
  if (!useStaffAccess().customerSwitches?.visit) return missing;
  return <Suspense><ListBeside visit={key}><VisitPage key={key} customerId={null} visit={key}>{missing}</VisitPage></ListBeside></Suspense>;
}
