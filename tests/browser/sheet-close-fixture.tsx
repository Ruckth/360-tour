import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { LONG } from "./layout/long-data";
import "./layout/fixture-mode";
import "@/app.css";

/*
 * The shared sheet's × on its own (sheet-close.spec.ts). "Open with header" passes a header, so the
 * × sits in the header's second column; "Open without header" keeps the corner × over a SheetHeader.
 * Save hides the × until Finish saving, like a dialog that hides it while it saves.
 */
function Fixture() {
  const [open, setOpen] = useState<"header" | "corner" | null>(null);
  const [saving, setSaving] = useState(false);
  const title = (
    <>
      <SheetTitle>{LONG.title}</SheetTitle>
      <SheetDescription>Edit the details, or change its status.</SheetDescription>
    </>
  );
  return (
    <main className="grid justify-items-start gap-2 p-4">
      <button type="button" onClick={() => setOpen("header")}>Open with header</button>
      <button type="button" onClick={() => setOpen("corner")}>Open without header</button>
      <Sheet open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
        <SheetContent header={open === "header" ? title : undefined} showCloseButton={!saving}>
          {open === "corner" ? <SheetHeader>{title}</SheetHeader> : null}
          <label className="grid gap-1 text-sm">
            Name
            <input className="rounded border border-border px-2 py-1" defaultValue="November escape" />
          </label>
          <button type="button" onClick={() => setSaving(!saving)}>{saving ? "Finish saving" : "Save"}</button>
        </SheetContent>
      </Sheet>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
