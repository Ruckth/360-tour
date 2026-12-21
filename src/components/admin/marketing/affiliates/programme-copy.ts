import {
  CATEGORIES, bahtText, percentText, settingKeyOf, offerText,
  type Category, type Claimant, type FriendOffer, type PartnerType, type ProgrammeSettings, type Rate,
} from "convex/shared/referralProgram";
import { monthOf, shiftMonth } from "convex/shared/calendar";
import type { ReviewGroup } from "convex/shared/referralReview";
import { resortTodayIso } from "convex/shared/time";
import { formatDate } from "@/shared/format/dates";
import { refusalData, errorText } from "@/shared/format/errors";

/**
 * Affiliates programme words for the admin (English, as checkout-rules-copy.ts): what a setting does in
 * plain words, the same everywhere it shows. Money is satang and rates basis points (shared/money).
 */

export type Programme = ProgrammeSettings;
export const baht = bahtText;
export { percentText };

export const CATEGORY_LABEL: Record<Category, string> = { stays: "Stays", spa: "Spa", dining: "Dining" };
export const CLAIMANT: Record<Claimant, string> = { code: "A code typed at checkout or the desk", partner: "A partner's link", invite: "A guest's invite link" };
const CLAIMANT_SHORT: Record<Claimant, string> = { code: "code", partner: "partner link", invite: "guest invite" };
export const CHANNEL = { line: "LINE", whatsapp: "WhatsApp", messenger: "Messenger", copy: "Copy link", qr: "QR code" } as const;
export const METHOD = { promptpay: "PromptPay", bank: "Bank transfer", wise: "Wise" } as const;
export const LANGUAGE = { en: "English", th: "ไทย", zh: "中文" } as const;
export const SIGN_IN = { line: "LINE", sms: "SMS code", email: "Email link" } as const;
export const PAYEE = { company: "Thai company", individual: "Thai individual", nonresident: "Non-resident" } as const;

export const ordinal = (n: number) => `${n}${n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th"}`;
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const listText = (items: string[], and = "and") => items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} ${and} ${items.at(-1)}`;
export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "฿500 off a first stay of 2+ nights" · "15% off a first spa visit". */
export const offerLine = (offer: FriendOffer) => offerText(offer);

/** "10%", "฿200 a sale", "No commission"; short: "10%", "฿200", "—". A fixed rate is paid once per sale. */
export function rateText(rate: Rate, short = false) {
  if (rate.kind === "off") return short ? "—" : "No commission";
  return rate.kind === "percent" ? percentText(rate.bps) : `${baht(rate.amount)}${short ? "" : " a sale"}`;
}

/**
 * "Stays 8% · spa 10%": the categories a type earns on. A sale over several fixed-rate categories pays
 * the highest fixed amount once (shared/referralLedger), which the line says.
 */
export function ratesLine(rates: PartnerType["rates"]) {
  const on = CATEGORIES.filter((category) => rates[category].kind !== "off");
  if (!on.length) return "No commission yet";
  const line = on.map((category, i) => `${i ? CATEGORY_LABEL[category].toLowerCase() : CATEGORY_LABEL[category]} ${rateText(rates[category], true)}`).join(" · ");
  return on.filter((category) => rates[category].kind === "fixed").length > 1 ? `${line} · fixed amounts: the highest, once a sale` : line;
}

/** "monthly, on the 5th" · "every two weeks, on Friday". */
export const paydayText = (payouts: Pick<Programme["payouts"], "schedule" | "payday">) =>
  payouts.schedule === "monthly" ? `monthly, on the ${ordinal(payouts.payday)}` : "every two weeks, on Friday";

/** "code → partner link → guest invite". */
export const orderLine = (order: readonly Claimant[]) => order.map((claimant) => CLAIMANT_SHORT[claimant]).join(" → ");

export const rewardLine = (reward: Programme["invites"]["reward"]) =>
  reward.kind === "fixed" ? `${baht(reward.amount)} resort credit` : `${percentText(reward.bps)} of the friend's first spend, as resort credit`;

export const usableText = (categories: readonly Category[]) =>
  listText(categories.map((category) => CATEGORY_LABEL[category].toLowerCase())) || "nowhere yet";

/** "January 2027" from "2027-01". */
export const monthLabel = (month: string) => formatDate(`${month}-01`, { style: "monthYear" });

/** The resort month (`2027-01`) holding `now`, or `back` months before it: the month the Overview asks for. */
export const resortMonth = (back = 0, now = Date.now()) => shiftMonth(monthOf(resortTodayIso(now)), -back);

/** "15 Feb" from "2027-02-15". */
export const shortDate = (iso: string) => formatDate(iso, { style: "short" });

/* ---------- History ---------- */

/** What a change path is called in History: "Friend offer · Stays", "Own rate · Andaman Tours · Stays". */
export function pathLabel(path: string, partnerName: (id: string) => string | undefined) {
  const key = settingKeyOf(path);
  const item = key ? path.slice(key.length + 1) : "";
  switch (key) {
    case "invites.offers": return `Friend offer · ${CATEGORY_LABEL[item as Category] ?? item}`;
    case "partners.types": return "Partner type";
    case "partners.overrides": {
      const [affiliateId, category] = item.split(".") as [string, Category];
      return `Own rate · ${partnerName(affiliateId) ?? "A partner"} · ${CATEGORY_LABEL[category] ?? category}`;
    }
    default: return key ? PATH_LABEL[key] ?? key : path;
  }
}

const PATH_LABEL: Record<string, string> = {
  "invites.on": "Guest invites", "invites.who": "Who can invite", "invites.tier": "Lowest tier", "invites.bookWithinDays": "Friend books within",
  "invites.newGuestStrict": "Who counts as new", "invites.reward": "Inviter's reward", "invites.releaseDays": "Reward released after",
  "invites.validMonths": "Credit valid for", "invites.usableAt": "Credit usable at", "invites.capPerYear": "Yearly cap",
  "invites.milestones": "Milestone bonuses", "invites.channels": "Share buttons", "invites.message": "Share message",
  "partners.basis": "Commission is counted on", "partners.minBooking": "Minimum booking value",
  "attribution.clickDays": "Click window", "attribution.order": "Who wins when two claim a booking", "attribution.conflicts": "When two claim one booking",
  "attribution.selfChecks": "Self-invite checks", "attribution.deviceLimit": "Busy device", "attribution.approveAbove": "Approve by hand above",
  "payouts.holdDays": "Hold", "payouts.schedule": "Payout schedule", "payouts.payday": "Payday", "payouts.minPayout": "Minimum payout",
  "payouts.carryOver": "Under the minimum", "payouts.methods": "Payout methods", "payouts.withholding": "Withholding tax",
  "payouts.issue50": "50 ทวิ certificates", "payouts.resortTaxId": "Resort's tax ID", "payouts.resortBranch": "Resort's branch",
  "portal.signIn": "Partner sign-in", "portal.guestName": "Guest names", "portal.showDates": "Booking dates", "portal.showAmounts": "What guests spent",
  "portal.destinations": "Link destinations", "portal.languages": "Languages", "portal.mediaKit": "Media kit", "portal.joining": "Joining",
};

/* ---------- Review ---------- */

export const FLAG_LABEL: Record<string, string> = {
  affiliate_conflict: "Two claim it",
  self_referral: "Self-invite?",
  staff_order: "Staff-made sale",
  staff_referral: "Staff-made sale",
  referral_claimed_slug: "Link name typed, no visit",
  device_limit: "Busy device",
};
const SELF_INVITE_CHIPS = ["Same phone number", "Same card", "Guest confirmed a friend"] as const;
const OVER_LIMIT_CHIPS = ["Checked the booking", "Agreed with the partner"] as const;
export const MONEY_CHIPS = ["Season change", "Match a competitor", "Partners asked", "Fix a mistake"] as const;

/** A review row's flag (shared/referralReview), named as its badge: the words come from FLAG_LABEL. */
export const GROUP_LABEL: Record<ReviewGroup, string> = {
  self_referral: FLAG_LABEL.self_referral!,
  two_claim: FLAG_LABEL.affiliate_conflict!,
  staff: FLAG_LABEL.staff_order!,
  referral_claimed_slug: FLAG_LABEL.referral_claimed_slug!,
  device_limit: FLAG_LABEL.device_limit!,
  money_moved: "Money moved",
  over_limit: "Over limit",
};

/** Preset reasons for a decision on rows of one flag, one at a time or together. */
export const GROUP_CHIPS: Record<ReviewGroup, readonly string[]> = {
  self_referral: SELF_INVITE_CHIPS,
  two_claim: ["Claim order is right", "Guest told us"],
  staff: ["Staff booked for the partner", "Not the partner's guest"],
  referral_claimed_slug: ["Guest named the partner", "Partner confirmed"],
  device_limit: ["Different guests", "Shared lobby device"],
  money_moved: ["Checked both sales", "Agreed with the partner"],
  over_limit: OVER_LIMIT_CHIPS,
};

/** Preset reasons in the older review sheet (programme off). */
export const DECISION_CHIPS = ["Checked the booking", "Partner confirmed", "Guest booked on their own"] as const;

/** The 40(2) note: in full in Settings, behind an InfoTip on the payout table. */
export const WITHHOLDING_402 = "A Thai individual’s commission is 40(2) income, taxed at progressive rates, so there is no flat rate: finance enters on each statement the amount your accountant confirms (฿0 is common on small payouts).";

/* ---------- Refusals ---------- */

/** One sentence for a failed programme save; a stale version says to reload. */
export function programmeErrorText(err: unknown, fallback = "Couldn't save. Try again.") {
  const code = refusalData(err)?.code;
  if (code === "STALE_PROGRAMME") return "Settings changed, reload";
  return errorText(err, fallback);
}
export const isStale = (err: unknown) => refusalData(err)?.code === "STALE_PROGRAMME" || refusalData(err)?.code === "STALE_CREDIT";
