/** The stay in the booking page's address: villa, dates and party only, never anything about the guest. */
export type LinkedStay = { unit: string; checkIn: string; checkOut: string; adults?: number; children?: number };

const STAY_KEYS = ["unit", "property", "checkin", "checkout", "nights", "guests", "adults", "children"];

/** `search` with the stay replaced; whatever else the guest came with (a link's source) stays. */
export function staySearch({ unit, checkIn, checkOut, adults, children }: LinkedStay, search = "") {
  const params = new URLSearchParams(search);
  STAY_KEYS.forEach((key) => params.delete(key));
  params.set("unit", unit);
  if (checkIn) params.set("checkin", checkIn);
  if (checkOut) params.set("checkout", checkOut);
  if (adults !== undefined) params.set("adults", String(adults));
  if (children) params.set("children", String(children));
  return params.toString();
}
