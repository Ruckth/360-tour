import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useDebounced } from "@/components/admin/admin-bulk";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCardFormat } from "@/lib/ask-ai/card-format";
import { cn } from "@/lib/utils";
import { Field, PickerSelect, PillChoice, initialArgs, requestText, stringArg, useOptional } from "./marketing-fields";
import type { TaskFormProps } from "./task-forms";

/*
 * The three stock tasks' forms: a branch, one item of it, and the number. Each needs the stock role its screen needs
 * at that branch, which the form says up front; the server checks it again when it prepares the card.
 */

type BranchId = Id<"branches">;

/** A whole number of units, at least `min`, or null. */
function unitsOf(value: string, min: number): number | null {
  const units = Number(value.trim());
  return value.trim() !== "" && Number.isSafeInteger(units) && units >= min ? units : null;
}

/** The branch, item and role every stock form starts with. */
function useStockForm(initial: unknown, role: "requester" | "lead") {
  const start = useMemo(() => initialArgs(initial), [initial]);
  const { branches, current } = useAdminBranch();
  const active = branches.filter((branch) => branch.state === "active");
  const [branch, setBranch] = useState<string>(stringArg(start, "branch_id") || (current?.id ?? ""));
  const [item, setItem] = useState(stringArg(start, "variant_id"));
  const branchId = active.find((option) => option.id === branch)?.id;
  const access = useQuery(api.commerce.stock.access, branchId ? { branchId } : "skip");
  const refused = access !== undefined && !access[role];
  return { start, active, branchId, setBranch: (next: string) => { setBranch(next); setItem(""); }, item: branchId ? item : "", setItem, access, refused };
}

type Form = ReturnType<typeof useStockForm>;

/** Reports the request only when it changes, and none while the role is missing or still loading. */
function useReport(form: Form, request: Record<string, unknown> | null, onChange: TaskFormProps["onChange"]) {
  const text = requestText(form.access && !form.refused && form.branchId && form.item && request
    ? { branch_id: form.branchId, variant_id: form.item, ...request }
    : null);
  useEffect(() => {
    onChange(text === null ? null : (JSON.parse(text) as unknown));
  }, [text, onChange]);
}

function BranchAndItem({ form, role, branchLabel }: { form: Form; role: "requester" | "lead"; branchLabel: string }) {
  const { t } = useCardFormat();
  const id = useId();
  return (
    <>
      <Field id={id} label={branchLabel}>
        <PickerSelect
          id={id}
          value={form.branchId ?? ""}
          onChange={form.setBranch}
          options={form.active.map((branch) => ({ value: branch.id, label: branch.name }))}
          placeholder={t("forms.stock.chooseBranch")}
        />
      </Field>
      {form.refused ? <p role="status" className="text-sm text-destructive">{t(`forms.stock.needs.${role}`)}</p> : null}
      {form.branchId && !form.refused ? <ItemField key={form.branchId} branchId={form.branchId} value={form.item} onChange={form.setItem} /> : null}
    </>
  );
}

/** One stock item of the branch: search by name or SKU, then tap it. */
function ItemField({ branchId, value, onChange }: { branchId: BranchId; value: string; onChange: (variantId: string) => void }) {
  const { t } = useCardFormat();
  const id = useId();
  const [search, setSearch] = useState("");
  const text = useDebounced(search.trim(), 300);
  const found = useQuery(api.commerce.stockSearch.items, !value && text.length >= 2 ? { branchId, search: text.slice(0, 100) } : "skip");
  const chosen = useQuery(api.commerce.stock.selectedBalances, value ? { branchId, variantIds: [value] } : "skip");
  // Picking or changing the item removes the control that had the focus, which the dialog would then take: hand it
  // to what replaced it.
  const changeButton = useRef<HTMLButtonElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    (value ? changeButton : searchBox).current?.focus();
  }, [value]);
  const choose = (next: string) => {
    moved.current = true;
    onChange(next);
  };
  if (value) {
    const row = chosen?.[0];
    // The list leaves out an archived item: it answered, without this one.
    const gone = chosen !== undefined && !row;
    return (
      <div className="grid min-w-0 gap-1.5">
        <p className="text-sm font-medium">{t("rows.stockItem")}</p>
        <div className="flex min-w-0 items-center gap-2 rounded-md border px-3 py-1">
          <p role="status" className={cn("min-w-0 flex-1 text-sm [overflow-wrap:anywhere]", gone && "text-destructive")}>
            {row ? `${row.productName} · ${row.label} · ${t("forms.stock.onHand", { count: row.onHand })}` : t(gone ? "reasons.ITEM_NOT_AVAILABLE" : "forms.marketing.loading")}
          </p>
          <Button ref={changeButton} type="button" variant="ghost" className="min-h-11 shrink-0" onClick={() => choose("")}>{t("forms.stock.change")}</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="grid min-w-0 gap-2">
      <Field id={id} label={t("rows.stockItem")}>
        <Input ref={searchBox} id={id} type="search" value={search} onChange={(event) => setSearch(event.target.value)} maxLength={100} autoComplete="off" placeholder={t("forms.stock.searchPlaceholder")} className="h-11" />
      </Field>
      {found?.length === 0 && text === search.trim() ? <p role="status" className="text-sm text-muted-foreground">{t("forms.stock.none")}</p> : null}
      {found?.length ? (
        <PillChoice
          name={`${id}-item`}
          legend={t("forms.stock.pick")}
          value={null}
          onChange={choose}
          options={found.map((item) => ({ value: item.variantId as string, label: `${item.productName} · ${item.label}` }))}
        />
      ) : null}
    </div>
  );
}

/** The number of units, on a numeric keypad. */
function UnitsField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <Field id={id} label={label}>
      <Input id={id} value={value} onChange={(event) => onChange(event.target.value)} inputMode="numeric" autoComplete="off" className="h-11" />
    </Field>
  );
}

function NoteField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useCardFormat();
  const optional = useOptional();
  const id = useId();
  return (
    <Field id={id} label={optional(t("rows.requestNote"))}>
      <Input id={id} value={value} onChange={(event) => onChange(event.target.value)} maxLength={500} autoComplete="off" className="h-11" />
    </Field>
  );
}

const quantityText = (start: Record<string, unknown>) => (typeof start.quantity === "number" ? String(start.quantity) : "");

export function RequestStockForm({ initial, onChange }: TaskFormProps) {
  const { t } = useCardFormat();
  const optional = useOptional();
  const form = useStockForm(initial, "requester");
  const [quantity, setQuantity] = useState(quantityText(form.start));
  const [needBy, setNeedBy] = useState(stringArg(form.start, "need_by"));
  const [note, setNote] = useState(stringArg(form.start, "note"));
  const needById = useId();
  const units = unitsOf(quantity, 1);
  useReport(form, units === null ? null : { quantity: units, ...(needBy ? { need_by: needBy } : {}), ...(note.trim() ? { note: note.trim() } : {}) }, onChange);
  return (
    <div className="grid gap-4">
      <BranchAndItem form={form} role="requester" branchLabel={t("rows.stockBranch")} />
      <UnitsField label={t("rows.requestedUnits")} value={quantity} onChange={setQuantity} />
      <Field id={needById} label={optional(t("rows.needBy"))}>
        <Input id={needById} type="date" value={needBy} onChange={(event) => setNeedBy(event.target.value)} className="h-11" />
      </Field>
      <NoteField value={note} onChange={setNote} />
    </div>
  );
}

export function SetReorderPointForm({ initial, onChange }: TaskFormProps) {
  const { t } = useCardFormat();
  const form = useStockForm(initial, "lead");
  const [quantity, setQuantity] = useState(quantityText(form.start));
  const units = unitsOf(quantity, 0);
  useReport(form, units === null ? null : { quantity: units }, onChange);
  return (
    <div className="grid gap-4">
      <BranchAndItem form={form} role="lead" branchLabel={t("rows.stockBranch")} />
      <UnitsField label={t("rows.reorderPoint")} value={quantity} onChange={setQuantity} />
    </div>
  );
}

export function DraftTransferForm({ initial, onChange }: TaskFormProps) {
  const { t } = useCardFormat();
  const form = useStockForm(initial, "requester");
  const [destination, setDestination] = useState(stringArg(form.start, "destination_id"));
  const [quantity, setQuantity] = useState(quantityText(form.start));
  const [note, setNote] = useState(stringArg(form.start, "note"));
  const id = useId();
  // The Transfers screen's own destinations: this person's other active branches.
  const destinations = form.active.filter((branch) => branch.id !== form.branchId);
  const chosen = destinations.find((branch) => branch.id === destination)?.id ?? (destinations.length === 1 ? destinations[0].id : undefined);
  const units = unitsOf(quantity, 1);
  useReport(form, units === null || !chosen ? null : { destination_id: chosen, quantity: units, ...(note.trim() ? { note: note.trim() } : {}) }, onChange);
  return (
    <div className="grid gap-4">
      <BranchAndItem form={form} role="requester" branchLabel={t("rows.transferFrom")} />
      <Field id={id} label={t("rows.transferTo")}>
        <PickerSelect id={id} value={chosen ?? ""} onChange={setDestination} options={destinations.map((branch) => ({ value: branch.id, label: branch.name }))} placeholder={t("forms.stock.chooseBranch")} />
      </Field>
      <UnitsField label={t("rows.transferUnits")} value={quantity} onChange={setQuantity} />
      <NoteField value={note} onChange={setNote} />
    </div>
  );
}
