import { createFileRoute, redirect } from "@tanstack/react-router";
import AdminCheckoutPage from "@/components/checkout/AdminCheckoutPage";
import { parseCheckoutSource } from "@/components/checkout/checkout-source";
import { StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/checkout/")({
  // Old `?bill=` links (from before orders) open the same order under its new URL, before the page renders.
  beforeLoad: ({ location }) => {
    const source = parseCheckoutSource(new URLSearchParams(location.searchStr));
    if (source.kind === "order" && source.legacy) throw redirect({ to: "/admin/checkout", search: { order: source.id }, replace: true, statusCode: 307 });
  },
  component: StartAdminCheckoutRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminCheckoutRoute() {
  return <AdminCheckoutPage />;
}
