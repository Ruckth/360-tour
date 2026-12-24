import { createFileRoute } from "@tanstack/react-router";
import { CustomerProfile } from "@/components/admin/customers/CustomerProfile";
import { customerPath, parseProfileTab, type ProfileTab } from "@/components/admin/customers/customer-ui";
import { useRouter } from "@/platform/navigation";
import { withSearch } from "@/platform/href";
import { StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/customers/$id")({
  // The open tab lives in the URL (?tab=), so refresh and a shared link reopen it; unknown values are dropped.
  validateSearch: (search: Record<string, unknown>): { tab?: ProfileTab } => ({ tab: parseProfileTab(search.tab) }),
  component: StartAdminCustomerRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminCustomerRoute() {
  const { id } = Route.useParams();
  const { tab } = Route.useSearch();
  const router = useRouter();
  // Replace, so Back leaves the profile rather than stepping through tabs.
  return <CustomerProfile key={id} customerId={id} tab={tab} onTab={(next) => router.replace(next === "transactions" ? customerPath(id) : withSearch(customerPath(id), `tab=${next}`), { scroll: false })} />;
}
