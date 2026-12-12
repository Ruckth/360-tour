import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { LONG } from "./layout/long-data";
import "./layout/fixture-mode";
import "@/app.css";

/*
 * The shared sheet's × on its own (sheet-close.spec.ts). The "header" sheets pass a header, so the
 * × sits beside the title in the header's second column; their bodies start with a field, a link
 * then a field, or text only. "Open without header" keeps the corner × over a SheetHeader. Save
 * hides the × until Finish saving, like a dialog that hides it while it saves.
 */
const BODIES = { field: "Open with header", link: "Open with a link first", text: "Open with text only", corner: "Open without header" } as const;
type Body = keyof typeof BODIES;

function Fixture() {
  const [open, setOpen] = useState<Body | null>(null);
  const [saving, setSaving] = useState(false);
  const title = (
    <>
      <SheetTitle>{LONG.title}</SheetTitle>
      <SheetDescription>Edit the details, or change its status. Changes apply to everyone who opens it from now on.</SheetDescription>
    </>
  );
  const field = (
    <label className="grid gap-1 text-sm">
      Name
      <input className="rounded border border-border px-2 py-1" defaultValue="November escape" />
    </label>
  );
  return (
    <main className="grid justify-items-start gap-2 p-4">
      {Object.entries(BODIES).map(([body, label]) => (
        <button key={body} type="button" onClick={() => setOpen(body as Body)}>{label}</button>
      ))}
      <Sheet open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
        <SheetContent header={open === "corner" ? undefined : title} showCloseButton={!saving}>
          {open === "corner" ? <SheetHeader>{title}</SheetHeader> : null}
          {open === "text" ? <p className="text-sm">Nothing to change here.</p> : (
            <>
              {open === "link" ? <a href="#help" className="text-sm underline">How campaigns work</a> : null}
              {field}
              <button type="button" onClick={() => setSaving(!saving)}>{saving ? "Finish saving" : "Save"}</button>
            </>
          )}
        </SheetContent>
      </Sheet>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
