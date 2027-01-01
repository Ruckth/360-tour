import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { BASIS_POINTS } from "convex/shared/money";
import { lineNet, lineStaffDiscount } from "convex/shared/orderMath";
import { amountFor, appointmentTarget, lineTarget } from "convex/shared/staffPay/commission";
import type { Group, PayProgramme, Rate, SaleType } from "convex/shared/staffPay/programme";
import { resolveRate } from "convex/shared/staffPay/rates";

/*
 * What a group's rates earn on one real treatment and one real package, worked out by the functions that write the
 * commission lines (tests/unit/staff-pay-rate-examples.test.ts compares them with paid ones). Money is integer satang.
 */

const whole = (rate: Rate, { base, qty, originalBase }: { base: number; qty: number; originalBase: number }) =>
  amountFor(rate, base, qty, BASIS_POINTS, originalBase);

/** One treatment on a bill: its price, what comes off it, what counts and what that earns. */
export function treatmentEarns({ price, discountBps, rate }: { price: number; discountBps: number; rate: Rate }) {
  const line = { kind: "service" as const, unitPrice: price, qty: 1, discount: { type: "percent" as const, value: discountBps } };
  const target = lineTarget(line, 0);
  return { price, discount: lineStaffDiscount(line), vat: lineNet(line) - target.base, counted: target.base, earned: whole(rate, target) };
}

/** A package when it is sold. */
export const packageEarns = (price: number, rate: Rate) => whole(rate, lineTarget({ kind: "package", unitPrice: price, qty: 1 }, 0));

/** One visit paid with a prepaid session: it counts as the treatment's own price, not as a part of the package's. */
export function sessionEarns(treatmentPrice: number, rate: Rate) {
  const visit = { status: "completed", paymentStatus: "paid", staffId: "therapist" as Id<"staff">, price: treatmentPrice, amountPaid: 0, amountRefunded: 0,
    coverage: { grantId: "grant" as Id<"sessionGrants">, useId: "use" as Id<"sessionUses">, priceBefore: treatmentPrice } } as const;
  return whole(rate, appointmentTarget(visit, { kind: "use", createdAt: 0 })!);
}

type Service = Pick<FunctionReturnType<typeof api.services.admin.listServices>[number], "_id" | "name" | "category" | "currency" | "options">;
type Package = Pick<FunctionReturnType<typeof api.commerce.packages.packages>["packages"][number], "packageId" | "name" | "price" | "onSale" | "parts">;
/** The group as it is being edited: its own rates and overrides. */
type Draft = { programme: PayProgramme; group: Group };

/** The rate the draft pays this item at, and whether the group's own rate decides it. */
function rateIn({ programme, group }: Draft, saleType: SaleType, item: { itemId: string; categoryId?: string }) {
  const { rate, scope } = resolveRate({ ...programme, groups: [group] }, group.id, saleType, item);
  return { rate, own: scope === "group" };
}
const fixedPrice = (service: Service, lengths: readonly number[] | null = null) => service.currency === "THB"
  ? service.options.find((option) => !option.rangedPrice && option.price > 0 && (!lengths || lengths.includes(option.durationMin))) : undefined;
/** One the group's own rate decides, so the example moves with it; else the first, at the rate that wins for it. */
const pick = <T extends { own: boolean }>(rows: T[]) => rows.find((row) => row.own) ?? rows[0] ?? null;

export function exampleTreatment(services: readonly Service[], draft: Draft) {
  return pick(services.flatMap((service) => {
    const option = fixedPrice(service);
    return option ? [{ name: `${service.name} · ${option.durationMin} min`, price: option.price, ...rateIn(draft, "service", { itemId: service._id, categoryId: service.category }) }] : [];
  }));
}

/** A package on sale that is nothing but sessions of one kind, with the price of the first treatment they can be used for. */
export function examplePackage(packages: readonly Package[], services: readonly Service[], draft: Draft) {
  return pick(packages.flatMap(({ packageId, name, price, onSale, parts }) => {
    const [part, ...more] = parts;
    if (!onSale || more.length || part?.kind !== "session") return [];
    for (const id of part.serviceIds) {
      const service = services.find((row) => row._id === id);
      const option = service && fixedPrice(service, part.durationMins);
      if (!option) continue;
      const sold = rateIn(draft, "package", { itemId: packageId }), used = rateIn(draft, "session", { itemId: service._id, categoryId: service.category });
      return [{ name, price, sessions: part.units, treatmentPrice: option.price, soldRate: sold.rate, usedRate: used.rate, own: sold.own && used.own }];
    }
    return [];
  }));
}
