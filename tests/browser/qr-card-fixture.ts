import { QR_CARD_FORMATS, buildQrCard, qrCardSvg, type QrCardContent, type QrCardFormat } from "@/components/admin/marketing/qr-card";
import "@/app.css";

/*
 * The QR offer card in every format, as the QR card dialog previews it (qrCardSvg with its default
 * fonts), for three kinds of terms. Each card is an <svg data-format data-terms> in #root;
 * body[data-fixture-ready] is set once fonts have loaded.
 *   prose       terms typed as sentences, with no " · " to break at (they once ran into the short link)
 *   long        prose too long for two lines: the second ends in "…"
 *   generated   the generated terms, parts joined by " · "
 */
const TERMS = {
  prose: "15% off villas and spa for stays 10–20 April 2027. Minimum 2 nights. One code per booking.",
  long: "15% off villas and spa for stays 10–20 April 2027. Minimum 2 nights. One code per booking. Not valid with other offers, group bookings or the Songkran gala dinner. Subject to availability on the day of arrival.",
  generated: "Book by 9 Apr 2027 · Stay 10–20 Apr 2027 · Min 2 nights · Max saving ฿5,000 · One code per booking",
} as const;

const content = (terms: string): QrCardContent => ({
  url: "https://auraliscove.co/songkran15",
  displayUrl: "auraliscove.co/songkran15",
  brand: "Auralis Cove",
  place: "Book direct on our website",
  eyebrow: "Direct booking offer",
  head: "Save 15%",
  sub: "on villas and spa",
  code: "SONGKRAN15",
  terms,
  expiry: "Book by 9 Apr 2027",
});

const root = document.getElementById("root")!;
for (const [kind, terms] of Object.entries(TERMS))
  for (const format of Object.keys(QR_CARD_FORMATS) as QrCardFormat[]) {
    // Parsed as SVG, never set as HTML; qrCardSvg escapes every text node.
    const svg = new DOMParser().parseFromString(qrCardSvg(buildQrCard(content(terms), format)), "image/svg+xml").documentElement;
    svg.setAttribute("data-format", format);
    svg.setAttribute("data-terms", kind);
    svg.setAttribute("style", "display:block;width:540px");
    root.append(document.importNode(svg, true));
  }
void document.fonts.ready.then(() => document.body.setAttribute("data-fixture-ready", ""));
