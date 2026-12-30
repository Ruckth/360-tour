import { describe, expect, it } from "vitest";
import { validateSettingsInput } from "convex/shared/siteSettings";

const error = (mapsUrl: string) => validateSettingsInput({ business: { mapsUrl } }).errors.mapsUrl;

describe("the Google Maps link in Settings", () => {
  it.each([
    "", "https://maps.app.goo.gl/AbC123", "https://goo.gl/maps/AbC123",
    "https://www.google.com/maps/place/Sample+Resort/@9.5,100.0,17z", "https://google.co.th/maps/place/Sample",
    "https://maps.google.com/?cid=12345678901", "https://www.google.com/maps?q=9.5,100.0",
  ])("takes %s", (value) => expect(error(value)).toBeUndefined());

  it.each([
    "88/8 Moo 3, Bophut", "http://maps.app.goo.gl/AbC123", "https://example.com/maps/place/x", "https://evilgoogle.com/maps/place/x",
    "https://www.google.com/", "https://www.google.com/search?q=resort", "https://maps.app.goo.gl/",
    // A search lists every hotel near the words: the link this field replaces.
    "https://www.google.com/maps/search/?api=1&query=88%2F8%20Moo%203", "https://www.google.com/maps/search/hotels",
  ])("refuses %s", (value) => expect(error(value)).toMatch(/Google Maps/));
});
