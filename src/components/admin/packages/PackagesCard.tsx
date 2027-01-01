import { PlusIcon } from "lucide-react";
import { useRef, useState } from "react";
import { adminSettingsTabPath } from "@/components/admin/admin-routes";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { useCatchFocus } from "@/components/ui/hold-button";
import Link from "@/platform/link";
import { formatMoney } from "@/shared/format";
import type { PackageList, PackageRow } from "./package-form";
import { PackageEditor } from "./PackageEditor";

const KINDS = { sessionPackages: "session packages", mixedPackages: "packages with products or a voucher" } as const;

/** Who can sell packages now, when that isn't everyone: one line for both kinds, or one each. */
function sellingLines({ sessionPackages, mixedPackages }: PackageList["selling"]) {
  const line = (state: typeof sessionPackages, what: string) => state === "everyone" ? [] : [state === "off" ? `Selling is off: Checkout shows no ${what} yet.` : `Only managers and the owner can sell ${what} now.`];
  return sessionPackages === mixedPackages ? line(sessionPackages, "packages") : [...line(sessionPackages, KINDS.sessionPackages), ...line(mixedPackages, KINDS.mixedPackages)];
}

/** "5 × Thai massage · Robe ×1 (guest chooses) · ฿500 gift voucher". */
const contentsText = (parts: PackageRow["parts"]) => parts.map((part) => part.kind === "voucher" ? `${formatMoney(part.faceValue)} gift voucher`
  : part.kind === "session" ? `${part.units} × ${part.services.join(" or ")}` : `${part.units} × ${part.label}${part.kind === "chooseProduct" ? " (guest chooses)" : ""}`).join(" · ");

/** The packages on Staff bookings › Packages & vouchers: what is for sale, and the editor. */
export function PackagesCard({ list }: { list: PackageList }) {
  const [editing, setEditing] = useState<PackageRow | "new" | null>(null);
  const [notice, setNotice] = useState("");
  // The form is gone after a save: the keyboard goes on from what was saved.
  const saved = useRef<HTMLParagraphElement>(null);
  useCatchFocus(saved, notice);
  const add = <Button className="h-11" onClick={() => { setEditing("new"); setNotice(""); }}><PlusIcon aria-hidden className="size-4" />Add package</Button>;
  const selling = sellingLines(list.selling);
  return (
    <>
      {selling.length ? (
        <p data-testid="packages-selling" className="border-l-2 border-border bg-muted/40 px-3 py-2 text-sm">
          {selling.join(" ")}{" "}
          {list.canTurnOn ? "Change it in " : "The owner changes this in "}<Link href={adminSettingsTabPath("checkoutRules")} className="font-medium underline underline-offset-2">Checkout rules</Link>.
        </p>
      ) : null}
      <section aria-labelledby="packages-title" className="grid gap-0 border-t border-border pt-4" data-testid="packages-card">
        <div className="flex flex-wrap items-center gap-3 pb-3">
          <div className="min-w-0 flex-1 basis-60">
            <h2 id="packages-title" className="font-semibold">Packages</h2>
            <p className="text-sm text-muted-foreground">Sessions, products and a gift voucher for one price. A sold package keeps the terms it was sold with.</p>
          </div>
          {list.packages.length ? add : null}
        </div>
        {notice ? <p ref={saved} tabIndex={-1} role="status" className="border-y border-border py-2 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">{notice}</p> : null}
        {list.packages.length ? (
          <ul className="divide-y divide-border border-t border-border max-sm:-mx-4 max-sm:px-4">
            {list.packages.map((item) => (
              <li key={item.packageId}>
                <button type="button" onClick={() => { setEditing(item); setNotice(""); }} aria-label={`Change ${item.name}`}
                  className="flex min-h-16 w-full flex-wrap items-center gap-x-4 gap-y-1 py-3 text-left hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
                  <span className="min-w-0 flex-1 basis-48">
                    <span className="block font-medium [overflow-wrap:anywhere]">{item.name}</span>
                    <span className="block text-sm text-muted-foreground [overflow-wrap:anywhere]">{contentsText(item.parts)}</span>
                    <span className="block text-sm text-muted-foreground">Valid for {item.days} {item.days === 1 ? "day" : "days"}</span>
                  </span>
                  <span className="text-base font-semibold tabular-nums">{formatMoney(item.price)}</span>
                  <StatusBadge tone={item.onSale ? "success" : "muted"} label={item.onSale ? "On sale" : "Off sale"} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="grid justify-items-center gap-3 py-8 text-center">
            <p className="max-w-md text-sm text-muted-foreground">No packages yet. Make one from services you already offer, such as five massages for one price.</p>
            {add}
          </div>
        )}
      </section>
      {editing ? <PackageEditor item={editing === "new" ? null : editing} defaultDays={list.defaultDays} passOnAllowed={list.passOnAllowed} splitRule={list.packageSplit} onClose={() => setEditing(null)} onSaved={(message) => { setEditing(null); setNotice(message); }} /> : null}
    </>
  );
}
