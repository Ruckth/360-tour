import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Pencil, Plus } from "lucide-react";
import { useId, useRef, useState } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { taxIdLine } from "@/components/receipt/paper-words";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { CompanyForm, type Company } from "../../papers/MakePaper";

/** The companies this customer's tax invoices can be made out to. Only with tax papers on. */
export default function Companies({ customerId, onSaved }: { customerId: Id<"customers">; onSaved: (message: string) => void }) {
  const headingId = useId();
  const companies = useQuery(api.pos.customerCompanies.list, { customerId });
  const [editing, setEditing] = useState<Company | "new" | null>(null);
  const [typed, setTyped] = useState(false);
  const { confirmDiscard } = useUnsavedGuard(typed);
  const close = () => { setEditing(null); setTyped(false); };
  const leave = async () => { if (await confirmDiscard()) close(); };
  // The button the form was opened from, which gets the focus back.
  const opener = useRef<HTMLElement | null>(null);
  const edit = (company: Company | "new") => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setEditing(company); };
  return (
    <section aria-labelledby={headingId} className="grid content-start gap-3 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} className="text-lg font-semibold">Companies</h3>
        <Button type="button" variant="ghost" className="min-h-11" aria-label="Add a company" onClick={() => edit("new")}><Plus aria-hidden className="size-4" />Add</Button>
      </div>
      {companies === undefined ? <SkeletonRows label="Loading companies" rows={1} /> : !companies.length ? <p className="text-sm text-muted-foreground">No company saved.</p> : (
        <ul className="grid gap-2">
          {companies.map((company) => (
            <li key={company.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-lg border border-border py-2 pr-2 pl-3">
              <span className="grid min-w-0 text-sm [overflow-wrap:anywhere]">
                <span className="font-medium">{company.name}</span>
                <span className="text-xs text-muted-foreground">{taxIdLine(company)}</span>
              </span>
              <Button type="button" variant="ghost" size="icon" className="size-11" aria-label={`Edit ${company.name}`} onClick={() => edit(company)}><Pencil aria-hidden className="size-4" /></Button>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={editing !== null} onOpenChange={(open) => { if (!open) void leave(); }}>
        <DialogContent onInput={() => setTyped(true)} onCloseAutoFocus={(event) => { event.preventDefault(); opener.current?.focus(); }}>
          <DialogTitle className="sr-only">Company</DialogTitle>
          {editing ? <CompanyForm customerId={customerId} company={editing === "new" ? null : editing} onCancel={() => void leave()}
            onSaved={(id) => { close(); onSaved(id ? "Company saved." : "Company removed."); }} /> : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}
