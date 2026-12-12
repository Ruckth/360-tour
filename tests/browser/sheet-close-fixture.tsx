import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { LONG } from "./layout/long-data";
import "./layout/fixture-mode";
import "@/app.css";

const SHEETS = [
  ["field", "Open with header"],
  ["link", "Open with a link first"],
  ["text", "Open with text only"],
  ["corner", "Open without header"],
] as const;
type SheetKind = (typeof SHEETS)[number][0];

function Fixture() {
  const [open, setOpen] = useState<SheetKind | null>(null);
  const [saving, setSaving] = useState(false);
  const title = (
    <>
      <SheetTitle>{LONG.title}</SheetTitle>
      <SheetDescription>Edit the details, or change its status. Changes apply to everyone who opens it from now on.</SheetDescription>
    </>
  );
  return (
    <main className="grid justify-items-start gap-2 p-4">
      {SHEETS.map(([kind, label]) => (
        <button key={kind} type="button" onClick={() => setOpen(kind)}>{label}</button>
      ))}
      <Sheet open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
        <SheetContent header={open === "corner" ? undefined : title} showCloseButton={!saving}>
          {open === "corner" ? <SheetHeader>{title}</SheetHeader> : null}
          {open === "text" ? <p className="text-sm">Nothing to change here.</p> : (
            <>
              {open === "link" ? <a href="#help" className="text-sm underline">How campaigns work</a> : null}
              <label className="grid gap-1 text-sm">
                Name
                <input className="rounded border border-border px-2 py-1" defaultValue="November escape" />
              </label>
              <button type="button" onClick={() => setSaving(!saving)}>{saving ? "Finish saving" : "Save"}</button>
            </>
          )}
        </SheetContent>
      </Sheet>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
