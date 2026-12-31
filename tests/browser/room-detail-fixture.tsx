import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { RoomDetailClient } from "@/components/rooms/RoomDetailClient";
import { resort } from "@/lib/data/resort-config";
import type { PublicVilla } from "@/lib/villas";
import { guestPolicyFrom } from "convex/shared/guestPolicy";
import { mergeSiteSettings } from "convex/shared/siteSettings";
import { registerFixtureFunctions } from "./convex-mock";
import { enableLiveNavigation } from "./navigation-mock";
import { layoutMode } from "./layout/fixture-mode";
import { LONG } from "./layout/long-data";
import en from "../../messages/en.json";
import "@/app.css";

/*
 * The guest room page for one villa, without its site header (L5 owns that) or a tour.
 * Query parameters: theme=dark for the dark theme. With ?layout the resort and the villa have
 * long names. With path=/rooms/… the page follows its own address, and Back and Forward work.
 */
const params = new URLSearchParams(location.search);
if (params.has("path")) enableLiveNavigation({ paths: true });
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
if (layoutMode) resort.name = LONG.brand;

const photo = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="4" height="3"%3E%3Crect width="4" height="3" fill="teal"/%3E%3C/svg%3E';
const villa: PublicVilla = {
  id: "fixture-villa", _id: "fixture-villa-id" as PublicVilla["_id"], slug: "fixture-villa", name: layoutMode ? LONG.property : "Tideglass Pool Residence",
  tagline: "Private pool above the bay", description: "Two bedrooms around a private pool.", pricePerNight: 850000,
  currency: "THB", maxGuests: 4, bedrooms: 2, bathrooms: 2, area: 120, images: [photo], amenities: [], tourRoomIds: [],
  directDiscountPercent: 1500,
  // `?ranged`: a price range, so staff set the final price after the deposit.
  ...(params.has("ranged") ? { rangedPrice: { minimum: 450000, maximum: 600000, deposit: 100000, conditions: "Pool access changes the nightly rate." } } : {}),
};

// The default settings, as settings.publicProfile serves them with no saved row.
const settings = mergeSiteSettings(null);
registerFixtureFunctions({
  queries: {
    // `?minNights=3`: the resort's shortest stay.
    "settings/settings:publicProfile": () => ({ ...settings, bookingRules: { ...settings.bookingRules, minNights: Number(params.get("minNights") ?? settings.bookingRules.minNights) }, guestPolicy: guestPolicyFrom(settings) }),
    "catalog/properties:getOtaComparison": () => null,
    // The tour opens and stays on its loading screen: what is inside it is not this page's to show.
    "catalog/properties:getTourRooms": () => new Promise(() => {}),
  },
});

createRoot(document.getElementById("root")!).render(
  <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={en}>
    <div data-fixture-ready="">
      <RoomDetailClient property={villa} />
    </div>
  </IntlProvider>,
);
