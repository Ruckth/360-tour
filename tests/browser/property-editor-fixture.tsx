import type { Doc, Id } from "convex/_generated/dataModel";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { AdminRail, AdminTabBar } from "@/components/admin/AdminNav";
import { AdminPropertyEditor } from "@/components/admin/AdminPropertyEditor";
import { AdminSidebar } from "@/components/admin/AdminSidebar";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import type { StaffAccessView } from "@/components/admin/admin-access";
import type { AdminPropertyTab } from "@/components/admin/admin-routes";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { notifyFixtureStore, registerFixtureFunctions } from "./convex-mock";
import { layoutMode } from "./layout/fixture-mode";
import { LONG } from "./layout/long-data";
import en from "../../messages/en.json";
import commerceEn from "../../messages/commerce/en.json";
import "@/app.css";

/*
 * Properties › one villa's editor in the admin shell. Writes go nowhere.
 * Query parameters:
 *   tab=details|tourScenes|pricing   the open section (details by default)
 *   status=active|draft              the villa's status (active by default)
 *   theme=dark                       dark app theme
 * With ?layout the villa and its first 360 room have long names.
 * With ?typing saves are stored, the villa has text to add to and one 360 arrow, and a
 * `fixture-colleague` event (detail: villa fields, or `{ arrows }`) is a colleague's save.
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const tab = (params.get("tab") ?? "details") as AdminPropertyTab;
const status = params.get("status") === "draft" ? "draft" : "active";
const propertyId = "fxproperty000001" as Id<"properties">;
const panorama = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="4" height="2"%3E%3Crect width="4" height="2" fill="teal"/%3E%3C/svg%3E';

let property: Doc<"properties"> = {
  _id: propertyId, _creationTime: 0, slug: "pool-villa", name: layoutMode ? LONG.property : "Tideglass Pool Residence",
  tagline: "Private pool above the bay", description: "", pricePerNight: 850000, currency: "THB", maxGuests: 4, bedrooms: 2,
  bathrooms: 2, area: 120, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 1500, status,
};
const room = (n: number, slug: string, name: string): Doc<"tourScenes"> => ({
  _id: `fxroom00000${n}` as Id<"tourScenes">, _creationTime: 0, propertyId, slug, name, imagePath: panorama, hotspots: [],
});
let rooms = [room(1, "living-deck", layoutMode ? LONG.title : "Living deck"), room(2, "pool", "Pool")];

if (params.has("doors")) {
  // Six rooms: doors both ways, one way, past a neighbour, and one room only the tour's list leads to.
  const names = ["Living deck", "Pool", "Master bedroom with sea view", "Bathroom", "Second bedroom", "Roof terrace"];
  const doors = [[1, 2], [0], [3, 0], [], [3], []];
  rooms = names.map((name, n) => ({
    ...room(n + 1, `room-${n}`, name),
    hotspots: [...doors[n], ...(n === 2 ? [4] : [])].map((to, i) => ({ id: `a${n}${i}`, label: names[to], targetRoomSlug: `room-${to}`, position: [0, 0, -10] })),
  }));
}

const access: StaffAccessView = {
  email: "narin@auraliscove.co", role: "owner", pendingInvitation: null, companyScope: true, branches: [], marketingInvitation: null, marketingRole: null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: {
    // manageTeam off: the arrival-questions editor (its own fixtures) stays out of the Details tab.
    checkout: true, approve: true, operations: true, manageTeam: false, settings: true,
    bookings: true, services: true, customers: true, orders: true, chats: true, properties: true, roster: true, reports: true, marketing: true,
  },
};

/** What a stored save does to what every screen reads. */
function store(patch: Partial<Doc<"properties">>) {
  property = { ...property, ...patch, revision: (property.revision ?? 0) + 1 };
}
if (params.has("typing")) {
  property = { ...property, tagline: "Private pool above the bay", description: "Above the bay.", amenities: ["WiFi"], translations: [{ locale: "th", tagline: "สระส่วนตัว", description: "วิวอ่าว", amenities: ["WiFi"] }] };
  rooms = [{ ...rooms[0], hotspots: [{ id: "a1", label: "Pool", targetRoomSlug: "pool", position: [0, 0, -10] }] }, rooms[1]];
  window.addEventListener("fixture-colleague", ((event: CustomEvent<Partial<Doc<"properties">> & { arrows?: Doc<"tourScenes">["hotspots"] }>) => {
    const { arrows, ...patch } = event.detail;
    if (arrows) rooms = [{ ...rooms[0], hotspots: arrows }, rooms[1]];
    store(patch);
    notifyFixtureStore();
  }) as EventListener);
  registerFixtureFunctions({
    mutations: {
      "catalog/properties:update": (args) => {
        const sent = args as Partial<Doc<"properties">> & { propertyId: string; expectedRevision: number };
        const patch = Object.fromEntries(Object.entries(sent).filter(([key]) => key !== "propertyId" && key !== "expectedRevision")) as Partial<Doc<"properties">>;
        store({ ...patch, rangedPrice: patch.rangedPrice ?? undefined });
      },
      "catalog/adminProperties:setTranslation": (args) => {
        const { locale, tagline, description, amenities } = args as { locale: string; tagline: string; description: string; amenities: string[] };
        store({ translations: [{ locale, tagline: tagline.trim(), description: description.trim(), amenities }] });
      },
      "catalog/adminProperties:setHotspots": (args) => {
        const { hotspots } = args as { hotspots: Doc<"tourScenes">["hotspots"] };
        rooms = [{ ...rooms[0], hotspots }, rooms[1]];
      },
    },
  });
}

registerFixtureFunctions({
  queries: {
    "catalog/adminProperties:get": () => ({ r2Uploads: false, property, rooms, slugLocked: true, deleteBlocker: null }),
    "catalog/properties:listOtaRates": () => [],
  },
});

createRoot(document.getElementById("root")!).render(
  <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={{ ...en, ...commerceEn }}>
    <StaffAccessProvider access={access}>
      <ConfirmProvider>
        <SidebarProvider className="min-h-dvh bg-background text-foreground" data-fixture-ready="">
          <AdminSidebar userEmail={access.email ?? undefined} />
          <AdminRail />
          <SidebarInset className="min-h-0 min-w-0">
            <header className="flex min-h-16 items-center border-b border-border px-4"><h1 className="font-serif text-2xl font-semibold">Villas</h1></header>
            <div className="flex-1"><AdminPropertyEditor propertyId={propertyId} tab={tab} /></div>
            <AdminTabBar />
          </SidebarInset>
        </SidebarProvider>
      </ConfirmProvider>
    </StaffAccessProvider>
  </IntlProvider>,
);
