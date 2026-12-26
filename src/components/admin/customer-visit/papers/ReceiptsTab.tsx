import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { INVOICE_DAYS_MAX, PAPER_NOTE_MAX, paperTotalsOf, type PaperLine } from "convex/shared/papers";
import { useId, useState } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { BranchProfileDialog } from "@/components/admin/branch/BranchProfileDialog";
import { useStaffAccess } from "@/components/admin/staff-access";
import { PaperDocument, type PaperContent } from "@/components/receipt/PaperDocument";
import { PAPER_TITLES, taxIdLine } from "@/components/receipt/paper-words";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Textarea } from "@/components/ui/textarea";
import { Toast, useToast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { DISCARD_CHANGES, hasDirtyUnsavedGuard, useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { errorText } from "@/shared/format/errors";
import { useOperationKey } from "../use-operation-key";
import { Field, LanguagePicker } from "./MakePaper";
import PaperView from "./PaperView";
import { lockedWhile } from "../locked";

type Branch = FunctionReturnType<typeof api.pos.taxDocuments.settings>[number];

/** Settings › Receipts: what stands on this resort's papers and how they print. Papers already made keep their words. */
export default function ReceiptsTab() {
  const branches = useQuery(api.pos.taxDocuments.settings, {});
  const [picked, setPicked] = useState<string | null>(null);
  const toast = useToast(), confirm = useConfirm();
  const pick = async (id: string) => { if (!hasDirtyUnsavedGuard() || await confirm(DISCARD_CHANGES)) setPicked(id); };
  if (!branches) return <SkeletonRows label="Loading receipt settings" rows={6} />;
  const branch = branches.find((row) => row.branchId === picked) ?? branches[0];
  if (!branch) return <p className="text-sm text-muted-foreground">There is no branch to set up yet.</p>;
  return (
    <section aria-label="Receipts" className="grid gap-5">
      {branches.length > 1 ? <div className="max-w-sm"><SelectField aria-label="Branch" value={branch.branchId} onValueChange={(id) => void pick(id)} options={branches.map((row) => ({ value: row.branchId, label: row.name }))} /></div> : null}
      {/* Someone else's save starts the form again, unless something is typed here: then saving says it changed. */}
      <BranchForm key={branch.branchId} branch={branch} say={toast.show} />
      <Toast {...toast} />
    </section>
  );
}

type Missing = Branch["attention"][number];
function missingWords({ kind, number, waits }: Missing): string {
  if (kind === "payer") return `Tax invoice ${number ?? ""}: someone else is named as the payer now. Open it and make it again for that person.`;
  if (kind === "copy") return `The copy of ${number ? `receipt ${number}` : "a receipt"} is missing. It is tried again every night.`;
  return waits ? `The credit note for a refund on ${number ?? "a sale"} was cancelled. Open the refund to make a new one, or say that none is needed.` : `The credit note for a refund on ${number ?? "a sale"} is missing. It is tried again every night.`;
}
/** Papers that are missing or wait for someone. Nothing is shown when all is well. */
function Attention({ rows }: { rows: Missing[] }) {
  const [shown, setShown] = useState<Missing["paper"]>(null);
  return (
    <>
      {rows.length ? (
        <Alert variant="warning" role="status">
          <p className="font-medium">{rows.length === 1 ? "1 paper needs attention" : `${rows.length} papers need attention`}</p>
          <ul className="mt-1 grid gap-2 text-sm">{rows.map((row, index) => (
            <li key={index} className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">{missingWords(row)}</span>
              {row.paper ? <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => setShown(row.paper)}>Open</Button> : null}
            </li>
          ))}</ul>
        </Alert>
      ) : null}
      {/* Stays open when its row goes, so what was just made is still there to print. */}
      {shown ? <PaperView customerId={null} paper={shown} onClose={() => setShown(null)} /> : null}
    </>
  );
}

const draftOf = (branch: Branch) => ({ size: branch.size, language: branch.language, invoiceDays: String(branch.invoiceDays), footer: branch.footer, payNote: branch.payNote });
function BranchForm({ branch, say }: { branch: Branch; say: (message: string) => void }) {
  const ids = useId(), key = useOperationKey(), save = useMutation(api.pos.taxDocuments.saveSettings), { manageTeam } = useStaffAccess().capabilities;
  const [edit, setEdit] = useState<{ revision: number; draft: ReturnType<typeof draftOf> } | null>(null);
  const [company, setCompany] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const saved = draftOf(branch), draft = edit?.draft ?? saved, dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const set = (patch: Partial<typeof draft>) => setEdit({ revision: edit?.revision ?? branch.revision, draft: { ...draft, ...patch } });
  useUnsavedGuard(dirty);

  async function submit() {
    const invoiceDays = Number(draft.invoiceDays);
    if (!draft.invoiceDays.trim() || !Number.isInteger(invoiceDays) || invoiceDays < 0 || invoiceDays > INVOICE_DAYS_MAX) return setError(`Choose 0 to ${INVOICE_DAYS_MAX} days.`);
    const sent = { branchId: branch.branchId, expectedRevision: edit?.revision ?? branch.revision, size: draft.size, language: draft.language, invoiceDays, footer: draft.footer, payNote: draft.payNote };
    setBusy(true);
    setError("");
    try {
      await save({ ...sent, operationKey: key(sent) });
      setEdit(null);
      say("Receipt settings saved.");
    } catch (failure) {
      setError(errorText(failure, "The settings were not saved. Try again."));
    }
    setBusy(false);
  }
  const { seller } = branch;
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="grid min-w-0 gap-6">
        <Attention rows={branch.attention} />
        <section aria-labelledby={`${ids}-company`} className="grid gap-2 rounded-xl border border-border bg-card p-4 text-sm sm:p-5">
          <h3 id={`${ids}-company`} className="text-base font-semibold">Company on the papers</h3>
          <p className="font-medium [overflow-wrap:anywhere]">{seller.legalName}</p>
          <p className="whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">{seller.address}</p>
          <p className="text-muted-foreground">{taxIdLine(seller)}</p>
          {branch.taxOn && branch.problem ? <Alert variant="warning" role="status">Tax invoices can’t be made yet. {manageTeam ? "Add the real company name, address and 13-digit tax ID." : "Ask the owner to add the real company name, address and 13-digit tax ID."}</Alert> : null}
          {manageTeam ? <Button type="button" variant="outline" className="mt-1 justify-self-start" onClick={() => setCompany(true)}>Edit company details</Button> : branch.taxOn && branch.problem ? null : <p className="text-muted-foreground">Only the owner can change these.</p>}
          {company ? <CompanyDialog branch={branch} onClose={() => setCompany(false)} onSaved={say} /> : null}
        </section>
        <form {...lockedWhile(busy)} className="grid gap-5 rounded-xl border border-border bg-card p-4 sm:p-5" onSubmit={(event) => { event.preventDefault(); if (!busy && dirty) void submit(); }}>
          <div className="grid gap-2">
            <p id={`${ids}-size`} className="text-sm font-medium">{branch.taxOn ? "Paper for receipts and tax papers" : "Paper for receipts"}</p>
            <ToggleGroup variant="segmented" sizing="fit" value={draft.size} onValueChange={(size) => set({ size })} aria-labelledby={`${ids}-size`}><ToggleGroupItem value="a4">A4</ToggleGroupItem><ToggleGroupItem value="80">80 mm</ToggleGroupItem><ToggleGroupItem value="58">58 mm</ToggleGroupItem></ToggleGroup>
          </div>
          <LanguagePicker value={draft.language} onChange={(language) => set({ language })} />
          {branch.taxOn ? <Field id={`${ids}-days`} label="Days to pay an invoice"><Input id={`${ids}-days`} className="max-w-32" inputMode="numeric" maxLength={3} value={draft.invoiceDays} onChange={(event) => set({ invoiceDays: event.target.value })} /></Field> : null}
          {branch.taxOn ? <Field id={`${ids}-pay`} label="How to pay an invoice" hint="Printed on invoices. For example the bank, account name and account number."><Textarea id={`${ids}-pay`} rows={3} maxLength={PAPER_NOTE_MAX} value={draft.payNote} onChange={(event) => set({ payNote: event.target.value })} /></Field> : null}
          <Field id={`${ids}-footer`} label="Words at the bottom" hint="Printed on every new paper."><Textarea id={`${ids}-footer`} rows={2} maxLength={PAPER_NOTE_MAX} value={draft.footer} onChange={(event) => set({ footer: event.target.value })} /></Field>
          {error ? <Alert variant="destructive">{error}</Alert> : null}
          <div className="flex flex-wrap gap-2"><Button type="submit" disabled={busy || !dirty}>{busy ? "Saving…" : "Save"}</Button>{dirty ? <Button type="button" variant="outline" disabled={busy} onClick={() => { setEdit(null); setError(""); }}>Undo changes</Button> : null}</div>
        </form>
        {branch.taxOn ? (
          <section aria-labelledby={`${ids}-next`} className="grid gap-2 rounded-xl border border-border bg-card p-4 text-sm sm:p-5">
            <h3 id={`${ids}-next`} className="text-base font-semibold">Next numbers</h3>
            <dl className="grid gap-1.5">{branch.next.map((row) => <div key={row.kind} className="flex flex-wrap justify-between gap-x-4"><dt>{PAPER_TITLES[row.kind][0]}</dt><dd className="tabular-nums text-muted-foreground">{row.number}</dd></div>)}</dl>
            <p className="text-xs text-muted-foreground">Numbers count up by themselves and start again each year. They can’t be changed.</p>
          </section>
        ) : null}
      </div>
      <section aria-labelledby={`${ids}-sample`} className="grid min-w-0 gap-2 lg:sticky lg:top-4">
        <h3 id={`${ids}-sample`} className="text-base font-semibold">Sample receipt</h3>
        <div className="rounded-lg border border-border bg-muted p-2 sm:p-4"><PaperDocument paper={sample(branch, draft)} size={draft.size} mark={null} /></div>
      </section>
    </div>
  );
}

/** The branch's own profile dialog; its list is read only once it is asked for. */
function CompanyDialog({ branch, onClose, onSaved }: { branch: Branch; onClose: () => void; onSaved: (message: string) => void }) {
  const rows = useQuery(api.branches.branches.list, {}), row = rows?.find((one) => one._id === branch.branchId);
  return row ? <BranchProfileDialog open branch={row} onOpenChange={(open) => { if (!open) onClose(); }} onSaved={onSaved} /> : null;
}

const SAMPLE_LINES: PaperLine[] = [
  { name: "Thai massage, 90 min", qty: 1, unitPrice: 180_000, amount: 180_000, vatProfile: "standard", vatBase: 180_000 },
  { name: "Massage oil, 100 ml", qty: 2, unitPrice: 45_000, amount: 90_000, vatProfile: "standard", vatBase: 90_000 },
];
function sample(branch: Branch, draft: ReturnType<typeof draftOf>): PaperContent {
  const totals = paperTotalsOf(SAMPLE_LINES);
  return {
    kind: "receipt", number: "R-000123", status: "issued", at: Date.now(), by: null, dueDate: null, currency: "THB", language: draft.language, seller: branch.seller, buyer: { name: "Sample customer" },
    lines: SAMPLE_LINES, totals, tenders: [{ method: "card", amount: totals.total }], paidAt: null, replacesNumber: null, receiptNumber: null, fromRecord: null, billState: null, correction: null, refunded: 0, left: null, reason: null, payNote: null, footer: draft.footer.trim() || null,
  };
}
