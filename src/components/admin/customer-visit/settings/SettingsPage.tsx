import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { Suspense, type ComponentType, type ReactNode } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import type { SettingsTab } from "./settings-tabs";
import { lazyPart } from "../load/lazy-part";

const TABS: Record<SettingsTab, ComponentType> = {
  activities: lazyPart(() => import("./ActivitiesTab")),
  forms: lazyPart(() => import("./FormsTab")),
  receipts: lazyPart(() => import("../papers/ReceiptsTab")),
  permissions: lazyPart(() => import("../access/PermissionsTab")),
};
const LABELS: Record<SettingsTab, string> = { activities: "Activities", forms: "Forms", receipts: "Receipts", permissions: "Permissions" };

/** Settings of the customer visit page (`/admin/customers/settings?tab=`), for people with `setup`; Permissions for the owner. Each tab is its owner's file. */
export default function SettingsPage({ tab = "activities", children }: { tab?: SettingsTab; /** Shown to people who may not open it. */ children: ReactNode }) {
  const mine = useQuery(api.visits.access.mine, {});
  if (!mine) return <SkeletonRows label="Loading settings" rows={5} />;
  if (!mine.permissions.includes("setup") || tab === "permissions" && !mine.owner) return children;
  const Tab = TABS[tab];
  return (
    <div className="mx-auto grid w-full min-w-0 max-w-6xl gap-4 px-4 py-4 sm:px-6">
      <h2 className="text-2xl font-semibold tracking-tight">Customer settings</h2>
      <SegmentedTabs as="nav" label="Settings" value={tab} tabs={(Object.keys(LABELS) as SettingsTab[])
        .filter(value => value !== "permissions" || mine.owner)
        .map(value => ({ value, label: LABELS[value], href: `/admin/customers/settings?tab=${value}` }))} />
      <Suspense fallback={<SkeletonRows label="Loading settings" rows={5} />}><Tab /></Suspense>
    </div>
  );
}
