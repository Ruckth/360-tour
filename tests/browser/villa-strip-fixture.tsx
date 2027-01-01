import { useState } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { VillaStrip, type StripVilla } from "@/components/rooms/VillaStrip";
import de from "../../messages/de.json";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import "@/app.css";

/*
 * The villas side by side, as the home page shows them and, with ?pick, as the booking page does.
 * ?n=1..6: how many. ?nights=2: the whole stay's price too. ?taken: the second is taken. ?lang=de|th.
 * The second villa has no photo and no size, the third a name on one line and no beds: what is missing leaves a gap.
 */
const params = new URLSearchParams(location.search);
const lang = (params.get("lang") ?? "en") as "en" | "de" | "th";
const count = Number(params.get("n") ?? 3);
const photo = (sky: string, sea: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12" fill="${sky}"/><rect y="7" width="12" height="5" fill="${sea}"/></svg>`)}`;
const base = { currency: "THB", directDiscountPercent: 1500 };
const all: (StripVilla & { key: string })[] = [
  { ...base, key: "a", name: "Tideglass Pool Residence", images: [photo("#8fb7c9", "#2f7f86")], maxGuests: 4, bedrooms: 2, area: 145, amenities: ["WiFi", "Private Pool"], pricePerNight: 850_000 },
  { ...base, key: "b", name: "Mossbell Garden Suite by the Lower Terrace", images: [], maxGuests: 2, bedrooms: 1, amenities: ["WiFi"], pricePerNight: 450_000 },
  { ...base, key: "c", name: "Loft", images: [photo("#c9b79a", "#8a6f4d")], maxGuests: 6, area: 200, pricePerNight: 1_200_000 },
  { ...base, key: "d", name: "Heron House", images: [photo("#b9c9a4", "#5d7b4f")], maxGuests: 8, bedrooms: 4, area: 260, amenities: ["Pool table", "Whirlpool"], pricePerNight: 2_150_000, directDiscountPercent: 0 },
  { ...base, key: "e", name: "Shell Cabin", images: [photo("#e3cfc0", "#b98468")], maxGuests: 2, bedrooms: 1, area: 48, pricePerNight: 300_000, rangedPrice: { minimum: 300_000, maximum: 420_000, deposit: 100_000, conditions: "Season." } },
  { ...base, key: "f", name: "Palm Row", images: [photo("#a9c4d8", "#46708f")], maxGuests: 3, bedrooms: 1, area: 70, pricePerNight: 520_000 },
];

function Strip() {
  const [selected, setSelected] = useState("a");
  const pick = params.has("pick");
  return (
    <VillaStrip
      villas={all.slice(0, count)}
      nights={Number(params.get("nights") ?? 0)}
      label="Villas"
      {...(pick ? { selected, onSelect: (villa) => setSelected(villa.key) } : { href: (villa) => `/rooms/${villa.key}` })}
      taken={(villa) => params.has("taken") && villa.key === "b"}
      takenLabel="Taken"
    />
  );
}

createRoot(document.getElementById("root")!).render(
  <IntlProvider locale={lang} timeZone="Asia/Bangkok" messages={{ en, de, th }[lang]}>
    <div className={params.has("pick") ? "mx-auto max-w-2xl px-8 py-6" : "mx-auto max-w-7xl px-5 py-6"} data-fixture-ready=""><Strip /></div>
  </IntlProvider>,
);
