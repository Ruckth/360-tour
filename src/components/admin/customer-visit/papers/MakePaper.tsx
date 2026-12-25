import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { addDays } from "convex/shared/dates";
import { cleanBuyer, INVOICE_DAYS_MAX, PAPER_REASON_MAX, type PaperBuyer, validTaxId } from "convex/shared/papers";
import { resortTodayIso } from "convex/shared/time";
import { Pencil, Plus } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { isHeadOffice, paperMoney, paperTaxId, type PaperLanguage } from "@/components/receipt/paper-words";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ReasonField } from "@/components/ui/reason-field";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { errorText } from "@/shared/format/errors";
import { useOperationKey } from "../use-operation-key";

export type Company = FunctionReturnType<typeof api.pos.customerCompanies.list>[number];
type Source = FunctionReturnType<typeof api.pos.taxDocuments.get>["paper"]["source"];
export type PaperTask =
  | { kind: "taxInvoice"; snapshotId: Id<"receiptSnapshots"> }
  /** An invoice for an unpaid order, visit or stay; `revision` is the one the page is showing. */
  | { kind: "invoice"; source: NonNullable<Source>; revision: number }
  | { kind: "replace"; documentId: Id<"taxDocuments">; revision: number; language: PaperLanguage; /** The sale has another payer now: `customerId` is that person. */ newPayer: boolean };
export type MadePaper = { documentId: Id<"taxDocuments">; documentNumber: string };

const FIX_REASONS = ["Wrong name", "Wrong address", "Wrong tax ID"] as const, PAYER_REASONS = ["Someone else paid"] as const;

/** The refunds of the payment a tax invoice is for, each with its live credit note. */
type Renews = FunctionReturnType<typeof api.pos.taxDocuments.get>["paper"]["renews"];

export { useOperationKey };

/**
 * Who a paper is made out to, and the paper: a tax invoice for a receipt, an invoice for something to pay later, or
 * a corrected one in place of a wrong one. The Money tab uses it too.
 */
export default function MakePaper({ customerId, task, person, renews, onDone, onCancel }: {
  customerId: Id<"customers">; task: PaperTask;
  /** What is known of the person, to start from. */
  person?: PaperBuyer | null; renews?: Renews; onDone: (paper: MadePaper) => void; onCancel: () => void;
}) {
  const companies = useQuery(api.pos.customerCompanies.list, { customerId });
  const defaults = useQuery(api.pos.taxDocuments.list, { customerId, limit: 1 })?.defaults;
  if (!companies || !defaults) return <SkeletonRows label="Loading details" rows={3} />;
  return <PaperForm {...{ customerId, task, person, renews, onDone, onCancel, companies }} language={task.kind === "replace" ? task.language : defaults.language} days={defaults.invoiceDays} />;
}

function PaperForm({ customerId, task, person, renews = [], onDone, onCancel, companies, language: startLanguage, days }: Parameters<typeof MakePaper>[0] & { companies: Company[]; language: PaperLanguage; days: number }) {
  const ids = useId(), key = useOperationKey();
  const issue = useMutation(api.pos.taxDocuments.issue), replace = useMutation(api.pos.taxDocuments.replace);
  const today = resortTodayIso();
  // A company the paper was made out to starts chosen; so does the last used one on a tax invoice.
  const known = task.kind === "replace" && person?.taxId ? companies.find((row) => row.taxId === person.taxId && row.branchCode === person.branchCode) : undefined;
  const [to, setTo] = useState<string>(known?.id ?? (task.kind === "taxInvoice" ? companies[0]?.id : undefined) ?? "person");
  const [editing, setEditing] = useState<Company | "new" | null>(null);
  const [own, setOwn] = useState({ name: person?.name ?? "", address: person?.address ?? "", taxId: person?.taxId ?? "" });
  const [language, setLanguage] = useState(startLanguage);
  const [dueDate, setDueDate] = useState(() => addDays(today, days));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const company = companies.find((row) => row.id === to);

  if (editing) {
    return <CompanyForm customerId={customerId} company={editing === "new" ? null : editing} onCancel={() => setEditing(null)} onSaved={(id) => { setTo(id ?? "person"); setEditing(null); }} />;
  }

  async function save() {
    // A person's tax ID keeps the branch it had.
    const buyer: PaperBuyer = { name: own.name, address: own.address, ...(own.taxId.trim() ? { taxId: own.taxId, ...(person?.branchCode ? { branchCode: person.branchCode } : {}) } : {}), ...(person?.phone ? { phone: person.phone } : {}), ...(person?.email ? { email: person.email } : {}) };
    const problem = company ? null : cleanBuyer(buyer, false);
    if (problem && "problem" in problem) return setError(problem.problem);
    if (task.kind === "replace" && !reason.trim()) return setError("Say why it is replaced.");
    const made = { buyer: company ? { companyId: company.id } : { person: buyer }, language };
    setBusy(true);
    setError("");
    try {
      onDone(task.kind === "replace"
        ? await replace({ ...made, documentId: task.documentId, expectedRevision: task.revision, reason: reason.trim(), operationKey: key([task, made, reason]) })
        : await issue({
          ...made, customerId, operationKey: key([task, made, dueDate]),
          paper: task.kind === "taxInvoice" ? { kind: "taxInvoice", snapshotId: task.snapshotId } : { kind: "invoice", source: task.source, expectedRevision: task.revision, dueDate },
        }));
    } catch (failure) {
      setError(errorText(failure, "The paper was not made. Try again."));
      setBusy(false);
    }
  }

  return (
    <form className="grid gap-5" onSubmit={(event) => { event.preventDefault(); if (!busy) void save(); }}>
      <div role="group" aria-labelledby={`${ids}-to`} className="grid gap-2">
        <p id={`${ids}-to`} className="text-sm font-medium">Made out to</p>
        <div className="flex flex-wrap gap-2">
          <Chip on={!company} onClick={() => setTo("person")}>{person?.name || "A person"}</Chip>
          {companies.map((row) => <Chip key={row.id} on={row.id === to} onClick={() => setTo(row.id)}>{row.name}</Chip>)}
          <Chip onClick={() => setEditing("new")}><Plus aria-hidden className="size-4 shrink-0" />Company</Chip>
        </div>
      </div>
      {company ? (
        <div data-testid="paper-company" className="grid gap-1 rounded-lg border border-border p-4 text-sm [overflow-wrap:anywhere]">
          <p className="font-semibold">{company.name}</p>
          <p className="whitespace-pre-line text-muted-foreground">{company.address}</p>
          <p className="text-muted-foreground">Tax ID {paperTaxId(company.taxId)}, {isHeadOffice(company.branchCode) ? "head office" : `branch ${company.branchCode}`}</p>
          <Button type="button" variant="outline" size="sm" className="mt-2 justify-self-start" onClick={() => setEditing(company)}><Pencil aria-hidden className="size-4" />Edit</Button>
        </div>
      ) : (
        <div className="grid gap-4">
          <Field id={`${ids}-name`} label="Name"><Input id={`${ids}-name`} value={own.name} autoComplete="off" onChange={(event) => setOwn({ ...own, name: event.target.value })} /></Field>
          <Field id={`${ids}-address`} label="Address"><Textarea id={`${ids}-address`} rows={3} value={own.address} onChange={(event) => setOwn({ ...own, address: event.target.value })} /></Field>
          <TaxIdField id={`${ids}-tax`} label="Tax ID (optional)" value={own.taxId} onChange={(taxId) => setOwn({ ...own, taxId })} />
        </div>
      )}
      {task.kind === "invoice" ? <Field id={`${ids}-due`} label="Pay by"><DatePicker id={`${ids}-due`} value={dueDate} min={today} max={addDays(today, INVOICE_DAYS_MAX)} onValueChange={setDueDate} className="w-full" /></Field> : null}
      <LanguagePicker value={language} onChange={setLanguage} />
      {task.kind === "replace" ? <ReasonField chipsLabel="Quick reasons" label="Why is it replaced?" value={reason} onChange={setReason} chips={task.newPayer ? PAYER_REASONS : FIX_REASONS} maxLength={PAPER_REASON_MAX} /> : null}
      {task.kind === "replace" ? <p className="text-sm text-muted-foreground">A new paper with a new number is made. This one is kept, marked as replaced. Take back a printed one.</p> : null}
      {task.kind === "taxInvoice" ? <p className="text-sm text-muted-foreground">It takes the place of the receipt. Take back a printed receipt.</p> : null}
      {renews.length ? (
        <Alert variant="warning" role="status">
          <p className="font-medium">Money was given back on this sale, so its credit notes are made again too:</p>
          <ul className="mt-1 grid list-disc gap-1 pl-5 text-sm">{renews.map((row, index) => (
            <li key={index} className="[overflow-wrap:anywhere]">{row.number ? `${row.number} is replaced by a new credit note` : "A credit note is made"} for ฿{paperMoney(row.total)}</li>
          ))}</ul>
        </Alert>
      ) : null}
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <FormButtons busy={busy} label={renews.length ? renews.length === 1 ? "Make both papers" : `Make all ${renews.length + 1} papers` : task.kind === "taxInvoice" ? "Make tax invoice" : task.kind === "invoice" ? "Make invoice" : "Make the new paper"} onCancel={onCancel} />
    </form>
  );
}

/** Add, edit or remove one company of this customer. Papers already made keep the details they have. */
export function CompanyForm({ customerId, company, onSaved, onCancel }: { customerId: Id<"customers">; company: Company | null; onSaved: (id: Id<"customerCompanies"> | null) => void; onCancel: () => void }) {
  const ids = useId(), key = useOperationKey(), save = useMutation(api.pos.customerCompanies.save);
  const [draft, setDraft] = useState({ taxId: company?.taxId ?? "", name: company?.name ?? "", address: company?.address ?? "", email: company?.email ?? "" });
  const [office, setOffice] = useState<"head" | "branch">(company && !isHeadOffice(company.branchCode) ? "branch" : "head");
  const [code, setCode] = useState(company && !isHeadOffice(company.branchCode) ? company.branchCode : "");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const set = (field: keyof typeof draft) => (event: { target: { value: string } }) => setDraft({ ...draft, [field]: event.target.value });

  async function submit(archived: boolean) {
    const sent = { name: draft.name, taxId: draft.taxId, branchCode: office === "head" ? "00000" : code, address: draft.address, ...(draft.email.trim() ? { email: draft.email } : {}) };
    const checked = cleanBuyer(sent, true);
    if (!archived && "problem" in checked) return setError(checked.problem);
    setBusy(true);
    setError("");
    try {
      const saved = await save({ customerId, companyId: company?.id ?? null, expectedRevision: company?.revision ?? 0, company: sent, archived, operationKey: key([company, sent, archived]) });
      onSaved(archived ? null : saved.companyId);
    } catch (failure) {
      setError(errorText(failure, "The company was not saved. Try again."));
      setBusy(false);
    }
  }
  return (
    <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); if (!busy) void submit(false); }}>
      <h3 className="text-base font-semibold">{company ? "Company details" : "New company"}</h3>
      <TaxIdField id={`${ids}-tax`} label="Tax ID, 13 digits" value={draft.taxId} onChange={(taxId) => setDraft({ ...draft, taxId })} />
      <Field id={`${ids}-name`} label="Company name"><Input id={`${ids}-name`} value={draft.name} autoComplete="off" onChange={set("name")} /></Field>
      <div role="group" aria-labelledby={`${ids}-office`} className="grid gap-2">
        <p id={`${ids}-office`} className="text-sm font-medium">Office</p>
        <ToggleGroup variant="segmented" sizing="fit" value={office} onValueChange={setOffice} aria-labelledby={`${ids}-office`}>
          <ToggleGroupItem value="head">Head office</ToggleGroupItem><ToggleGroupItem value="branch">Branch</ToggleGroupItem>
        </ToggleGroup>
        {office === "branch" ? <Input aria-label="Branch number, 5 digits" inputMode="numeric" maxLength={5} placeholder="00001" value={code} onChange={(event) => setCode(event.target.value)} /> : null}
      </div>
      <Field id={`${ids}-address`} label="Address"><Textarea id={`${ids}-address`} rows={3} value={draft.address} onChange={set("address")} /></Field>
      <Field id={`${ids}-email`} label="Email for papers (optional)"><Input id={`${ids}-email`} type="email" autoComplete="off" value={draft.email} onChange={set("email")} /></Field>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <FormButtons busy={busy} label="Save company" onCancel={onCancel} />
      {company ? <Button type="button" variant="ghost" className="justify-self-start text-destructive" disabled={busy} onClick={() => void submit(true)}>Remove from the list</Button> : null}
    </form>
  );
}

function Chip({ on = false, onClick, children }: { on?: boolean; onClick: () => void; children: ReactNode }) {
  return <Button type="button" variant={on ? "default" : "outline"} aria-pressed={on} className="h-auto min-h-10 max-w-full shrink whitespace-normal text-left [overflow-wrap:anywhere]" onClick={onClick}>{children}</Button>;
}
export function Field({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
  return <div className="grid min-w-0 content-start gap-2"><Label htmlFor={id}>{label}</Label>{children}{hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}</div>;
}
function TaxIdField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (value: string) => void }) {
  const full = value.replace(/\D/g, "").length >= 13, right = validTaxId(value);
  return (
    <Field id={id} label={label}>
      <Input id={id} inputMode="numeric" autoComplete="off" maxLength={20} value={value} aria-invalid={full && !right} aria-describedby={`${id}-check`} onChange={(event) => onChange(event.target.value)} />
      <p id={`${id}-check`} aria-live="polite" className={cn("text-xs empty:hidden", right ? "text-emerald-700 dark:text-emerald-300" : "text-destructive")}>{full ? right ? "The number is right." : "This tax ID is not right. Check the 13 digits." : null}</p>
    </Field>
  );
}
export function LanguagePicker({ value, onChange }: { value: PaperLanguage; onChange: (value: PaperLanguage) => void }) {
  const id = useId();
  return (
    <div className="grid gap-2">
      <p id={id} className="text-sm font-medium">Language on the paper</p>
      <ToggleGroup variant="segmented" sizing="fit" value={value} onValueChange={onChange} aria-labelledby={id}>
        <ToggleGroupItem value="both">Thai and English</ToggleGroupItem><ToggleGroupItem value="th">Thai</ToggleGroupItem><ToggleGroupItem value="en">English</ToggleGroupItem>
      </ToggleGroup>
    </div>
  );
}
export function FormButtons({ busy, label, onCancel, destructive = false }: { busy: boolean; label: string; onCancel: () => void; destructive?: boolean }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button type="submit" variant={destructive ? "destructive" : "default"} disabled={busy}>{busy ? "Saving…" : label}</Button>
      <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>Back</Button>
    </div>
  );
}
