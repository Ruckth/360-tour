import { satangToBaht } from "convex/shared/money";
import { basisPointsToPercent } from "convex/shared/money";
import { percentMeansBaht } from "convex/shared/couponDiscount";
import { parseMoneyInput } from "@/lib/money-input";
import { normalizeCouponCode } from "convex/shared/offers";
import { COUPON_ITEM_KINDS, type CouponItemKind } from "convex/shared/guestCouponScope";
import type { Id } from "convex/_generated/dataModel";
import { formatMoney } from "@/shared/format";
import { parseDiscount } from "@/components/checkout/discount-input";
import type { CouponDetail, CouponScope, CouponVersion, SaveCouponArgs } from "./types";

// The coupon builder's form state, its validation, and how it maps to saveCoupon.

export type CouponForm = {
  code: string;
  /** "" = no campaign. */
  campaignId: string;
  kind: "percent" | "fixed";
  value: string;
  maxSaving: string;
  scope: CouponScope;
  /** What a Spa or Both coupon covers besides stays. Services alone saves a legacy version. */
  items: CouponItemKind[];
  allVillas: boolean;
  villas: string[];
  /** Spa-only coupons can be limited to branches. */
  allBranches: boolean;
  branches: string[];
  bookFrom: string;
  bookTo: string;
  stayFrom: string;
  stayTo: string;
  minNights: string;
  minSubtotal: string;
  usageLimit: string;
  budget: string;
  terms: string;
};

type CouponRules = Omit<SaveCouponArgs, "couponId" | "code" | "campaignId">;

/** 1500 → "1,500", undefined → "": a stored whole number as form text. */
export const wholeText = (value?: number) => (value === undefined ? "" : value.toLocaleString("en-US"));

/**
 * The coupon's one discount field, read like checkout's (checkout/discount-input.ts): a trailing "%"
 * is a percent ("20%"), anything else baht ("500", "฿500", "1,500").
 */
export function discountFieldText(form: Pick<CouponForm, "kind" | "value">): string {
  if (!form.value) return "";
  return form.kind === "percent" ? `${form.value}%` : form.value;
}

/** What typing `text` in the discount field stores: the kind and the number's text, checked later by couponFormErrors. */
export function discountFromText(text: string, current: CouponForm["kind"]): Pick<CouponForm, "kind" | "value"> {
  const trimmed = text.trim();
  if (!trimmed) return { kind: current, value: "" };
  // Parsed by checkout's rules; the price cap doesn't apply to a coupon, so the line is unbounded.
  const parsed = parseDiscount(trimmed, UNBOUNDED_LINE);
  if (parsed?.ok) {
    const { type, value } = parsed.discount;
    const human = type === "percent" ? basisPointsToPercent(value) : satangToBaht(value);
    return type === "percent" ? { kind: "percent", value: String(human) } : { kind: "fixed", value: Number.isInteger(human) ? wholeText(human) : String(human) };
  }
  // Not a discount yet ("abc", "150%"): kept as typed, so couponFormErrors can say what's wrong.
  const percent = /^(.*?)\s*%$/.exec(trimmed);
  return percent ? { kind: "percent", value: percent[1].trim() } : { kind: "fixed", value: trimmed.replace(/^฿\s*/, "") };
}
const UNBOUNDED_LINE = { unitPrice: 1_000_000_000, qty: 1 };

/**
 * What typing in the discount field stores. With % selected a bare number is a percent ("20" → 20%),
 * except a whole number over 100: nobody means 500%, so it is baht and the unit switches to ฿
 * (`switched`). A typed "%" or "฿" always wins, so "150%" still says it can't be over 100.
 */
export function discountFromTyping(text: string, current: CouponForm["kind"]): Pick<CouponForm, "kind" | "value"> & { switched: boolean } {
  const trimmed = text.trim();
  if (current !== "percent" || !trimmed || /[%฿]/.test(trimmed)) return { ...discountFromText(text, current), switched: false };
  const whole = parseWhole(trimmed);
  if (whole !== undefined && percentMeansBaht(whole)) return { ...discountFromText(trimmed, "fixed"), switched: true };
  return { ...discountFromText(`${trimmed}%`, current), switched: false };
}

/** One-tap amounts under the discount field. */
export const DISCOUNT_PRESETS: readonly { label: string; kind: CouponForm["kind"]; value: string }[] = [
  { label: "10%", kind: "percent", value: "10" },
  { label: "15%", kind: "percent", value: "15" },
  { label: "20%", kind: "percent", value: "20" },
  { label: "฿500", kind: "fixed", value: "500" },
  { label: "฿1,000", kind: "fixed", value: "1,000" },
];

/**
 * The builder's starting form for "Duplicate": the source coupon's current rules and campaign, with
 * the code left empty for a new one. Booking and stay dates already in the past (before `today`,
 * Asia/Bangkok) are cleared and future ones kept; branches that are no longer open (not in
 * `openBranchIds`, when known) are left out, and the counts say so under the title.
 */
export function duplicateCouponForm(
  source: { code: string; campaignId?: CouponDetail["campaignId"]; rules: CouponRules },
  today: string,
  openBranchIds?: readonly string[],
): { form: CouponForm; pastDates: number; closedBranches: number } {
  const form = { ...couponFormFrom(source), code: "" };
  let pastDates = 0;
  for (const key of ["bookFrom", "bookTo", "stayFrom", "stayTo"] as const) {
    if (form[key] && form[key] < today) {
      form[key] = "";
      pastDates += 1;
    }
  }
  const open = openBranchIds ? new Set(openBranchIds) : null;
  const branches = open ? form.branches.filter((id) => open.has(id)) : form.branches;
  return { form: { ...form, branches }, pastDates, closedBranches: form.branches.length - branches.length };
}

/** "Past dates cleared · 1 closed branch left out": what Duplicate didn't copy, or "". */
export function duplicateNote({ pastDates, closedBranches }: { pastDates: number; closedBranches: number }): string {
  return [
    pastDates ? "Past dates cleared" : "",
    closedBranches ? `${closedBranches} closed ${closedBranches === 1 ? "branch" : "branches"} left out` : "",
  ].filter(Boolean).join(" · ");
}

/**
 * The form after the saved coupon changed under it (Extend from the header, or a save): fields the
 * user hasn't touched take the new saved value, fields they edited keep their edit.
 */
export function mergeSavedForm(form: CouponForm, before: CouponForm, saved: CouponForm): CouponForm {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const merged = { ...form } as Record<keyof CouponForm, unknown>;
  for (const key of Object.keys(saved) as (keyof CouponForm)[]) {
    if (same(form[key], before[key])) merged[key] = saved[key];
  }
  return merged as CouponForm;
}

/**
 * "20% = ฿840–฿1,700 a night" for a percent coupon on villas, worked out with checkout's discount
 * parser on each covered villa's nightly price. Null when there's no price to work it out on.
 */
export function discountEcho(form: Pick<CouponForm, "kind" | "value" | "scope" | "allVillas" | "villas">, villas: readonly { slug: string; pricePerNight: number; status: string }[]): string | null {
  const value = parseWhole(form.value);
  if (form.kind !== "percent" || !value || Number.isNaN(value) || value > 100 || form.scope === "services") return null;
  const covered = villas.filter((villa) => (form.allVillas ? villa.status === "active" : form.villas.includes(villa.slug)));
  const amounts = covered
    .map((villa) => parseDiscount(`${value}%`, { unitPrice: villa.pricePerNight, qty: 1 }))
    .flatMap((parsed) => (parsed?.ok ? [parsed.amount] : []));
  if (!amounts.length) return null;
  const low = Math.min(...amounts);
  const high = Math.max(...amounts);
  return `${value}% = ${formatMoney(low)}${high > low ? `–${formatMoney(high)}` : ""} a night`;
}

export const EMPTY_COUPON_FORM: CouponForm = {
  code: "",
  campaignId: "",
  kind: "percent",
  value: "",
  maxSaving: "",
  scope: "accommodation",
  items: ["service"],
  allVillas: true,
  villas: [],
  allBranches: true,
  branches: [],
  bookFrom: "",
  bookTo: "",
  stayFrom: "",
  stayTo: "",
  minNights: "",
  minSubtotal: "",
  usageLimit: "",
  budget: "",
  terms: "",
};

/** Builds the form from a saved coupon, or from the values just saved (code, campaign and rules). */
export function couponFormFrom(detail: { code: string; campaignId?: CouponDetail["campaignId"]; rules: CouponRules }): CouponForm {
  const rules = detail.rules;
  return {
    code: detail.code,
    campaignId: detail.campaignId ?? "",
    kind: rules.benefit.kind,
    value: rules.benefit.kind === "percent" ? String(basisPointsToPercent(rules.benefit.percent)) : wholeText(satangToBaht(rules.benefit.amount)),
    maxSaving: wholeText(rules.maxSaving === undefined ? undefined : satangToBaht(rules.maxSaving)),
    scope: rules.scope,
    items: rules.eligibleKinds ? [...rules.eligibleKinds] : ["service"],
    allVillas: !rules.propertySlugs?.length,
    villas: rules.propertySlugs ?? [],
    allBranches: !rules.branchIds?.length,
    branches: rules.branchIds ?? [],
    bookFrom: rules.bookFrom ?? "",
    bookTo: rules.bookTo ?? "",
    stayFrom: rules.stayFrom ?? "",
    stayTo: rules.stayTo ?? "",
    minNights: wholeText(rules.minNights),
    minSubtotal: wholeText(rules.minEligibleSubtotal === undefined ? undefined : satangToBaht(rules.minEligibleSubtotal)),
    usageLimit: wholeText(rules.usageLimit),
    budget: wholeText(rules.discountBudget === undefined ? undefined : satangToBaht(rules.discountBudget)),
    terms: rules.terms ?? "",
  };
}

/** "1,500" / "" → 1500 / undefined; anything that isn't a whole number (or is too big to store) → NaN. */
export function parseWhole(value: string): number | undefined {
  const cleaned = value.replace(/[,\s฿%]/g, "");
  if (!cleaned) return undefined;
  const parsed = /^\d+$/.test(cleaned) ? Number(cleaned) : Number.NaN;
  return Number.isSafeInteger(parsed) ? parsed : Number.NaN;
}

const num = (value: string) => {
  const parsed = parseWhole(value);
  return parsed === undefined || Number.isNaN(parsed) ? undefined : parsed;
};

const moneyNum = (text: string) => { const n = num(text); return n === undefined ? undefined : parseMoneyInput(String(n)); };

export function couponRulesFrom(form: CouponForm): CouponRules {
  const value = parseMoneyInput(String(num(form.value) ?? 0));
  const hasVillas = form.scope !== "services";
  const items = COUPON_ITEM_KINDS.filter((kind) => form.items.includes(kind));
  const legacyItems = items.length === 1 && items[0] === "service";
  return {
    benefit: form.kind === "percent" ? { kind: "percent", percent: value } : { kind: "fixed", amount: value },
    scope: form.scope,
    eligibleKinds: form.scope !== "accommodation" && !legacyItems ? items : undefined,
    branchIds: form.scope === "services" && !form.allBranches && form.branches.length ? ([...form.branches].sort() as Id<"branches">[]) : undefined,
    propertySlugs: hasVillas && !form.allVillas && form.villas.length ? [...form.villas].sort() : undefined,
    bookFrom: form.bookFrom || undefined,
    bookTo: form.bookTo || undefined,
    stayFrom: form.stayFrom || undefined,
    stayTo: form.stayTo || undefined,
    minNights: hasVillas ? num(form.minNights) : undefined,
    minEligibleSubtotal: moneyNum(form.minSubtotal),
    maxSaving: form.kind === "percent" ? moneyNum(form.maxSaving) : undefined,
    usageLimit: num(form.usageLimit),
    discountBudget: moneyNum(form.budget),
    terms: form.terms.trim() || undefined,
  };
}

/**
 * What saving the form would store: the normalised code, campaign and rules. Two forms with the same
 * key save the same coupon, so "1500" and "1,500", villa order or a trailing space aren't edits.
 */
export function couponFormKey(form: CouponForm): string {
  const rules = couponRulesFrom(form);
  const canonical = Object.fromEntries(Object.entries(rules).filter(([, value]) => value !== undefined).sort(([a], [b]) => a.localeCompare(b)));
  // Text that doesn't parse is dropped from the rules, so keep it in the key: typing "abc" is still an edit.
  const unparsed = (["value", "maxSaving", "minNights", "minSubtotal", "usageLimit", "budget"] as const)
    .filter((key) => Number.isNaN(parseWhole(form[key])))
    .map((key) => [key, form[key]]);
  return JSON.stringify({ code: normalizeCouponCode(form.code), campaignId: form.campaignId, rules: canonical, unparsed });
}

const RULE_KEYS = [
  "scope",
  "bookFrom",
  "bookTo",
  "stayFrom",
  "stayTo",
  "minNights",
  "minEligibleSubtotal",
  "maxSaving",
  "usageLimit",
  "discountBudget",
  "terms",
] as const satisfies readonly (keyof CouponRules & keyof CouponVersion)[];

/** True when saving would write a new immutable version (any rule differs from the current one). */
export function rulesChanged(next: CouponRules, current: CouponVersion): boolean {
  const benefit = next.benefit;
  const old = current.benefit;
  if (benefit.kind !== old.kind) return true;
  if (benefit.kind === "percent" && old.kind === "percent" && benefit.percent !== old.percent) return true;
  if (benefit.kind === "fixed" && old.kind === "fixed" && benefit.amount !== old.amount) return true;
  const slugs = (list?: readonly string[]) => (list?.length ? [...list].sort().join(",") : "");
  if (slugs(next.propertySlugs) !== slugs(current.propertySlugs)) return true;
  if (slugs(next.eligibleKinds) !== slugs(current.eligibleKinds) || slugs(next.branchIds) !== slugs(current.branchIds)) return true;
  return RULE_KEYS.some((key) => (next[key] ?? undefined) !== (current[key] ?? undefined));
}

export type CouponFormErrors = Partial<Record<"code" | "value" | "maxSaving" | "items" | "villas" | "branches" | "bookTo" | "stayTo" | "minNights" | "minSubtotal" | "usageLimit" | "budget", string>>;

export function couponFormErrors(form: CouponForm, { takenCodes, used = 0 }: { takenCodes: readonly string[]; used?: number }): CouponFormErrors {
  const errors: CouponFormErrors = {};
  const code = normalizeCouponCode(form.code);
  if (!code) errors.code = "Enter a code";
  // Same format as saveCoupon (^[A-Z0-9-]{3,32}$), plus no leading, trailing or doubled dashes.
  else if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(code)) errors.code = "Use letters, numbers and dashes";
  else if (code.length < 3) errors.code = "Use at least 3 characters";
  else if (code.length > 32) errors.code = "Keep it to 32 characters";
  else if (takenCodes.includes(code)) errors.code = `${code} is already used by another coupon`;

  const value = parseWhole(form.value);
  if (value === undefined || value === 0) errors.value = "Set the discount";
  else if (Number.isNaN(value) || Number.isNaN(moneyNum(form.value))) errors.value = "Use a whole number";
  else if (form.kind === "percent" && value > 100) errors.value = "A percentage can’t be over 100";

  // Optional limits are positive whole numbers; empty means none (the backend rejects 0).
  const whole: [keyof CouponFormErrors, string, string][] = [
    ["maxSaving", form.kind === "percent" ? form.maxSaving : "", "Leave empty for no limit"],
    ["minNights", form.scope !== "services" ? form.minNights : "", "Leave empty for no minimum"],
    ["minSubtotal", form.minSubtotal, "Leave empty for no minimum"],
    ["usageLimit", form.usageLimit, "Leave empty for no limit"],
    ["budget", form.budget, "Leave empty for no limit"],
  ];
  for (const [key, raw, zero] of whole) {
    const parsed = parseWhole(raw);
    const invalidMoney = (key === "maxSaving" || key === "minSubtotal" || key === "budget") && Number.isNaN(moneyNum(raw));
    if (Number.isNaN(parsed) || invalidMoney) errors[key] = "Use a whole number";
    else if (parsed === 0) errors[key] = zero;
  }
  const limit = parseWhole(form.usageLimit);
  if (!errors.usageLimit && limit !== undefined && limit < used) errors.usageLimit = `It’s been used ${used} times, so the limit can’t be lower`;

  if (form.scope !== "accommodation" && form.items.length === 0) errors.items = "Choose at least one kind of item";
  if (form.scope !== "services" && !form.allVillas && form.villas.length === 0) errors.villas = "Choose at least one villa";
  if (form.scope === "services" && !form.allBranches && form.branches.length === 0) errors.branches = "Choose at least one branch";
  if (form.bookFrom && form.bookTo && form.bookTo < form.bookFrom) errors.bookTo = "Close on or after the opening date";
  if (form.stayFrom && form.stayTo && form.stayTo < form.stayFrom) errors.stayTo = "End on or after the start date";
  return errors;
}
