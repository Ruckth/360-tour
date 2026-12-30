import type { Id } from "convex/_generated/dataModel";
import { CHANNEL_LABELS, CONSENT_CHANNELS, type ConsentChannel } from "convex/shared/customerConsent";
import { cleanFilters, FILTER_TAGS_MAX, FILTER_TIERS, isConsentChannel, isFilterTier, type DirectoryFilters } from "convex/shared/customerFilters";
import type { CustomerLens } from "convex/shared/customerLens";
import type { Tier } from "convex/shared/customerValue";
import { withSearch, type AppHref } from "@/platform/href";
import { monthNameLong } from "@/shared/format/dates";
import { TIER_LABEL } from "./TierBadge";

/**
 * The directory's filters as the URL keeps them (Customers redesign PR 3), so Back, refresh and a
 * shared link reopen the same list: `?tags=<id>,<id>&match=all&tier=gold,silver&unpaid=1&birthday=1&consent=email`.
 * Birthday is this month (`1`) or next month (`next`), counted from the resort month of the day the list
 * is read. Unknown values are dropped.
 */
export type UrlFilters = {
  tags?: string[];
  tagMode?: "all";
  tiers?: Tier[];
  unpaid?: true;
  /** `true` is this month; "next" the month after. */
  birthday?: true | "next";
  consent?: ConsentChannel[];
};

/** Customers asked at a time. */
export const CUSTOMERS_PAGE = 20;

/** Convex ids are lower-case letters and digits. */
const ID = /^[a-z0-9]{8,64}$/;

/** One URL value as a list: `a,b` or a repeated key. */
function values(value: unknown): string[] {
  const items = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  return items.flatMap((item) => (typeof item === "string" ? item.split(",") : [])).map((item) => item.trim()).filter(Boolean);
}

/** The filters in a URL search, with anything unknown or malformed left out (route validateSearch). */
export function parseUrlFilters(search: Record<string, unknown>): UrlFilters {
  const tags = [...new Set(values(search.tags).filter((id) => ID.test(id)))].slice(0, FILTER_TAGS_MAX);
  const tiers = FILTER_TIERS.filter((tier) => values(search.tier).includes(tier));
  const consent = CONSENT_CHANNELS.filter((channel) => values(search.consent).includes(channel));
  return {
    ...(tags.length ? { tags, ...(search.match === "all" && tags.length > 1 ? { tagMode: "all" as const } : {}) } : {}),
    ...(tiers.length ? { tiers } : {}),
    ...(search.unpaid === "1" ? { unpaid: true as const } : {}),
    ...(search.birthday === "1" ? { birthday: true as const } : search.birthday === "next" ? { birthday: "next" as const } : {}),
    ...(consent.length ? { consent } : {}),
  };
}

export function hasUrlFilters(filters: UrlFilters | undefined) {
  return Boolean(filters && (filters.tags?.length || filters.tiers?.length || filters.unpaid || filters.birthday || filters.consent?.length));
}

/**
 * The URL query for these filters, in a fixed order (so equal filters make equal links). Every value is
 * an id, tier or channel name (letters and digits), so the commas stay readable rather than escaped.
 */
export function filterSearch(filters: UrlFilters | undefined): string {
  if (!filters) return "";
  const parts: string[] = [];
  if (filters.tags?.length) parts.push(`tags=${filters.tags.join(",")}`);
  if (filters.tagMode === "all" && (filters.tags?.length ?? 0) > 1) parts.push("match=all");
  if (filters.tiers?.length) parts.push(`tier=${FILTER_TIERS.filter((tier) => filters.tiers?.includes(tier)).join(",")}`);
  if (filters.unpaid) parts.push("unpaid=1");
  if (filters.birthday) parts.push(filters.birthday === "next" ? "birthday=next" : "birthday=1");
  if (filters.consent?.length) parts.push(`consent=${CONSENT_CHANNELS.filter((channel) => filters.consent?.includes(channel)).join(",")}`);
  return parts.join("&");
}

/** A directory link that keeps these filters. */
export const withFilters = (href: AppHref, filters: UrlFilters | undefined): AppHref => withSearch(href, filterSearch(filters));

/** A stable key for these filters: paging and the saved list reset when it changes. */
export const filtersKey = (filters: UrlFilters | undefined) => filterSearch(filters);

/** The month (1-12) a birthday choice means on `today`. */
export const birthdayMonth = (choice: true | "next", today: string) => (Number(today.slice(5, 7)) - (choice === "next" ? 0 : 1)) % 12 + 1;
export const birthdayLabel = (choice: true | "next", today: string) => `Birthday in ${monthNameLong(birthdayMonth(choice, today), "en-GB")}`;

/** What the server is asked for, the birthday as a month counted from `today`. Undefined when nothing is set. */
export function serverFilters(filters: UrlFilters | undefined, today: string): DirectoryFilters | undefined {
  if (!filters || !hasUrlFilters(filters)) return undefined;
  return {
    ...(filters.tags?.length ? { tags: filters.tags as Id<"customerTags">[], ...(filters.tagMode === "all" ? { tagMode: "all" as const } : {}) } : {}),
    ...(filters.tiers?.length ? { tiers: filters.tiers } : {}),
    ...(filters.unpaid ? { unpaid: true } : {}),
    ...(filters.birthday ? { birthdayMonth: birthdayMonth(filters.birthday, today) } : {}),
    ...(filters.consent?.length ? { consent: filters.consent } : {}),
  };
}

/**
 * The filters this viewer may use (the server's own rule, shared/customerFilters cleanFilters), and
 * without tags that aren't on the active list once it has loaded (`activeTags`).
 */
export function allowedFilters(lens: Pick<CustomerLens, "money" | "tagsView" | "consent"> | null, filters: UrlFilters, activeTags?: ReadonlySet<string>): UrlFilters {
  const clean = cleanFilters(lens, { ...serverFilters(filters, "2000-01-01"), ...(filters.birthday ? { birthdayMonth: 1 } : {}) });
  const tags = (clean.tags ?? []).filter((id) => !activeTags || activeTags.has(id));
  return {
    ...(tags.length ? { tags, ...(clean.tagMode === "all" && tags.length > 1 ? { tagMode: "all" as const } : {}) } : {}),
    ...(clean.tiers?.length ? { tiers: clean.tiers.filter(isFilterTier) } : {}),
    ...(clean.unpaid ? { unpaid: true as const } : {}),
    ...(clean.birthdayMonth !== undefined && filters.birthday ? { birthday: filters.birthday } : {}),
    ...(clean.consent?.length ? { consent: clean.consent.filter(isConsentChannel) } : {}),
  };
}

export const TIER_OPTIONS = FILTER_TIERS.map((tier) => ({ value: tier, label: TIER_LABEL[tier] }));
export const CONSENT_OPTIONS = CONSENT_CHANNELS.map((channel) => ({ value: channel, label: `${CHANNEL_LABELS[channel]} opt-in` }));

export type FilterPill = { key: string; label: string; without: UrlFilters };

/** One removable pill per active filter, each with the filters left once it is removed. */
export function filterPills(filters: UrlFilters, tagNames: ReadonlyMap<string, string>, today: string): FilterPill[] {
  const pills: FilterPill[] = [];
  const all = filters.tagMode === "all" && (filters.tags?.length ?? 0) > 1;
  for (const id of filters.tags ?? []) {
    const tags = filters.tags?.filter((tag) => tag !== id);
    pills.push({ key: `tag:${id}`, label: `${all ? "All of" : "Tag"}: ${tagNames.get(id) ?? "Tag"}`, without: { ...filters, tags, ...((tags?.length ?? 0) > 1 ? {} : { tagMode: undefined }) } });
  }
  for (const tier of filters.tiers ?? []) pills.push({ key: `tier:${tier}`, label: `Tier: ${TIER_LABEL[tier]}`, without: { ...filters, tiers: filters.tiers?.filter((item) => item !== tier) } });
  if (filters.unpaid) pills.push({ key: "unpaid", label: "Has unpaid", without: { ...filters, unpaid: undefined } });
  if (filters.birthday) pills.push({ key: "birthday", label: birthdayLabel(filters.birthday, today), without: { ...filters, birthday: undefined } });
  for (const channel of filters.consent ?? []) pills.push({ key: `consent:${channel}`, label: `${CHANNEL_LABELS[channel]} opt-in`, without: { ...filters, consent: filters.consent?.filter((item) => item !== channel) } });
  return pills;
}
