import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { formatDate } from "@/shared/format/dates";
import { formatMoney } from "@/shared/format/money";

type View = FunctionReturnType<typeof api.marketing.statements.run>;
export type PayoutRun = NonNullable<View["run"]>;
export type PayoutRow = PayoutRun["rows"][number];

export const money = (satang: number) => formatMoney(satang, "THB", { decimals: "always" });
export const whole = (satang: number) => formatMoney(satang, "THB");
export const monthName = (iso: string) => formatDate(iso, { style: "monthYear" }).split(" ")[0] ?? iso;
