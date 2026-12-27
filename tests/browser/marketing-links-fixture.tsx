import type { Id } from "convex/_generated/dataModel";
import type { ListResults } from "convex/shared/marketingResults";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { CampaignEditor, CampaignsView } from "@/components/admin/marketing/CampaignsView";
import { LinkEditor } from "@/components/admin/marketing/LinkEditor";
import { LinksView } from "@/components/admin/marketing/LinksView";
import { EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { SpendDialog } from "@/components/admin/marketing/SpendDialog";
import type { CampaignRow, LinkRow, MarketingActions, MarketingProperty } from "@/components/admin/marketing/types";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Toast } from "@/components/ui/toast";
import { unsafeHref } from "@/platform/href";
import "@/app.css";

/*
 * Marketing "frequent tasks, fewer clicks": Links & QR and Campaigns. Each scenario opens straight on
 * its state, on an Auralis Cove (Koh Samui) data set:
 *   scenario=new-link          New link sheet: Name typed, the slug made from it, Campaign, Opens
 *   scenario=link-live         the list after Create & copy: "Link live · Copied" with Undo
 *   scenario=picker-new        New link sheet with no campaigns yet: the picker's new campaign field
 *   scenario=new-campaign      New campaign sheet with the preset chips
 *   scenario=campaign-menu     Campaigns list with a row menu open on Add spend
 *   scenario=spend-chips       Add spend with the date chips
 *   scenario=links-results     Links list with Bookings · Net · 30 d and Results links (the default)
 *   scenario=links-partial     the same after a read that stopped early: Partial, ≥ figures, — for rows not counted
 *   theme=dark                 dark app theme
 * Saves are recorded on document.body.dataset (saveLink, saveCampaign, setStatus, spend, copied).
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const scenario = params.get("scenario") ?? "links-results";
// The New link sheet starts on the campaign this device used last.
if (scenario === "new-link") localStorage.setItem("marketing.links.lastCampaign", "c-sk");
const origin = "https://auraliscove.co";
const TODAY = "2026-11-09";
const NOW = Date.parse("2026-11-09T03:00:00Z");
const audit = { createdAt: 0, updatedAt: 1, updatedByEmail: "narin@auraliscove.co" };
const record = (key: string, value: unknown) => {
  document.body.dataset[key] = JSON.stringify(value);
};

const campaign = (id: string, name: string, source: string, medium: string, status: CampaignRow["status"], counts: { links: number; opens: number; budget?: number }): CampaignRow => ({
  _id: id as Id<"marketingCampaigns">, _creationTime: 0, name, source, medium, status, ...audit,
  linkCount: counts.links, couponCount: 0, opens: counts.opens, countsCapped: false, ...(counts.budget ? { budget: counts.budget } : {}),
});
const campaigns: CampaignRow[] = [
  campaign("c-sk", "Songkran 2027 · Instagram", "instagram", "social", "active", { links: 2, opens: 418, budget: 3000000 }),
  campaign("c-fb", "Facebook · Always on", "facebook", "social", "active", { links: 1, opens: 1260 }),
  campaign("c-maps", "Google Maps · Profile", "google", "organic", "active", { links: 1, opens: 902 }),
  campaign("c-line", "LINE · Rich menu", "line", "messaging", "paused", { links: 1, opens: 233 }),
  campaign("c-spa", "Spa week · Lamai posters", "print", "qr", "draft", { links: 1, opens: 0 }),
];

const link = (id: string, slug: string, name: string, campaignId: string, status: LinkRow["status"], opens: number, extra: Partial<LinkRow> = {}): LinkRow => ({
  _id: id as Id<"marketingLinks">, _creationTime: 0, slug, name, campaignId: campaignId as Id<"marketingCampaigns">,
  campaignName: campaigns.find((item) => item._id === campaignId)!.name, destination: { kind: "booking" }, entry: "link",
  status, opens, ...audit, shortUrlPath: `/${slug}`, ...extra,
});
const links: LinkRow[] = [
  link("l-f", "f", "Facebook page button", "c-fb", "active", 1260, { placement: "Page button" }),
  link("l-ig", "ig", "Instagram bio", "c-sk", "active", 342),
  link("l-sk", "songkran-reel", "Songkran reel · 3 nights", "c-sk", "active", 76, { destination: { kind: "villa", propertySlug: "mossbell" } }),
  link("l-m", "m", "Google Maps website", "c-maps", "active", 902, { destination: { kind: "home" } }),
  link("l-l", "l", "LINE rich menu", "c-line", "paused", 233, { destination: { kind: "chat" } }),
  link("l-spa", "spa-week", "Spa week poster · Lamai café", "c-spa", "draft", 0, { entry: "qr", destination: { kind: "services" } }),
];
const properties: MarketingProperty[] = [
  { _id: "p1" as Id<"properties">, slug: "mossbell", name: "Mossbell Pool Villa", pricePerNight: 1250000, currency: "THB", maxGuests: 4, status: "active", directDiscountPercent: 10 },
  { _id: "p2" as Id<"properties">, slug: "tideglass", name: "Tideglass Beach House", pricePerNight: 1890000, currency: "THB", maxGuests: 6, status: "active", directDiscountPercent: 10 },
];
// Last touch, sale dates 10 Oct – 8 Nov: paid stays and net in satang, as listResults returns them.
const results: ListResults = {
  from: "2026-10-10", to: "2026-11-08", truncated: false, ready: true, behind: 0,
  campaigns: [
    { id: "c-fb" as Id<"marketingCampaigns">, bookings: 4, net: 8640000 },
    { id: "c-sk" as Id<"marketingCampaigns">, bookings: 3, net: 6120000 },
    { id: "c-maps" as Id<"marketingCampaigns">, bookings: 2, net: 3780000 },
    { id: "c-line" as Id<"marketingCampaigns">, bookings: 0, net: 450000 },
  ],
  links: [
    { id: "l-f" as Id<"marketingLinks">, bookings: 4, net: 8640000 },
    { id: "l-ig" as Id<"marketingLinks">, bookings: 2, net: 4180000 },
    { id: "l-sk" as Id<"marketingLinks">, bookings: 1, net: 1940000 },
    { id: "l-m" as Id<"marketingLinks">, bookings: 2, net: 3780000 },
    { id: "l-l" as Id<"marketingLinks">, bookings: 0, net: 450000 },
  ],
  coupons: [],
};

const actions: MarketingActions = {
  checkSlug: async ({ slug }) => (links.some((item) => item.slug === slug) ? { ok: false, slug, reason: "taken" } : { ok: true, slug }),
  saveLink: async (args) => {
    record("saveLink", args);
    return "l-new" as Id<"marketingLinks">;
  },
  setLinkStatus: async (args) => {
    record("setStatus", args);
    return null;
  },
  saveCampaign: async (args) => {
    record("saveCampaign", args);
    return "c-new" as Id<"marketingCampaigns">;
  },
  setCampaignStatus: async (args) => {
    record("setStatus", args);
    return args.expectedUpdatedAt === undefined ? null : args.expectedUpdatedAt + 1;
  },
  saveCoupon: async () => {
    throw new Error("Not in this fixture");
  },
  setCouponStatus: async () => {
    throw new Error("Not in this fixture");
  },
  testQuote: async () => {
    throw new Error("Not in this fixture");
  },
};
const noop = () => {};
const common = { origin, today: TODAY, campaignsHref: unsafeHref("/admin/marketing/campaigns"), properties, coupons: [] };

function NewLinkSheet({ none = false }: { none?: boolean }) {
  return (
    <EditorSheet
      open
      onClose={noop}
      wide
      header={
        <>
          <SheetTitle>New link</SheetTitle>
          <SheetDescription>It starts counting opens as soon as it’s live.</SheetDescription>
        </>
      }
    >
      <LinkEditor
        {...common}
        preset={none ? undefined : { name: "Instagram story · Songkran" }}
        links={links}
        campaigns={none ? [] : campaigns}
        actions={actions}
        onDone={(message, made) => record("done", { message, made })}
        onCancel={noop}
        onDuplicate={noop}
      />
    </EditorSheet>
  );
}

function NewCampaignSheet() {
  return (
    <EditorSheet open onClose={noop} header={<><SheetTitle>New campaign</SheetTitle><SheetDescription>Start it now, or save a draft.</SheetDescription></>}>
      <CampaignEditor
        campaigns={campaigns}
        today={TODAY}
        linksHref={unsafeHref("/admin/marketing/links")}
        couponHref={() => unsafeHref("/admin/marketing/coupons")}
        pending={false}
        actions={actions}
        onStatus={async () => {}}
        onDone={(message, made) => record("done", { message, made })}
        onCancel={noop}
      />
    </EditorSheet>
  );
}

function CampaignsList({ openMenu = false }: { openMenu?: boolean }) {
  // The row menu is a popover: open it the way staff do, so the page starts on Add spend.
  useEffect(() => {
    // The table's menu on wide screens, the card's on phones: whichever is showing.
    const menus = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Actions for Songkran 2027 · Instagram"]')];
    if (openMenu) menus.find((menu) => menu.offsetParent !== null)?.click();
  }, [openMenu]);
  return (
    <CampaignsView
      campaigns={campaigns}
      links={links}
      coupons={[]}
      today={TODAY}
      linksHref={unsafeHref("/admin/marketing/links")}
      couponHref={() => unsafeHref("/admin/marketing/coupons")}
      actions={actions}
      results={results}
      onSaveSpend={async (draft) => record("spend", draft)}
    />
  );
}

// The read stopped at its budget before it reached the Songkran reel and the Maps link.
const partial: ListResults = { ...results, truncated: true, links: results.links.filter((row) => row.id !== "l-sk" && row.id !== "l-m") };

function LinksList({ live = false, cut = false }: { live?: boolean; cut?: boolean }) {
  const list = live ? [link("l-new", "instagram-story-songkran", "Instagram story · Songkran", "c-sk", "active", 0), ...links] : links;
  return (
    <>
      <LinksView {...common} brand="Auralis Cove" links={list} campaigns={campaigns} actions={actions} results={cut ? partial : results} />
      {/* What Create & copy leaves on screen: the shared toast with Undo (LinksView shows it after the save). */}
      {live ? (
        <Toast
          current={{ id: 1, message: "Link live · Copied", action: { label: "Undo", run: () => actions.setLinkStatus({ linkId: "l-new" as Id<"marketingLinks">, status: "draft" }) } }}
          dismiss={noop}
          run={async () => {
            await actions.setLinkStatus({ linkId: "l-new" as Id<"marketingLinks">, status: "draft" });
          }}
        />
      ) : null}
    </>
  );
}

function Page() {
  switch (scenario) {
    case "new-link":
      return <><LinksList /><NewLinkSheet /></>;
    case "picker-new":
      return <><LinksList /><NewLinkSheet none /></>;
    case "link-live":
      return <LinksList live />;
    case "links-partial":
      return <LinksList cut />;
    case "new-campaign":
      return <><CampaignsList /><NewCampaignSheet /></>;
    case "campaign-menu":
      return <CampaignsList openMenu />;
    case "spend-chips":
      return (
        <>
          <CampaignsList />
          <SpendDialog open onOpenChange={noop} campaigns={[{ id: campaigns[0]!._id, name: campaigns[0]!.name }]} now={NOW} onSave={async (draft) => record("spend", draft)} />
        </>
      );
    default:
      return <LinksList />;
  }
}

createRoot(document.getElementById("root")!).render(
  <ConfirmProvider>
    <main className="min-h-dvh bg-background text-foreground">
      <h1 className="sr-only">Marketing quick tasks</h1>
      <Page />
    </main>
  </ConfirmProvider>,
);
