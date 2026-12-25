import { createFileRoute } from "@tanstack/react-router";
import { Suspense } from "react";
import { lazyPart } from "@/components/admin/customer-visit/load/lazy-part";
import { parseSettingsTab, type SettingsTab } from "@/components/admin/customer-visit/settings/settings-tabs";
import { useStaffAccess } from "@/components/admin/staff-access";
import { StartAdminNotFound, StartAdminViewError } from "../admin/AdminBoundaries";

const SettingsPage = lazyPart(() => import("@/components/admin/customer-visit/settings/SettingsPage"));

/** Settings of the visit page. Not there while the visit page is off. */
export const Route = createFileRoute("/admin/customers/settings")({
  validateSearch: (search: Record<string, unknown>): { tab?: SettingsTab } => ({ tab: parseSettingsTab(search.tab) }),
  component: StartAdminCustomerSettingsRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminCustomerSettingsRoute() {
  const { tab } = Route.useSearch();
  const missing = <StartAdminNotFound />;
  if (!useStaffAccess().customerSwitches?.visit) return missing;
  return <Suspense><SettingsPage tab={tab}>{missing}</SettingsPage></Suspense>;
}
