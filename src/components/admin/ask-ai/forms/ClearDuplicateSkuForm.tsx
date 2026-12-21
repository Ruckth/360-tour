import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { MAX_SKU_CLEAR, skuVariantName } from "convex/shared/commerce/skuRepair";
import { Search } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { useCardFormat } from "@/lib/ask-ai/card-format";
import { cn } from "@/lib/utils";
import type { TaskFormProps } from "./task-forms";

type Lookup = FunctionReturnType<typeof api.concierge.staffTasks.tasks.clearDuplicateSku.findConflicts>;
type Conflict = Lookup["conflicts"][number];
type ConflictVariant = Conflict["variants"][number];

const SEARCH_DELAY_MS = 300;

/** The card's own request, when the form opens to edit one: the shared SKU and the variant that keeps it. */
function initialRequest(initial: unknown): { sku: string; keep: string } | null {
  if (initial === null || typeof initial !== "object") return null;
  const { sku, keep_variant_id: keep } = initial as Record<string, unknown>;
  return typeof sku === "string" && typeof keep === "string" ? { sku, keep } : null;
}

/**
 * Clear a duplicate SKU: search a SKU (or a product name), then pick the variant that keeps it. The others lose the
 * SKU, at most five per card. The card it prepares lists each variant, and its Undo puts the SKUs back.
 */
export function ClearDuplicateSkuForm({ initial, onChange }: TaskFormProps) {
  const { t } = useCardFormat();
  const start = useMemo(() => initialRequest(initial), [initial]);
  const [term, setTerm] = useState(start?.sku ?? "");
  const [search, setSearch] = useState(start?.sku.trim() ?? "");
  const [keep, setKeep] = useState<string | null>(start?.keep ?? null);
  const inputId = useId();

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(term.trim()), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [term]);

  const found = useQuery(api.concierge.staffTasks.tasks.clearDuplicateSku.findConflicts, search ? { search } : "skip");
  // Only an active variant keeps the SKU (the server refuses an archived one too).
  const chosen = found?.conflicts.find((conflict) => conflict.variants.some((row) => row.variantId === keep && !row.archived));

  // The request as text, so a fresh copy of the same lookup result reports nothing new.
  const request = chosen && keep
    ? JSON.stringify({ sku: chosen.sku, keep_variant_id: keep, clear_variant_ids: chosen.variants.filter((row) => row.variantId !== keep).slice(0, MAX_SKU_CLEAR).map((row) => row.variantId) })
    : null;
  useEffect(() => {
    onChange(request === null ? null : (JSON.parse(request) as unknown));
  }, [request, onChange]);

  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor={inputId}>{t("forms.duplicateSku.searchLabel")}</Label>
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            id={inputId}
            type="search"
            value={term}
            autoComplete="off"
            spellCheck={false}
            maxLength={100}
            placeholder={t("forms.duplicateSku.searchPlaceholder")}
            className="h-11 ps-9"
            onChange={(event) => { setTerm(event.target.value); setKeep(null); }}
          />
        </div>
        <p className="text-xs text-muted-foreground">{t("forms.duplicateSku.searchHint")}</p>
      </div>
      <Results search={search} found={found} keep={keep} onKeep={setKeep} />
    </div>
  );
}

function Results({ search, found, keep, onKeep }: {
  search: string; found: Lookup | undefined; keep: string | null; onKeep: (variantId: string) => void;
}) {
  const { t } = useCardFormat();
  if (!search) return null;
  if (found === undefined) {
    return <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner aria-hidden className="size-4" />{t("forms.duplicateSku.searching")}</p>;
  }
  // Imported variants still wait for the search backfill: a duplicate could hide among them, so no list yet.
  if (!found.ready) return <p role="status" className="text-sm text-muted-foreground">{t("reasons.PRODUCT_SEARCH_NOT_READY")}</p>;
  const { conflicts } = found;
  if (conflicts.length === 0) return <p role="status" className="text-sm text-muted-foreground">{t("forms.duplicateSku.none")}</p>;
  return (
    <div className="grid gap-4">
      {conflicts.map((conflict) => <ConflictGroup key={conflict.sku} conflict={conflict} keep={keep} onKeep={onKeep} />)}
    </div>
  );
}

function ConflictGroup({ conflict, keep, onKeep }: { conflict: Conflict; keep: string | null; onKeep: (variantId: string) => void }) {
  const { t } = useCardFormat();
  const name = useId();
  const mine = conflict.variants.some((row) => row.variantId === keep && !row.archived);
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="mb-1 grid gap-0.5 text-sm">
        <span className="font-semibold">{t("forms.duplicateSku.pickKeep")}</span>
        <span className="text-muted-foreground [overflow-wrap:anywhere]">
          {conflict.more
            ? t("forms.duplicateSku.sharedMany", { code: conflict.sku, count: conflict.variants.length })
            : t("forms.duplicateSku.shared", { code: conflict.sku, count: conflict.variants.length })}
        </span>
      </legend>
      {conflict.variants.map((row) => {
        const checked = row.variantId === keep && !row.archived;
        return <VariantChoice key={row.variantId} row={row} group={name} checked={checked} cleared={mine && !checked} onKeep={onKeep} />;
      })}
      {conflict.more ? (
        <p className="text-xs text-muted-foreground">{t("forms.duplicateSku.more", { max: MAX_SKU_CLEAR })}</p>
      ) : null}
    </fieldset>
  );
}

/**
 * One variant of a shared SKU: a radio to make it the one that keeps the SKU, and what happens to it. An archived
 * variant's radio is off, with the reason under it.
 */
function VariantChoice({ row, group, checked, cleared, onKeep }: {
  row: ConflictVariant; group: string; checked: boolean; cleared: boolean; onKeep: (variantId: string) => void;
}) {
  const { t } = useCardFormat();
  const hintId = `${group}-${row.variantId}-archived`;
  return (
    <label
      className={cn(
        "flex min-h-11 items-start gap-3 rounded-lg border border-border bg-background p-3 transition has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
        row.archived ? "cursor-not-allowed bg-muted/30" : "cursor-pointer hover:bg-muted/40",
        checked && "border-primary bg-primary/5",
      )}
    >
      <input
        type="radio"
        name={group}
        value={row.variantId}
        checked={checked}
        disabled={row.archived}
        aria-describedby={row.archived ? hintId : undefined}
        onChange={() => onKeep(row.variantId)}
        className="mt-0.5 size-4 shrink-0 accent-primary disabled:opacity-50"
      />
      <span className="grid min-w-0 flex-1 gap-1">
        <span className="text-sm font-medium [overflow-wrap:anywhere]">{skuVariantName(row.productName, row.variantLabel)}</span>
        <span className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{row.sku}</span>
        {checked || cleared || row.archived ? (
          <span className="flex flex-wrap gap-1.5">
            {checked ? <StatusBadge tone="success" label={t("forms.duplicateSku.keeps")} /> : null}
            {cleared ? <StatusBadge tone="neutral" label={t("forms.duplicateSku.clears")} /> : null}
            {row.archived ? <StatusBadge tone="neutral" label={t("forms.duplicateSku.archived")} /> : null}
          </span>
        ) : null}
        {row.archived ? <span id={hintId} className="text-xs text-muted-foreground">{t("forms.duplicateSku.archivedCannotKeep")}</span> : null}
      </span>
    </label>
  );
}
