import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { staffDate } from "@/shared/format/dates";

export type FoundLot = FunctionReturnType<typeof api.commerce.stockLots.findByCode>["lots"][number];

/** For a person holding a box: finds its lot at this branch without choosing the item first. */
export function LotFind({ branchId, onPick }: { branchId: Id<"branches">; onPick: (lot: FoundLot) => void }) {
  const t = useTranslations("Commerce.stock.lots.find");
  const expiry = useTranslations("Commerce.stock.lots.expiry");
  const id = useId();
  const [code, setCode] = useState("");
  const typed = code.trim();
  const found = useQuery(api.commerce.stockLots.findByCode, typed ? { branchId, code: typed } : "skip");
  return (
    <Card className="grid gap-2 px-3 py-2">
      <Label htmlFor={id}>{t("label")}</Label>
      <Input id={id} className="pointer-coarse:min-h-11" value={code} maxLength={80} autoComplete="off" autoCapitalize="none" spellCheck={false}
        onChange={(event) => setCode(event.target.value)} />
      {!typed ? null : found === undefined ? <SkeletonRows label={t("label")} rows={1} /> : found.lots.length === 0 ? (
        // Not all matches were read when `more`, so this branch may well have one.
        <p role="status" className="text-sm text-muted-foreground">{found.more ? t("tooMany", { code: typed }) : t("none", { code: typed })}</p>
      ) : (
        <ul className="divide-y divide-border">
          {found.lots.map((lot) => (
            <li key={lot.lotId}>
              <button type="button" className="grid min-h-11 w-full gap-0.5 py-2 text-left text-sm hover:bg-muted/50"
                onClick={() => { setCode(""); onPick(lot); }}>
                <span className="break-all font-mono font-medium">{lot.code}</span>
                <span className="break-words">{[lot.productName, lot.label].filter(Boolean).join(" · ")}</span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {expiry(lot.expired ? "expiredOn" : "expiresOn", { date: staffDate(lot.expiresAt) })} · {expiry("onHand", { count: lot.onHand })}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {found?.more && found.lots.length ? <p className="text-xs text-muted-foreground">{t("more")}</p> : null}
    </Card>
  );
}
