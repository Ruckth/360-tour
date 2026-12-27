import type { Id } from "convex/_generated/dataModel";
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { UnsavedChangesBlocker } from "@/hooks/use-unsaved-guard";
import { CouponEditor } from "@/components/admin/marketing/CouponEditor";
import { CouponRefusalsCard } from "@/components/admin/marketing/CouponRefusalsCard";
import { CouponsView, type CouponNet } from "@/components/admin/marketing/CouponsView";
import { readCouponFilters, writeCouponFilters, type CouponFilters } from "@/components/admin/marketing/coupon-quick-actions";
import type { CampaignRow, CouponDetail, CouponRow, LinkRow, MarketingProperty, RedemptionRow } from "@/components/admin/marketing/types";
import "@/app.css";

/*
 * Marketing › Coupons: the quick changes (marketing-quick-tasks brief A) on in-memory data, each
 * scenario opened straight on its state. ?scenario=
 *   list           the coupons list with Net · 30 d (default)
 *   menu           the list with SONGKRAN-15's row menu open
 *   stay-ended     LOYKRATHONG-12's row menu: its stay dates ended, so Extend is off and says why
 *   undo           the list right after Pause, with the Undo toast
 *   results        SONGKRAN-15's page on the Results tab (summary, ledger, refusals)
 *   test           SONGKRAN-15's page on the Test tab
 *   history        SONGKRAN-15's page on the History tab (links that suggest it link to Links & QR)
 *   duplicate      the builder prefilled from SONGKRAN-15 (/coupons/new?from=…)
 *   switch         the builder after typing 500 with % selected: switched to ฿
 *   qr             SONGKRAN-15's QR card dialog with copy buttons
 *   qr-draft       NEWYEAR-1000's QR card, whose only link is a draft: "Publish to download."
 * theme=dark for the dark theme. Mutations are recorded in order on document.body.dataset.calls;
 * document.body.dataset.url keeps the list's filters as they'd be in the address bar.
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const scenario = params.get("scenario") ?? "list";
const TODAY = "2026-12-21";
const NOW = Date.parse("2026-12-21T09:30:00+07:00");
const day = 86_400_000;

const audit = { createdAt: NOW - 40 * day, updatedAt: NOW - 2 * day, updatedByEmail: "narin@auraliscove.co" };
const campaigns: CampaignRow[] = [
  { _id: "songkran0000000000000000000000c1" as Id<"marketingCampaigns">, _creationTime: 0, name: "Songkran spa week", source: "instagram", medium: "social", status: "active", ...audit, linkCount: 2, couponCount: 1, opens: 412, countsCapped: false },
  { _id: "rainy000000000000000000000000c02" as Id<"marketingCampaigns">, _creationTime: 0, name: "Green season stays", source: "facebook", medium: "social", status: "active", ...audit, linkCount: 1, couponCount: 1, opens: 96, countsCapped: false },
];
const properties = [
  { _id: "pool-id" as Id<"properties">, name: "Tideglass Pool Residence", slug: "pool-villa", status: "active", pricePerNight: 850000, currency: "THB", maxGuests: 6, directDiscountPercent: 1000 },
  { _id: "garden-id" as Id<"properties">, name: "Garden Villa", slug: "garden-villa", status: "active", pricePerNight: 420000, currency: "THB", maxGuests: 4, directDiscountPercent: 0 },
] as MarketingProperty[];

type Rules = CouponDetail["rules"];
function coupon(id: string, code: string, status: CouponRow["status"], rules: Partial<Rules> & Pick<Rules, "benefit" | "scope">, extra: Partial<CouponRow> = {}): CouponDetail {
  const couponId = id as Id<"coupons">;
  const version = { _id: `${id}-v2` as Id<"couponVersions">, _creationTime: 0, couponId, version: 2, createdAt: NOW - 9 * day, createdByEmail: "narin@auraliscove.co", ...rules } as Rules;
  const first = { ...version, _id: `${id}-v1` as Id<"couponVersions">, version: 1, createdAt: NOW - 40 * day, bookTo: rules.bookTo ? "2026-12-31" : undefined } as Rules;
  return { _id: couponId, _creationTime: 0, code, status, currentVersion: 2, used: 0, discountGranted: 0, ...audit, rules: version, versions: [version, first], links: [], redemptions: [], ...extra };
}

const songkran = coupon("songkran15", "SONGKRAN-15", "active", { benefit: { kind: "percent", percent: 1500 }, scope: "accommodation", bookFrom: "2026-12-01", bookTo: "2027-01-15", stayTo: "2027-04-30", minNights: 2, maxSaving: 500000, usageLimit: 40 }, {
  campaignId: campaigns[0]!._id, campaignName: campaigns[0]!.name, used: 12, held: 2, discountGranted: 1_860_000, heldDiscount: 255_000,
});
const coupons: CouponDetail[] = [
  songkran,
  coupon("spa500", "SPA-500", "active", { benefit: { kind: "fixed", amount: 50000 }, scope: "services", eligibleKinds: ["service"], minEligibleSubtotal: 250000 }, { used: 9, discountGranted: 450_000 }),
  coupon("newyear1000", "NEWYEAR-1000", "active", { benefit: { kind: "fixed", amount: 100000 }, scope: "accommodation", bookFrom: "2026-12-26", bookTo: "2027-01-05" }),
  coupon("lobby10", "LOBBY-10", "paused", { benefit: { kind: "percent", percent: 1000 }, scope: "accommodation_and_services", eligibleKinds: ["service", "addon"], bookTo: "2027-02-28" }, { used: 3, discountGranted: 96_000 }),
  coupon("rainy20", "RAINY-20", "draft", { benefit: { kind: "percent", percent: 2000 }, scope: "accommodation", bookFrom: "2027-05-01", bookTo: "2027-09-30", stayFrom: "2027-05-01", stayTo: "2027-10-31" }, {
    campaignId: campaigns[1]!._id, campaignName: campaigns[1]!.name,
  }),
  coupon("loykrathong", "LOYKRATHONG-12", "active", { benefit: { kind: "percent", percent: 1200 }, scope: "accommodation", bookTo: "2026-11-30", stayFrom: "2026-11-01", stayTo: "2026-12-15" }, { used: 7, discountGranted: 712_000 }),
];

const link = (id: string, name: string, slug: string, couponId: string, status: LinkRow["status"], entry: LinkRow["entry"]): LinkRow =>
  ({
    _id: id as Id<"marketingLinks">, _creationTime: 0, slug, name, campaignId: campaigns[0]!._id, campaignName: campaigns[0]!.name, couponId: couponId as Id<"coupons">,
    couponCode: coupons.find((item) => item._id === couponId)?.code, destination: { kind: "home" }, entry, status, opens: 128, ...audit, shortUrlPath: `/${slug}`,
  }) as LinkRow;
const seedLinks: LinkRow[] = [
  link("lobbycard", "Lobby QR card", "lobby", "songkran15", "active", "qr"),
  link("igbio", "Instagram bio", "ig-songkran", "songkran15", "active", "link"),
  link("spadesk", "Spa desk card", "spa-desk", "spa500", "active", "qr"),
  link("rainyfb", "Facebook · green season", "rainy", "rainy20", "draft", "link"),
  link("newyearqr", "New Year · reception card", "newyear", "newyear1000", "draft", "qr"),
];

const redemption = (n: number, state: RedemptionRow["state"], discount: number, guestName: string, checkIn: string, checkOut: string, ago: number): RedemptionRow =>
  ({
    _id: `r${n}` as Id<"couponRedemptions">, _creationTime: 0, couponId: songkran._id, couponVersion: 2, code: songkran.code, bookingId: `b${n}` as Id<"bookings">, state, discount,
    createdAt: NOW - ago * day, updatedAt: NOW - ago * day + 3_600_000, booking: { guestName, checkIn, checkOut, confirmationCode: `AC-${4100 + n}` },
  }) as RedemptionRow;
songkran.redemptions = [
  redemption(1, "consumed", 255_000, "Somchai Wongsakul", "2027-01-04", "2027-01-06", 2),
  redemption(2, "held", 127_500, "Emma Clarke", "2027-01-10", "2027-01-12", 1),
  redemption(3, "consumed", 382_500, "Kanya Srisuk", "2026-12-28", "2027-01-01", 6),
  redemption(4, "released", 127_500, "Lukas Meyer", "2026-12-23", "2026-12-25", 9),
  redemption(5, "reversed", 255_000, "Aiko Tanaka", "2026-12-18", "2026-12-20", 15),
];
const refusals = { since: "2026-11-22", total: 7, byProblem: [{ problem: "min_nights" as const, count: 4 }, { problem: "expired" as const, count: 2 }, { problem: "wrong_property" as const, count: 1 }, { problem: "coupon_worse" as const, count: 3 }], bySurface: [{ surface: "booking" as const, count: 6 }, { surface: "admin_booking" as const, count: 1 }] };
const net: CouponNet = {
  status: "ready", from: "2026-11-21", to: "2026-12-20", truncated: false, ready: true, behind: 0,
  rows: [
    { couponId: songkran._id, paidStays: 10, net: 18_450_000 },
    { couponId: "spa500" as Id<"coupons">, paidStays: 9, net: 2_360_000 },
    { couponId: "loykrathong" as Id<"coupons">, paidStays: 2, net: 3_920_000 },
  ],
};

function record(name: string, args: unknown) {
  const calls = JSON.parse(document.body.dataset.calls ?? "[]");
  document.body.dataset.calls = JSON.stringify([...calls, { name, args }]);
}
const later = () => new Promise((resolve) => window.setTimeout(resolve, 30));
const href = (path: string) => path as never;
const addDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * day).toISOString().slice(0, 10);

/** Clicks through to the scenario's state once the screen is up, then marks the page ready. */
async function reach(steps: (() => HTMLElement | null | undefined)[], done: () => void) {
  for (const step of steps) {
    let el: HTMLElement | null | undefined = null;
    for (let tries = 0; tries < 50 && !el; tries++) {
      el = step();
      if (!el) await new Promise((resolve) => window.setTimeout(resolve, 20));
    }
    if (!el) throw new Error("Fixture step not found");
    if (el instanceof HTMLInputElement) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "500");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    } else el.click();
    await new Promise((resolve) => window.setTimeout(resolve, 60));
  }
  done();
}
// The list renders a table and a phone list (one hidden by CSS): use the copy on screen.
const byLabel = (label: string) => () => [...document.querySelectorAll<HTMLElement>(`button[aria-label="${label}"]`)].find((el) => el.offsetParent !== null);
const byText = (text: string, within: ParentNode = document) => () => [...within.querySelectorAll<HTMLElement>("button, [role='tab']")].find((el) => el.textContent?.trim() === text && el.offsetParent !== null);

/** The fixture's "database": actions read the latest rows, as the server would, not a render's snapshot. */
let store = coupons;

function Fixture() {
  const [rows, setStoreRows] = useState<CouponDetail[]>(coupons);
  const setRows = (change: (current: CouponDetail[]) => CouponDetail[]) => {
    store = change(store);
    setStoreRows(store);
  };
  const [links, setLinks] = useState<LinkRow[]>(seedLinks);
  const [filters, setFilters] = useState<CouponFilters>(() => readCouponFilters(params));
  const [ready, setReady] = useState(false);
  const page = ["results", "test", "history", "qr", "qr-draft"].includes(scenario) ? "coupon" : ["duplicate", "switch"].includes(scenario) ? "new" : "list";
  const shown = scenario === "qr-draft" ? "newyear1000" : "songkran15";
  const detail = rows.find((item) => item._id === shown);
  const withLinks = detail ? { ...detail, links: links.filter((item) => item.couponId === detail._id) } : undefined;

  const actions = useMemo(
    () => ({
      saveCoupon: async (args: { couponId?: Id<"coupons">; code: string }) => {
        record("saveCoupon", args);
        await later();
        return { couponId: args.couponId ?? ("copy1" as Id<"coupons">), version: 1 };
      },
      setCouponStatus: async (args: { couponId: Id<"coupons">; status: CouponRow["status"]; expectedStatus?: CouponRow["status"] }) => {
        record("setCouponStatus", args);
        await later();
        setRows((current) => current.map((item) => (item._id === args.couponId ? { ...item, status: args.status } : item)));
        return null;
      },
      changeCouponEnd: async (args: { couponId: Id<"coupons">; change: { kind: "extend"; days: 7 | 30 } | { kind: "end_today" } | { kind: "restore"; bookTo?: string }; expectedVersion?: number }) => {
        record("changeCouponEnd", args);
        await later();
        const current = store.find((item) => item._id === args.couponId)!;
        const previousBookTo = current.rules.bookTo;
        const bookTo =
          args.change.kind === "extend" ? addDays(previousBookTo && previousBookTo > TODAY ? previousBookTo : TODAY, args.change.days) : args.change.kind === "end_today" ? TODAY : args.change.bookTo;
        const version = current.currentVersion + 1;
        setRows((all) => all.map((item) => (item._id === args.couponId ? { ...item, currentVersion: version, rules: { ...item.rules, bookTo, version } } : item)));
        return { version, bookTo, previousBookTo };
      },
      saveLink: async (args: { slug: string; name: string }) => {
        record("saveLink", args);
        await later();
        const id = `link${Date.now()}` as Id<"marketingLinks">;
        setLinks((current) => [...current, { ...args, _id: id, _creationTime: 0, status: "draft", opens: 0, ...audit, campaignName: "", shortUrlPath: `/${args.slug}` } as unknown as LinkRow]);
        return id;
      },
      setLinkStatus: async (args: { linkId: Id<"marketingLinks">; status: LinkRow["status"] }) => {
        record("setLinkStatus", args);
        await later();
        setLinks((current) => current.map((item) => (item._id === args.linkId ? { ...item, status: args.status } : item)));
        return null;
      },
      checkSlug: async ({ slug }: { slug: string }) => ({ ok: true as const, slug }),
      saveCampaign: async (args: unknown) => {
        record("saveCampaign", args);
        return "campaignNew" as Id<"marketingCampaigns">;
      },
      testQuote: async (args: unknown) => {
        record("testQuote", args);
        throw new Error("Pick dates to test a quote in this fixture.");
      },
    }),
    // Made once: the actions read `store`, not a render's rows.
    [],
  );

  useEffect(() => {
    const steps: Record<string, (() => HTMLElement | null | undefined)[]> = {
      menu: [byLabel("More actions for SONGKRAN-15")],
      "stay-ended": [byLabel("More actions for LOYKRATHONG-12")],
      undo: [byLabel("More actions for SONGKRAN-15"), byText("Pause")],
      test: [byText("Test")],
      history: [byText("History")],
      switch: [() => document.querySelector<HTMLInputElement>('input[id$="-value"]')],
      qr: [byText("QR card")],
      "qr-draft": [byText("QR card")],
    };
    // Once: the scenario's clicks run against the first render.
    void reach(steps[scenario] ?? [], () => setReady(true));
  }, []);

  return (
    <main className="min-h-dvh bg-background text-foreground" data-fixture-ready={ready ? "" : undefined} data-scenario={scenario}>
      <h1 className="sr-only">Marketing coupons</h1>
      {page === "list" ? (
        <CouponsView
          coupons={rows}
          links={links}
          campaigns={campaigns}
          properties={properties}
          today={TODAY}
          origin="https://book.auraliscove.co"
          brand="Auralis Cove"
          couponHref={(id) => href(`/admin/marketing/coupons/${id}`)}
          newCouponHref={href("/admin/marketing/coupons/new")}
          duplicateHref={(id) => href(`/admin/marketing/coupons/new?from=${id}`)}
          filters={filters}
          onFiltersChange={(next) => {
            setFilters(next);
            document.body.dataset.url = `?${writeCouponFilters(next).toString()}`;
          }}
          net={net}
          actions={actions}
        />
      ) : (
        <CouponEditor
          detail={page === "coupon" ? withLinks : undefined}
          isNew={page === "new"}
          fromCouponId={scenario === "duplicate" ? "songkran15" : undefined}
          coupons={rows}
          campaigns={campaigns}
          properties={properties}
          serviceCatalog={{ choices: [] }}
          today={TODAY}
          listHref={href("/admin/marketing/coupons")}
          origin="https://book.auraliscove.co"
          brand="Auralis Cove"
          actions={actions}
          onCreated={() => undefined}
          refusals={() => <CouponRefusalsCard summary={refusals} days={30} />}
          duplicateHref={(id) => href(`/admin/marketing/coupons/new?from=${id}`)}
          linkHref={(path) => href(`/admin/marketing/links?q=${encodeURIComponent(path)}`)}
        />
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <ConfirmProvider>
    <UnsavedChangesBlocker />
    <Fixture />
  </ConfirmProvider>,
);
