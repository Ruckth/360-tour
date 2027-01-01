import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { COMMERCE_LIMITS } from "convex/shared/commerce/caps";
import type { PackageContent } from "convex/shared/commerce/pricing";
import { isVoucherAmount, isVoucherDays, PACKAGE_SALE } from "convex/shared/commerce/vouchers";
import { parseMoneyInput } from "@/lib/money-input";

export type PackageList = FunctionReturnType<typeof api.commerce.packages.packages>;
export type PackageRow = PackageList["packages"][number];
export type Services = FunctionReturnType<typeof api.commerce.packages.packageServices>;
type SaveArgs = FunctionArgs<typeof api.commerce.packages.savePackage>;
type Content = SaveArgs["contents"][number];

/** One part as it is typed. `worth`: what one is worth alone, asked only where a price is a range. `alone`: what one product costs. `gone`: what can't be booked or sold any more. */
export type PartDraft = { key: string } & (
  | { kind: "session"; units: string; serviceIds: Id<"services">[]; durationMins: number[]; gone: { serviceId: Id<"services">; name: string }[]; worth: string }
  | { kind: "product"; units: string; label: string; product: { variantId: Id<"productVariants"> } | { productId: Id<"products"> } | null; ranged: boolean; gone: boolean; worth: string; alone: number | null }
  | { kind: "voucher"; amount: string }
);

const worthText = (value: number | null) => (value === null ? "" : String(value / 100));

/** A saved package's parts, ready to change. */
export const partDrafts = ({ parts, alone }: Pick<PackageRow, "parts" | "alone">): PartDraft[] => parts.map((part, index): PartDraft => {
  const key = part.contentKey;
  if (part.kind === "voucher") return { key, kind: "voucher", amount: String(part.faceValue / 100) };
  const units = String(part.units), worth = worthText(part.referenceUnitPrice);
  if (part.kind === "session") return { key, kind: "session", units, serviceIds: part.serviceIds, durationMins: part.durationMins ?? [], gone: part.serviceIds.flatMap((serviceId, index) => part.gone.includes(serviceId) ? [{ serviceId, name: part.services[index] }] : []), worth };
  return { key, kind: "product", units, label: part.label, product: part.kind === "product" ? { variantId: part.variantId } : { productId: part.productId }, ranged: worth !== "", gone: part.gone, worth, alone: alone?.[index] ?? null };
});

/** The lengths the chosen services come in, shortest first. */
export const lengthsOf = (services: Services, chosen: readonly Id<"services">[]) =>
  [...new Set(services.filter((service) => chosen.includes(service.serviceId)).flatMap((service) => service.options.map((option) => option.durationMin)))].sort((a, b) => a - b);

/** Whether one session has no fixed price of its own, so the owner says what it is worth. */
export function needsWorth(part: PartDraft, services: Services) {
  if (part.kind === "product") return part.ranged;
  return part.kind === "session" && services.some((service) => part.serviceIds.includes(service.serviceId) &&
    service.options.some((option) => option.price === null && part.durationMins.includes(option.durationMin)));
}

function content(part: PartDraft, services: Services): Content | null {
  if (part.kind === "voucher") {
    const faceValue = parseMoneyInput(part.amount) || 0;
    return isVoucherAmount(faceValue) ? { kind: "voucher", faceValue } : null;
  }
  const units = Number(part.units), most = part.kind === "session" ? PACKAGE_SALE.maxUnits : COMMERCE_LIMITS.productQuantity;
  if (!Number.isSafeInteger(units) || units < 1 || units > most) return null;
  const worth = needsWorth(part, services) || part.worth ? parseMoneyInput(part.worth) || 0 : null;
  if (worth === 0) return null;
  const own = worth === null ? {} : { referenceUnitPrice: worth };
  if (part.kind === "session") {
    return part.serviceIds.length && part.durationMins.length ? { kind: "session", units, serviceIds: part.serviceIds, durationMins: part.durationMins, ...own } : null;
  }
  if (!part.product) return null;
  return "variantId" in part.product ? { kind: "product", units, variantId: part.product.variantId, ...own } : { kind: "chooseProduct", units, productId: part.product.productId, ...own };
}

/** A package as it is saved, off sale: always possible, whatever became of what is inside. */
export const offSaleInput = (item: PackageRow): Omit<SaveArgs, "packageId" | "expectedRevision"> => ({
  name: item.name, price: item.price, days: item.days, allowTransfer: item.allowTransfer, onSale: false,
  contents: item.parts.map((part): Content => {
    if (part.kind === "voucher") return { kind: "voucher", faceValue: part.faceValue };
    const { units } = part, own = part.referenceUnitPrice === null ? {} : { referenceUnitPrice: part.referenceUnitPrice };
    if (part.kind === "session") return { kind: "session", units, serviceIds: part.serviceIds, durationMins: part.durationMins ?? [], ...own };
    return part.kind === "product" ? { kind: "product", units, variantId: part.variantId, ...own } : { kind: "chooseProduct", units, productId: part.productId, ...own };
  }),
});

type PackageDraft = { name: string; price: string; days: string; allowTransfer: boolean; onSale: boolean; parts: PartDraft[] };

/** The typed package as the server takes it, or null while something is missing or out of range. The server checks it all again. */
export function packageInput({ name, price, days, allowTransfer, onSale, parts }: PackageDraft, services: Services): Omit<SaveArgs, "packageId" | "expectedRevision"> | null {
  const satang = parseMoneyInput(price) || 0;
  const contents = parts.map((part) => content(part, services));
  if (!name.trim() || satang < 100 || satang % 100 || !isVoucherDays(Number(days)) || !contents.length || contents.includes(null)) return null;
  return { name: name.trim(), price: satang, days: Number(days), allowTransfer, onSale, contents: contents as Content[] };
}

/** What one session costs alone: the first chosen service that has the length, at that length. The server's own rule (commerce/private/packageContents sessionPrice). */
function sessionAlone(serviceIds: readonly Id<"services">[], durationMins: readonly number[], services: Services) {
  for (const id of serviceIds) {
    const service = services.find((row) => row.serviceId === id), covered = service?.options.filter((option) => durationMins.includes(option.durationMin)) ?? [];
    if (service && covered.length) return (covered.find((option) => option.durationMin === service.durationMin) ?? covered[0]).price;
  }
  return null;
}

/** The typed parts with what each costs alone, to show how the price is shared; null while one of them is missing something. */
export function valuedParts(parts: readonly PartDraft[], services: Services): PackageContent[] | null {
  const valued = parts.map((part): PackageContent | null => {
    const typed = content(part, services), contentKey = part.key;
    if (!typed) return null;
    if (typed.kind === "voucher") return { contentKey, kind: "voucher", face: typed.faceValue };
    const alone = typed.referenceUnitPrice ?? (typed.kind === "session" ? sessionAlone(typed.serviceIds, typed.durationMins, services) : part.kind === "product" ? part.alone : null);
    if (!alone) return null;
    return typed.kind === "session" ? { contentKey, kind: "sessions", units: typed.units, serviceUnitPrices: [alone] } : { contentKey, kind: "product", quantity: typed.units, variantUnitPrice: alone };
  });
  return valued.every((part) => part !== null) ? valued : null;
}
