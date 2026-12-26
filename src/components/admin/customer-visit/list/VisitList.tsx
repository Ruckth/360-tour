import { Settings } from "lucide-react";
import { useEffect } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { ButtonLink } from "@/components/ui/button";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import type { VisitListProps } from "../types";
import { whenIdle } from "../load/when-idle";
import { useMyPermissions } from "../use-my-permissions";
import { loadPageCode } from "./page-code";
import TodayList from "./parts/TodayList";

/** Today and all customers. `children` is today's directory: all customers, and everything for people without the new list. */
export default function VisitList({ scope, children }: VisitListProps) {
  const permissions = useMyPermissions();
  const { companyScope } = useStaffAccess();
  const opens = permissions.length > 0;
  useEffect(() => { if (opens) return whenIdle(loadPageCode); }, [opens]);
  if (!opens) return children;
  const directory = companyScope || permissions.includes("openAll");
  const settings = permissions.includes("setup")
    ? <ButtonLink href="/admin/customers/settings" variant="ghost" size="sm" className="min-h-11"><Settings aria-hidden className="size-4" />Customer settings</ButtonLink>
    : null;
  const tabs = directory || settings ? (
    <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-2 px-4 pt-4 sm:px-6">
      {directory ? <nav aria-label="Customers">
      <SegmentedTabs as="nav" label="Today or all customers" value={scope} tabs={[
        { value: "today", label: "Today", href: "/admin/customers?scope=today" },
        { value: "all", label: "All customers", href: "/admin/customers?scope=all" },
      ]} />
      </nav> : <span />}
      {settings}
    </div>
  ) : null;
  if (directory && scope === "all") return <>{tabs}{children}</>;
  return (
    <>
      {tabs}
      <div className="mx-auto w-full max-w-3xl px-4 py-4 sm:px-6">
        <h1 className="mb-3 text-xl font-semibold">Today’s customers</h1>
        <InlineErrorBoundary message="Couldn't load today. Check your connection and try again." resetKey="today">
          <TodayList permissions={permissions} />
        </InlineErrorBoundary>
      </div>
    </>
  );
}
