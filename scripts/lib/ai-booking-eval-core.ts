/**
 * Pure parts of the guest AI eval (scripts/ai-booking-eval.ts): dates from today, the tool success check,
 * per question type timing and accuracy, and the before/after comparison.
 */
import { addDays } from "../../convex/shared/dates.ts";
import { resortTodayIso } from "../../convex/shared/time.ts";
import type { CaseSpend } from "./ai-eval-run.ts";

const WEEKDAYS = {
  en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
  th: ["วันอาทิตย์", "วันจันทร์", "วันอังคาร", "วันพุธ", "วันพฤหัสบดี", "วันศุกร์", "วันเสาร์"],
};
const MONTHS = {
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  th: ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"],
};

/** A stay with the words a guest would use for it, without a year. Both days are in one month. */
export type EvalStay = { checkIn: string; checkOut: string; en: string; th: string; ko: string };

/**
 * `nights` from `day` (1–25) of the month `monthsAhead` months from today: at least a month away, inside the
 * one-year booking window, and never crossing a month end.
 */
export function stayInMonth(now: number, monthsAhead: number, day: number, nights: number): EvalStay {
  if (monthsAhead < 2 || monthsAhead > 10 || day < 1 || nights < 1 || day + nights > 28) throw new Error("Eval stay is outside the supported window");
  const [year, month] = resortTodayIso(now).split("-").map(Number);
  const start = new Date(Date.UTC(year, month - 1 + monthsAhead, day));
  const checkIn = start.toISOString().slice(0, 10);
  const index = start.getUTCMonth();
  const end = day + nights;
  return {
    checkIn,
    checkOut: addDays(checkIn, nights),
    en: `${MONTHS.en[index]} ${day} to ${MONTHS.en[index]} ${end}`,
    th: `วันที่ ${day}-${end} ${MONTHS.th[index]}`,
    ko: `${index + 1}월 ${day}일부터 ${end}일까지`,
  };
}

/** The weekday three days from today: "this coming <weekday>" then has only one meaning. */
export function comingWeekday(now: number, nights: number) {
  const checkIn = addDays(resortTodayIso(now), 3);
  const weekday = new Date(`${checkIn}T00:00:00Z`).getUTCDay();
  return { checkIn, checkOut: addDays(checkIn, nights), en: WEEKDAYS.en[weekday], th: WEEKDAYS.th[weekday] };
}

/** Why a tool result is a failure, or null. Results are JSON; `error` or `ok: false` marks a failure. */
export function toolFailure(result: string): string | null {
  let value: unknown;
  try { value = JSON.parse(result); } catch { return `not a JSON result: ${result.slice(0, 160)}`; }
  if (!value || typeof value !== "object") return `not a result object: ${result.slice(0, 160)}`;
  const { error, ok } = value as { error?: unknown; ok?: unknown };
  return error || ok === false ? String(error ?? "ok: false").slice(0, 160) : null;
}

/** The guest got the app's plain sentence instead of the AI's answer: a failed turn, also when that sentence happens to pass the checks. */
export const refusedAnswer = ({ model, refused }: { model: string; refused: string | null }): string | null =>
  model === "tool_fallback" || refused ? `the app refused the answer (${refused ?? "no reason given"})` : null;

/** "Checks: 2 answers written again (booking_claim 2), 1 refused (offer_claim 1)" */
export function checksLine(turns: readonly Pick<TurnRecord, "refused" | "rewritten">[]): string {
  const count = (key: "refused" | "rewritten") => {
    const names = turns.flatMap((turn) => turn[key] ?? []);
    const each = [...new Set(names)].map((name) => `${name} ${names.filter((other) => other === name).length}`).join(", ");
    return { total: names.length, each: each && ` (${each})` };
  };
  const again = count("rewritten"), refused = count("refused");
  return `Checks: ${again.total} answers written again${again.each}, ${refused.total} refused${refused.each}`;
}

/** Points the guest to a person: the host, the team, or the host's WhatsApp. */
export const HOST_CONTACT = /host|staff|team|contact|whatsapp|เจ้าหน้าที่|เจ้าของ|โฮสต์|ทีมงาน|พนักงาน|ติดต่อ|담당자|문의|호스트|직원/i;

/** Nearest-rank percentile; null when there is nothing to rank. */
export function percentile(values: readonly number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

/** One guest turn. A turn that never got a reply has null timings and counts as failed. */
export type TurnRecord = {
  scenario: string; run: number; type: string; passed: boolean; ms: number | null; rounds: number | null; tools: number | null;
  /** What failed, and answers of the model that were cut off, refused or never came. */
  why?: string[];
  /** The check that put the app's own sentence in place of the AI's answer, or after which the AI wrote its answer again. */
  refused?: string; rewritten?: string;
} & Partial<CaseSpend>;
/** Results from before the model options have no model, limit or cost; `compare` still reads them. */
export type EvalReport = {
  createdAt: string; label?: string; runs: number; filter?: string; model?: string; maxUsd?: number; spentUsd?: number; stopped?: string | null; turns: TurnRecord[];
};
export type TypeSummary = { type: string; turns: number; accuracy: number; p50: number | null; p95: number | null; rounds: number | null; tools: number | null };

const average = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const known = (values: Array<number | null>) => values.filter((value): value is number => value !== null);

/** One row per question type; times are never mixed across types. */
export function summarize(turns: readonly TurnRecord[]): TypeSummary[] {
  return [...new Set(turns.map((turn) => turn.type))].sort().map((type) => {
    const rows = turns.filter((turn) => turn.type === type);
    const times = known(rows.map((row) => row.ms));
    return {
      type,
      turns: rows.length,
      accuracy: rows.filter((row) => row.passed).length / rows.length,
      p50: percentile(times, 50),
      p95: percentile(times, 95),
      rounds: average(known(rows.map((row) => row.rounds))),
      tools: average(known(rows.map((row) => row.tools))),
    };
  });
}

/** Slower means at least 20% and 500 ms above before, so model jitter is not flagged. */
const SLOWER_RATIO = 1.2;
const SLOWER_MS = 500;

export type ComparisonRow = { type: string; before?: TypeSummary; after?: TypeSummary; flags: Array<"slower" | "less accurate" | "not measured"> };

export function compareReports(before: readonly TurnRecord[], after: readonly TurnRecord[]): ComparisonRow[] {
  const a = new Map(summarize(before).map((row) => [row.type, row]));
  const b = new Map(summarize(after).map((row) => [row.type, row]));
  const slower = (old: number | null, next: number | null) => old !== null && next !== null && next > old * SLOWER_RATIO && next - old >= SLOWER_MS;
  return [...new Set([...a.keys(), ...b.keys()])].sort().map((type) => {
    const old = a.get(type);
    const next = b.get(type);
    const flags: ComparisonRow["flags"] = [];
    if (old && !next) flags.push("not measured");
    if (old && next) {
      if (slower(old.p50, next.p50) || slower(old.p95, next.p95)) flags.push("slower");
      if (next.accuracy < old.accuracy) flags.push("less accurate");
    }
    return { type, ...(old ? { before: old } : {}), ...(next ? { after: next } : {}), flags };
  });
}

const seconds = (ms: number | null | undefined) => ms === null || ms === undefined ? "—" : `${(ms / 1000).toFixed(1)}s`;
const count = (value: number | null | undefined) => value === null || value === undefined ? "—" : value.toFixed(1);
const percent = (value: number | undefined) => value === undefined ? "—" : `${Math.round(value * 100)}%`;

export function formatSummary(rows: readonly TypeSummary[]): string {
  return [
    "type | turns | accuracy | p50 | p95 | AI rounds | tools",
    ...rows.map((row) => `${row.type} | ${row.turns} | ${percent(row.accuracy)} | ${seconds(row.p50)} | ${seconds(row.p95)} | ${count(row.rounds)} | ${count(row.tools)}`),
  ].join("\n");
}

export function formatComparison(rows: readonly ComparisonRow[]): string {
  return [
    "type | accuracy | p50 | p95 | AI rounds | tools | flags  (before → after)",
    ...rows.map(({ type, before, after, flags }) => [
      type,
      `${percent(before?.accuracy)} → ${percent(after?.accuracy)}`,
      `${seconds(before?.p50)} → ${seconds(after?.p50)}`,
      `${seconds(before?.p95)} → ${seconds(after?.p95)}`,
      `${count(before?.rounds)} → ${count(after?.rounds)}`,
      `${count(before?.tools)} → ${count(after?.tools)}`,
      flags.join(", ").toUpperCase(),
    ].join(" | ")),
  ].join("\n");
}
