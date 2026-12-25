import { createFileRoute } from "@tanstack/react-router";
import { CustomerProfile } from "@/components/admin/customers/CustomerProfile";
import { UnlessErased } from "@/components/admin/customers/PageLink";
import { customerPath, parseProfileTab, type ProfileTab } from "@/components/admin/customers/customer-ui";
import VisitRoute from "@/components/admin/customer-visit/VisitRoute";
import { parseVisitParams, parseVisitTab, type VisitSearch, type VisitTab } from "@/components/admin/customer-visit/page/visit-url";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useRouter } from "@/platform/navigation";
import { withSearch } from "@/platform/href";
import { StartAdminViewError } from "../admin/AdminBoundaries";

type CustomerSearch = Omit<VisitSearch, "tab"> & { tab?: ProfileTab | VisitTab };

export const Route = createFileRoute("/admin/customers/$id")({
  // The open tab lives in the URL (?tab=), so refresh and a shared link reopen it; unknown values are dropped.
  // The visit page's tabs and parameters pass here too: only the signed-in person's access says whether it is on.
  validateSearch: (search: Record<string, unknown>): CustomerSearch => ({ tab: parseProfileTab(search.tab) ?? parseVisitTab(search.tab), ...parseVisitParams(search) }),
  component: StartAdminCustomerRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminCustomerRoute() {
  const { id } = Route.useParams();
  const { tab, ...search } = Route.useSearch();
  const router = useRouter();
  const visitPage = useStaffAccess().customerSwitches?.visit === true;
  // Replace, so Back leaves the profile rather than stepping through tabs.
  // The page's own address opens its first tab; on the visit page that is the visit, so there Transactions is named.
  const profile = <CustomerProfile key={id} customerId={id} tab={parseProfileTab(tab)} onTab={(next) => router.replace(next === "transactions" && !visitPage ? customerPath(id) : withSearch(customerPath(id), `tab=${next}`), { scroll: false })} />;
  if (!visitPage) return profile;
  return <UnlessErased customerId={id} erased={profile}><VisitRoute customerId={id} tab={parseVisitTab(tab)} {...search}>{profile}</VisitRoute></UnlessErased>;
}
