import { createFileRoute, redirect } from "@tanstack/react-router";
import AdminCheckoutPage from "@/components/checkout/AdminCheckoutPage";
import { parseCheckoutSource } from "@/components/checkout/checkout-source";
import { StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/checkout/")({
  // Old `?bill=` links (from before orders) open the same order under its new URL, before the page renders.
  // Only `bill` becomes `order`; the link's other params (?timing=1) stay where they were.
  beforeLoad: ({ location }) => {
    const source = parseCheckoutSource(new URLSearchParams(location.searchStr));
    if (source.kind !== "order" || !source.legacy) return;
    const search = Object.fromEntries(Object.entries(location.search).map(([key, value]) => (key === "bill" ? ["order", source.id] : [key, value])));
    throw redirect({ to: "/admin/checkout", search, replace: true, statusCode: 307 });
  },
  component: StartAdminCheckoutRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminCheckoutRoute() {
  return <AdminCheckoutPage />;
}
