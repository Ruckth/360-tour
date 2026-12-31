import { api } from "convex/_generated/api";
import { usePageSearchParams, useRouter } from "@/platform/navigation";
import { lazy, Suspense, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { cn } from "@/lib/utils";
import { HowTo } from "./how-to/HowTo";
import { MobileSectionPicker } from "./MobileSectionPicker";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { ADMIN_SETTINGS_TABS, adminSettingsTab, adminSettingsTabPath, isOwnerOnlySettingsTab, type AdminSettingsTab } from "./admin-routes";
import { AppointmentDefaultsEditor } from "./IntakeProfileEditor";
import { NotSwitchedOn } from "./NotSwitchedOn";
import { SetupChecklistCard } from "./SetupChecklist";
import { useStaffAccess } from "./staff-access";
import { TeamSettings } from "./TeamSettings";
import { GuestPaymentsSettings } from "./GuestPaymentsSettings";
import { WebsiteSettings } from "./WebsiteSettings";
import { BranchesSettings } from "./branch/BranchesSettings";
import { ChannelsPanel } from "./AdminChannelsPanel";
import { SettingsForm } from "./AdminSettingsForm";
import { NotificationsTab } from "./notifications/NotificationsTab";
import { PanelSpinner } from "./AdminSettingsPanel";
import { useKeptQuery } from "@/shared/convex/kept-queries";

const TABS = ADMIN_SETTINGS_TABS;
// Checkout rules carries the commerce copy catalog; only its tab loads it.
const CheckoutRulesPanel = lazy(() => import("./checkout-rules/CheckoutRulesPanel").then((module) => ({ default: module.CheckoutRulesPanel })));
type Tab = AdminSettingsTab;

export function AdminSettingsView() {
  const router = useRouter();
  // This page's own URL: while another page loads, the open tab stays (not Business, the default).
  const searchParams = usePageSearchParams();
  const access = useStaffAccess();
  // Changing settings needs the settings capability; the owner-only tabs (isOwnerOnlySettingsTab) need manageTeam.
  const readOnly = !access.capabilities.settings;
  // Team and Branches sit near the front so on a phone they start on screen instead of past the edge.
  const tabs = [...TABS]
    .sort(
      (a, b) =>
        Number(b.id === "business") - Number(a.id === "business") ||
        Number(b.id === "team") - Number(a.id === "team") ||
        Number(b.id === "branches") - Number(a.id === "branches"),
    )
    .filter(({ id }) => !isOwnerOnlySettingsTab(id) || access.capabilities.manageTeam);
  // The tab lives in the URL (?tab=notifications) so the setup checklist can link straight to it.
  const requested = adminSettingsTab(searchParams.get("tab"));
  const tab: Tab = tabs.some(({ id }) => id === requested) ? requested : "business";
  const [dirty, setDirty] = useState(false);
  const [intakeDirty, setIntakeDirty] = useState(false);
  const { confirmDiscard } = useUnsavedGuard(dirty || intakeDirty);
  const setTab = async (next: Tab) => {
    if (next === tab) return true;
    if (!(await confirmDiscard())) return false;
    setDirty(false);
    setIntakeDirty(false);
    // Asked above; the old tab's guard is still mounted until the new tab renders.
    router.replace(adminSettingsTabPath(next), { scroll: false, ignoreBlocker: true });
    return true;
  };
  const settings = useKeptQuery(api.settings.settings.get, {});

  return (
    <div className="mx-auto grid w-full max-w-6xl grid-cols-[minmax(0,1fr)] gap-5 px-4 py-4 sm:px-6 sm:py-6">
      {readOnly && tab !== "checkoutRules" ? (
        <Alert data-testid="read-only-banner">
          <AlertDescription><strong className="font-semibold">View only.</strong> To change a setting, ask the owner.</AlertDescription>
        </Alert>
      ) : null}
      <MobileSectionPicker label="Settings sections" sections={tabs.map(({ id, label, keywords }) => ({ value: id, label, keywords }))} value={tab} onSelect={setTab} />
      <div className="hidden sm:block">
        <SegmentedTabs
          id="settings"
          tabs={tabs.map(({ id, label }) => ({ value: id, label }))}
          value={tab}
          onValueChange={(next) => void setTab(next)}
          label="Settings sections"
        />
      </div>
      <div className="flex justify-end empty:hidden"><HowTo page={adminSettingsTabPath(tab)} /></div>
      {tab === "business" ? <SetupChecklistCard /> : null}
      {tab === "business" ? <NotSwitchedOn /> : null}

      <div {...tabPanelProps("settings", tab)} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
        {tab === "channels" ? (
          <ChannelsPanel />
        ) : tab === "checkoutRules" ? (
          <Suspense fallback={<PanelSpinner label="Loading checkout rules" />}><CheckoutRulesPanel onDirtyChange={setDirty} /></Suspense>
        ) : tab === "team" ? (
          <TeamSettings key={searchParams.get("people") === "marketing" ? "marketing" : "team"} filterMarketing={searchParams.get("people") === "marketing"} onDirtyChange={setDirty} confirmDiscard={confirmDiscard} />
        ) : tab === "branches" ? (
          <BranchesSettings />
        ) : tab === "guestPayments" ? (
          <GuestPaymentsSettings />
        ) : settings === undefined ? (
          <PanelSpinner label="Loading settings" />
        ) : tab === "website" ? (
          <WebsiteSettings settings={settings} />
        ) : tab === "business" ? (
          <SettingsForm key={tab} section="business" settings={settings} readOnly={readOnly} onDirtyChange={setDirty} />
        ) : tab === "bookingRules" ? (
          <>
            <SettingsForm key={tab} section="bookingRules" settings={settings} readOnly={readOnly} onDirtyChange={setDirty} />
            {access.capabilities.manageTeam ? <AppointmentDefaultsEditor onDirtyChange={setIntakeDirty} /> : null}
          </>
        ) : tab === "ai" ? (
          <SettingsForm key={tab} section="ai" settings={settings} readOnly={readOnly} onDirtyChange={setDirty} />
        ) : (
          <NotificationsTab settings={settings} readOnly={readOnly} onDirtyChange={setDirty} />
        )}
      </div>

      {tab !== "business" ? (
        <SetupChecklistCard
          compact
          className={cn((tab === "team" || tab === "branches") && "max-w-4xl")}
        />
      ) : null}
    </div>
  );
}
