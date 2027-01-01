import { describe, expect, it } from "vitest";
import { resortContactFrom } from "@/lib/contact/resort-contact";
import { resort } from "@/lib/data/resort-config";

const filled = {
  contactEmail: "stay@example.com", contactPhone: "+66 00 000 1111", whatsapp: "+66000001111",
  lineId: "@sample", lineUrl: "https://line.me/R/ti/p/@sample", address: "1 Sample Road, Sample Bay",
};
const blank = { contactEmail: "", contactPhone: " ", whatsapp: "", lineId: "", lineUrl: "", address: "" };

describe("guest contact details", () => {
  it("takes what Settings holds", () => {
    expect(resortContactFrom(filled)).toEqual({
      email: "stay@example.com", phone: "+66 00 000 1111", whatsapp: "+66000001111",
      lineId: "@sample", lineUrl: "https://line.me/R/ti/p/@sample",
      lineQrImage: "https://qr-official.line.me/gs/M_sample_BW.png?oat_content=qr",
      address: "1 Sample Road, Sample Bay", mapsUrl: "",
    });
    expect(resortContactFrom({ ...filled, mapsUrl: " https://maps.app.goo.gl/AbC123 " }).mapsUrl).toBe("https://maps.app.goo.gl/AbC123");
  });

  it("shows today's value from the code for a field that is empty, and before Settings answered", () => {
    const today = {
      email: resort.contactEmail, phone: resort.contactPhone, whatsapp: resort.whatsapp,
      lineId: resort.lineId, lineUrl: resort.lineUrl, lineQrImage: resort.lineQrImage, address: resort.address,
      // No map link ships in the code: there is none until staff save one.
      mapsUrl: "",
    };
    expect(resortContactFrom(blank)).toEqual(today);
    expect(resortContactFrom(undefined)).toEqual(today);
  });

  it("never pairs a new LINE link with the old account's QR code", () => {
    const linkOnly = resortContactFrom({ ...blank, lineUrl: "https://lin.ee/abc123" });
    expect(linkOnly).toMatchObject({ lineId: "", lineUrl: "https://lin.ee/abc123", lineQrImage: undefined });
    const idOnly = resortContactFrom({ ...blank, lineId: "@other" });
    expect(idOnly).toMatchObject({ lineUrl: "https://line.me/R/ti/p/%40other", lineQrImage: "https://qr-official.line.me/gs/M_other_BW.png?oat_content=qr" });
  });
});
