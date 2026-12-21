import type { ReportRequest } from "./DashboardView";
import { customRangeProblem, DEFAULT_SORT, PRESETS, presetRange, TOLD, type DrillStep, type Sort, type SortKey } from "./report-model";

// The dashboard's scope in the address bar, so a refresh, the back button and a shared link open the
// same view. Other pages link straight into the breakdown:
//   ?breakdown=campaign&campaign=<campaignId>  the links of that campaign
//   ?breakdown=link&link=<linkId>              that link's sales
// a source drill is ?breakdown=source&source=<source>[&campaign=<campaignId>], and the Told staff row's
// answers ?breakdown=source&told=told (any tab but Coupon).

/** Every search parameter the dashboard route keeps. */
export const DASHBOARD_SCOPE_FIELDS = ["from", "to", "preset", "basis", "property", "touch", "breakdown", "source", "campaign", "link", "told", "sort", "dir"] as const;

const SORT_KEYS: readonly SortKey[] = ["name", "sessions", "paid", "conv", "discount", "collected", "refunded", "net", "roas"];
/** Record ids are matched against the report's rows, never used as queries. */
const token = (value: string | null) => (value && /^[\w.-]{1,80}$/.test(value) ? value : undefined);
/** A campaign's source is free text ("line oa", "ไลน์", "partner/agoda"); it too is only matched against rows. */
const sourceText = (value: string | null) => (value && value.length <= 100 ? value : undefined);

/** The drill path, sort and open link the address asks for, for its breakdown tab. */
export function breakdownScope(search: URLSearchParams, view: NonNullable<ReportRequest["breakdown"]>): { path: DrillStep[]; sort: Sort; link?: string } {
  const source = sourceText(search.get("source"));
  const campaign = token(search.get("campaign"));
  // Told staff is a pinned row of its own with nothing below its answers.
  const told = search.get("told") === TOLD && view !== "coupon";
  const path: DrillStep[] =
    told ? [{ level: "told", id: TOLD }]
      : view === "source" && source ? [{ level: "source", id: source }, ...(campaign ? [{ level: "campaign" as const, id: campaign }] : [])]
        : view === "campaign" && campaign ? [{ level: "campaign", id: campaign }]
          : [];
  const key = SORT_KEYS.find((choice) => choice === search.get("sort"));
  const dir = search.get("dir");
  const sort: Sort = key ? { key, dir: dir === "asc" || dir === "desc" ? dir : key === "name" ? "asc" : "desc" } : DEFAULT_SORT;
  const link = view === "link" ? token(search.get("link")) : undefined;
  return { path, sort, ...(link ? { link } : {}) };
}

export function dashboardRequest(search: URLSearchParams, today: string, fallback: ReportRequest): ReportRequest {
  const from = search.get("from") ?? "";
  const to = search.get("to") ?? "";
  const preset = PRESETS.find((choice) => choice.id === search.get("preset"));
  const basis = search.get("basis");
  const property = search.get("property") ?? "";
  const touch = search.get("touch");
  const breakdown = search.get("breakdown");
  const suppliedDates = search.has("from") || search.has("to") || search.has("preset");
  const exactPreset = preset && presetRange(preset.id, today);
  const fallbackRange = { preset: "last30" as const, ...presetRange("last30", today) };
  const range = !suppliedDates ? fallback.range
    : customRangeProblem(from, to, today) ? fallbackRange
    : { preset: exactPreset?.from === from && exactPreset.to === to ? preset?.id ?? "custom" : "custom" as const, from, to };
  const view = breakdown === "campaign" || breakdown === "link" || breakdown === "coupon" ? breakdown : "source";
  return {
    range,
    basis: basis === "cash" ? "cash" : "cohort",
    property: /^[a-z0-9]{20,40}$/.test(property) ? property : "all",
    touch: touch === "first" ? "first" : "last",
    breakdown: view,
    ...breakdownScope(search, view),
  };
}

/** The address for a request; the drill, a sort other than the default and an open link only when set. */
export function dashboardParams(next: ReportRequest): URLSearchParams {
  const params = new URLSearchParams({
    from: next.range.from, to: next.range.to, preset: next.range.preset, basis: next.basis, property: next.property ?? "all",
    touch: next.touch ?? "last", breakdown: next.breakdown ?? "source",
  });
  for (const step of next.path ?? []) params.set(step.level, step.id);
  const sort = next.sort ?? DEFAULT_SORT;
  if (sort.key !== DEFAULT_SORT.key || sort.dir !== DEFAULT_SORT.dir) {
    params.set("sort", sort.key);
    params.set("dir", sort.dir);
  }
  if (next.link) params.set("link", next.link);
  return params;
}
