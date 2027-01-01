import { monthOf, shiftMonth } from "convex/shared/calendar";
import { bahtText, percentText } from "convex/shared/referralProgram";
import type { PlanChange, Salary } from "convex/shared/staffPay/plans";
import {
  METRIC_META,
  SALE_TYPES,
  SYSTEM_GROUP_ID,
  metricValueText,
  rateText as sharedRateText,
  settingKeyOf,
  type Challenge,
  type Condition,
  type Group,
  type KeepRule,
  type Metal,
  type MetricId,
  type PayProgramme,
  type Rate,
  type SaleType,
  type UpRule,
} from "convex/shared/staffPay/programme";
import { resortTodayIso } from "convex/shared/time";
import { formatDate } from "@/shared/format/dates";
import { errorText, refusalData } from "@/shared/format/errors";

/** Shared list container for divided Row lists. A row is padded by as much, so its words stand under the heading. */
export const LIST = "-mx-3 divide-y divide-border border-t border-border sm:-mx-4";

export const baht = bahtText;
export { percentText };
const rateText = sharedRateText;

export const SALE_TYPE_META: Record<SaleType, { label: string; short: string; hint: string }> = {
  service: {
    label: "Services",
    short: "Services",
    hint: "Spa treatments performed by the therapist, after discounts and excluding VAT.",
  },
  product: {
    label: "Products",
    short: "Products",
    hint: "Retail items sold by this person on a paid bill.",
  },
  package: {
    label: "Packages & plans",
    short: "Packages",
    hint: "Packages, membership plans and credit top-ups sold by this person.",
  },
  session: {
    label: "Prepaid sessions used",
    short: "Sessions",
    hint: "Visits covered by a customer’s prepaid package, earned by the therapist who performs the session.",
  },
  stayAddon: {
    label: "Stay add-ons",
    short: "Stay add-ons",
    hint: "Stay add-ons sold by this person on a paid bill.",
  },
};

export const METAL_OPTIONS: readonly { value: Metal; label: string }[] = [
  { value: "bronze", label: "Bronze" },
  { value: "silver", label: "Silver" },
  { value: "gold", label: "Gold" },
  { value: "platinum", label: "Platinum" },
];

export const LEADERBOARD_OPTIONS: readonly { value: PayProgramme["staffView"]["leaderboard"]; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "top3", label: "Top 3 + own rank" },
  { value: "team", label: "Team totals only" },
];

export const LEADERBOARD_METRIC_OPTIONS: readonly {
  value: PayProgramme["staffView"]["leaderboardMetric"];
  label: string;
}[] = [
  { value: "rebookRate", label: "Rebook rate" },
  { value: "addOnRate", label: "Add-on rate" },
  { value: "servicesDone", label: "Services done" },
  { value: "packagesSold", label: "Packages sold" },
];

export const SALARY_KIND_OPTIONS: readonly { value: Salary["kind"]; label: string }[] = [
  { value: "monthly", label: "Monthly" },
  { value: "daily", label: "Daily" },
  { value: "hourly", label: "Hourly" },
  { value: "none", label: "None" },
];

export const GROUP_REASON_CHIPS = ["Yearly review", "Match the market", "New service", "Fix a mistake"] as const;
export const PLAN_REASON_CHIPS = ["Yearly review", "Level-up", "New hire", "Fix a mistake"] as const;
export const CANCEL_PLAN_CHIPS = ["Changed mind", "Updated terms", "Fix a mistake"] as const;
export const CHALLENGE_REASON_CHIPS = ["Monthly target", "Seasonal push", "Team goal", "Fix a mistake"] as const;

export const SELLER_METRICS: ReadonlySet<MetricId> = new Set(["retailSales", "packagesSold"]);

export const NO_RATES: Group["rates"] = {
  service: { kind: "none" },
  product: { kind: "none" },
  package: { kind: "none" },
  session: { kind: "none" },
  stayAddon: { kind: "none" },
};

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function peopleCount(n: number): string {
  return n === 1 ? "1 person" : `${n} people`;
}

/** "1 Jan 2027" from "2027-01-01". */
export function fullDate(iso: string): string {
  return formatDate(iso, { style: "medium" });
}

/** "December 2026" from "2026-12" or "2026-12-16". */
export function monthYearLabel(monthOrIso: string): string {
  const iso = monthOrIso.length === 7 ? `${monthOrIso}-01` : monthOrIso;
  return formatDate(iso, { style: "monthYear" });
}

/** "December" from "2026-12-16" or "2026-12". */
export function monthOnlyLabel(monthOrIso: string): string {
  return monthYearLabel(monthOrIso).split(" ")[0] ?? monthOrIso;
}

export function currentAndNextMonths(today = resortTodayIso()): [string, string] {
  const thisMonth = monthOf(today);
  return [thisMonth, shiftMonth(thisMonth, 1)];
}

/** Readable summary of a group's five sale-type rates and override count. */
export function groupRatesSummary(group: Group): string {
  const rates = SALE_TYPES.map((type) => `${SALE_TYPE_META[type].short} ${rateText(group.rates[type])}`).join(" · ");
  const overrides = group.overrides.length
    ? ` · ${plural(group.overrides.length, "override")}`
    : "";
  return `${rates}${overrides}`;
}

/** Readable summary of a condition: "service sales ≥ ฿60,000". */
function conditionSummary(condition: Condition): string {
  const label = METRIC_META[condition.metric].label.toLowerCase();
  const op = condition.op === "gte" ? "≥" : "≤";
  return `${label} ${op} ${metricValueText(condition.metric, condition.value)}`;
}

/** Readable summary of an up rule or keep rule. */
export function ruleSummary(rule: UpRule | KeepRule): string {
  const joiner = rule.match === "all" ? " and " : " or ";
  const list = rule.conditions.map(conditionSummary).join(joiner);
  if (rule.kind === "up") {
    return `${list} · ${plural(rule.months, "month")} running`;
  }
  return `${list} · ${plural(rule.graceMonths, "grace month")}`;
}

/** Readable summary of a challenge row. */
export function challengeSummary(challenge: Challenge, staffName: (id: string) => string | undefined): string {
  const who =
    challenge.who.kind === "everyone"
      ? "Everyone"
      : challenge.who.staffIds.length <= 2
        ? challenge.who.staffIds.map((id) => staffName(id)?.split(" ")[0] ?? "Staff").join(", ")
        : peopleCount(challenge.who.staffIds.length);
  const mode = challenge.mode === "team" ? "team" : "each";
  return `${METRIC_META[challenge.metric].label} ≥ ${metricValueText(challenge.metric, challenge.target)} · ${baht(challenge.amount)} bonus · ${who} · ${mode}`;
}

/** Readable salary line: "฿15,000 a month", "฿800 a day", "฿150 an hour", "No salary". */
export function salaryText(salary: Salary): string {
  if (salary.kind === "none") return "No salary";
  const unit = salary.kind === "monthly" ? "a month" : salary.kind === "daily" ? "a day" : "an hour";
  return `${baht(salary.amount)} ${unit}`;
}

/** "Challenge bonus", "Top-up", "From the roster" for day or hour pay, or a hand-added "Bonus" / "Deduction" by its sign. */
export function payLineKind({ kind, amount, origin }: { kind: "bonus" | "top_up" | "adjustment"; amount: number; origin?: "roster" }): string {
  return origin ? "From the roster" : kind === "bonus" ? "Challenge bonus" : kind === "top_up" ? "Top-up" : amount < 0 ? "Deduction" : "Bonus";
}

/**
 * When a commission line is from: its day, or both days when the treatment and its payment (or the prepaid session it
 * used) fall in different months, and the month it corrects: "Treatment 30 Dec, paid 2 Jan", "10 Jan · from December".
 */
export function payLineWhen({ day, treated, counted, from }: { day: string; treated?: string; counted?: string; from?: string }, saleType: SaleType): string {
  const short = (iso: string) => formatDate(iso, { style: "short" });
  const both = treated && counted ? `Treatment ${short(treated)}, ${saleType === "session" ? "session used" : "paid"} ${short(counted)}` : "";
  return [both && counted === day ? "" : short(day), both, from ? `from ${monthOnlyLabel(from)}` : ""].filter(Boolean).join(" · ");
}

/** Readable summary of one plan change row (scheduled or history). */
export function planChangeSummary(change: PlanChange, programme: PayProgramme): string {
  const parts: string[] = [];
  if (change.levelId !== undefined) {
    const level = change.levelId ? programme.levels.find((l) => l.id === change.levelId)?.name ?? change.levelId : "No level";
    parts.push(`Level: ${level}`);
  }
  if (change.group !== undefined) {
    if ("follow" in change.group) {
      parts.push("Commission group: Follows level");
    } else {
      const groupId = change.group.groupId;
      const group = programme.groups.find((g) => g.id === groupId)?.name ?? groupId;
      parts.push(`Commission group: ${group}`);
    }
  }
  if (change.salary !== undefined) {
    parts.push(`Salary: ${salaryText(change.salary)}`);
  }
  if (change.floor !== undefined) {
    parts.push(change.floor === null ? "Guaranteed minimum: Off" : `Guaranteed minimum: ${baht(change.floor)}`);
  }
  return parts.join(" · ") || "Plan update";
}

/** Sensible starting condition for a metric when added to a rule. */
export function defaultMetricCondition(metric: MetricId): Condition {
  switch (metric) {
    case "serviceSales": return { metric, op: "gte", value: 6_000_000 };
    case "servicesDone": return { metric, op: "gte", value: 40 };
    case "addOnRate": return { metric, op: "gte", value: 2_500 };
    case "rebookRate": return { metric, op: "gte", value: 4_000 };
    case "lateCancels": return { metric, op: "lte", value: 1 };
    case "monthsAtShop": return { metric, op: "gte", value: 3 };
    case "retailSales": return { metric, op: "gte", value: 500_000 };
    case "packagesSold": return { metric, op: "gte", value: 2 };
  }
}

/** Stepper bounds for a metric in rule conditions or challenge targets. */
export function metricStepperBounds(metric: MetricId, positiveOnly = false): {
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  limitMessage: string;
} {
  const unit = METRIC_META[metric].unit;
  if (unit === "money") {
    const min = positiveOnly ? 100_000 : 0;
    const max = 50_000_000;
    return {
      min,
      max,
      step: 500_000,
      format: baht,
      limitMessage: `${baht(max)} at most`,
    };
  }
  if (unit === "percent") {
    const min = positiveOnly ? 100 : 0;
    const max = 10_000;
    return {
      min,
      max,
      step: 100,
      format: percentText,
      limitMessage: "100% at most",
    };
  }
  const min = positiveOnly ? 1 : 0;
  const max = 500;
  return {
    min,
    max,
    step: 1,
    format: String,
    limitMessage: `${max} at most`,
  };
}

/** Generates a valid unique id (`/^[a-z0-9][a-z0-9_-]{0,39}$/`) from a display name. */
export function slugId(name: string, existingIds: readonly string[], forbidden: readonly string[] = []): string {
  const taken = new Set([...existingIds, ...forbidden]);
  const raw = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const base = raw && /^[a-z0-9]/.test(raw) ? raw : "item";
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base.slice(0, 35)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `item-${Date.now().toString(36).slice(-8)}`;
}

/** Parses a whole-baht or decimal-baht text input into integer satang, or null if invalid. */
export function parseBahtToSatang(text: string): number | null {
  const clean = text.replace(/[฿,\s]/g, "");
  if (!clean || !/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const [whole, frac = ""] = clean.split(".");
  const satang = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return Number.isSafeInteger(satang) ? satang : null;
}

/** Formats satang for an editable baht input ("15000" or "15000.50"). */
export function satangToInput(satang: number): string {
  if (!satang) return "0";
  const whole = Math.floor(satang / 100);
  const rem = satang % 100;
  return rem === 0 ? String(whole) : `${whole}.${String(rem).padStart(2, "0")}`;
}

export function groupName(programme: PayProgramme, groupId: string): string {
  return programme.groups.find((g) => g.id === groupId)?.name ?? (groupId === SYSTEM_GROUP_ID ? "No commission" : groupId);
}

export function levelName(programme: PayProgramme, levelId: string): string {
  return programme.levels.find((l) => l.id === levelId)?.name ?? levelId;
}

/** Readable label for a programme change path in History and Scheduled lists. */
export function payPathLabel(path: string, programme: PayProgramme): string {
  const key = settingKeyOf(path);
  const parts = path.split(".");
  const id = parts[1] ?? "";
  switch (key) {
    case "levels": return `Level · ${levelName(programme, id)}`;
    case "levels.groupId": return `Level group · ${levelName(programme, id)}`;
    case "levels.order": return "Level order";
    case "groups": return `Commission group · ${groupName(programme, id)}`;
    case "groups.rates": return `Rates · ${groupName(programme, id)}`;
    case "groups.overrides": return `Overrides · ${groupName(programme, id)}`;
    case "rules": return `Rule · ${id}`;
    case "challenges": return `Challenge · ${programme.challenges.find((c) => c.id === id)?.title ?? id}`;
    case "challenges.amount": return `Challenge bonus · ${programme.challenges.find((c) => c.id === id)?.title ?? id}`;
    case "staffView.selfView": return "Staff self-view (My pay)";
    case "staffView.leaderboard": return "Leaderboard";
    case "staffView.leaderboardMetric": return "Leaderboard metric";
    case "metrics.rebookWindowDays": return "Rebook window";
    case "metrics.lateCancelHours": return "Late cancel cutoff";
    default: return path;
  }
}

export function payErrorText(err: unknown, fallback = "Couldn’t save. Try again."): string {
  return errorText(err, fallback);
}

export function isStalePayProgramme(err: unknown): boolean {
  return refusalData(err)?.code === "STALE_PAY_PROGRAMME";
}

export function isStalePayPlan(err: unknown): boolean {
  return refusalData(err)?.code === "STALE_PAY_PLAN";
}

/** True when a group has any active rate or override (so removing it is a money save). */
export function groupHasMoneyRules(group: Group): boolean {
  return group.overrides.length > 0 || SALE_TYPES.some((type) => group.rates[type].kind !== "none");
}

/** Finds the most recent effective date on or before `today` that set `salary`. */
export function salaryEffectiveSince(
  rows: readonly { effectiveFrom: string; recordedAt: number; status: "active" | "cancelled"; change: PlanChange }[],
  today: string,
): string | null {
  const matching = rows
    .filter((row) => row.status === "active" && row.effectiveFrom <= today && row.change.salary !== undefined)
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b.recordedAt - a.recordedAt);
  return matching[0]?.effectiveFrom ?? null;
}

export function defaultOverrideRate(group: Group, saleType: SaleType): Rate {
  const current = group.rates[saleType];
  return current.kind === "none" ? { kind: "percent", bps: 1_000 } : current;
}
