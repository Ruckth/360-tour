import { buildLineHref } from "@/lib/contact-links";
import { resort } from "@/lib/data/resort-config";

/** The contact details as Settings holds them (`settings.publicProfile`). */
export type ContactSettings = {
  contactEmail: string;
  contactPhone: string;
  whatsapp: string;
  lineId: string;
  lineUrl: string;
  address: string;
  /** The place on Google Maps; empty until staff add it. */
  mapsUrl?: string;
};

/** How a guest reaches the resort. */
export type ResortContact = {
  email: string;
  phone: string;
  whatsapp: string;
  lineId: string;
  lineUrl: string;
  lineQrImage: string | undefined;
  address: string;
  /** Empty when Settings holds none: then there is no map to link to. */
  mapsUrl: string;
};

/** LINE's QR code for an official account id ("@name"); none for any other kind of id. */
const lineQr = (lineId: string) =>
  lineId.startsWith("@") ? `https://qr-official.line.me/gs/M_${lineId.slice(1)}_BW.png?oat_content=qr` : undefined;

/** Settings win; a field that is empty there (or not read yet) shows today's value from the code. */
export function resortContactFrom(settings: ContactSettings | null | undefined): ResortContact {
  const own = (value: string | undefined) => value?.trim() || undefined;
  // The LINE id, link and QR code name one account: take all three from the same place.
  const ownLine = own(settings?.lineId) || own(settings?.lineUrl);
  const lineId = ownLine ? own(settings?.lineId) ?? "" : resort.lineId;
  return {
    email: own(settings?.contactEmail) ?? resort.contactEmail,
    phone: own(settings?.contactPhone) ?? resort.contactPhone,
    whatsapp: own(settings?.whatsapp) ?? resort.whatsapp,
    lineId,
    lineUrl: ownLine ? own(settings?.lineUrl) ?? buildLineHref({ lineId }) : resort.lineUrl,
    lineQrImage: lineQr(lineId),
    address: own(settings?.address) ?? resort.address,
    mapsUrl: own(settings?.mapsUrl) ?? "",
  };
}
