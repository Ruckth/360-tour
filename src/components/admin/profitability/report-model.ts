import type { AppHref } from "@/platform/href";
import type { FunctionArgs, FunctionReturnType } from 'convex/server';
import { api } from 'convex/_generated/api';
import { formatMoney } from '@/shared/format';
export const path = '/admin/marketing/profitability' satisfies AppHref;
export const endpoint = api.marketing.profitability.report;
export type Report = FunctionReturnType<typeof endpoint>;
export type Request = FunctionArgs<typeof endpoint>;
export const money = (n: number | null) => (n === null ? 'Unavailable' : formatMoney(n));
export const box = 'rounded-xl border border-border bg-card';
export type Href = (detail: boolean, updates: Record<string, string | null>) => AppHref;

/**
 * The month Finance inputs opens on: the latest month without confirmed accounts that has ended
 * (this month's accounts can't be complete yet), or null to open on the cost schedule.
 */
export function financeEntryMonth(missingMonths: readonly string[] | undefined, thisMonth: string): string | null {
  return (missingMonths ?? []).filter((month) => month < thisMonth).sort().at(-1) ?? null;
}
