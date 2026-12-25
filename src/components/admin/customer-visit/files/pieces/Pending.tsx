import { RotateCw, X } from "lucide-react";
import { useEffect } from "react";
import type { Id } from "convex/_generated/dataModel";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { claim, drop, retry, retryWaiting, useQueued } from "../queue";
import { useUploadDeps } from "../upload";

/** Files still on this device: being sent, waiting for the connection, or refused. */
export function Pending({ customerId }: { customerId: Id<"customers"> }) {
  const owner = useStaffAccess().email;
  const deps = useUploadDeps();
  useEffect(() => { claim(owner, deps); }, [owner, deps]);
  const items = useQueued(customerId, owner);
  if (!items.length) return null;
  const waiting = items.filter(item => item.status === "waiting").length;
  return (
    <section aria-label="Not saved yet" className="grid gap-2 rounded-xl border border-border p-3">
      <p role="status" className="text-sm font-medium">
        {waiting ? `${waiting} not sent yet. Kept on this page until sent.` : items.some(item => item.status === "sending") ? "Saving…" : "Not saved"}
      </p>
      <ul className="flex gap-3 overflow-x-auto">
        {items.map(item => (
          <li key={item.key} className="grid w-28 shrink-0 content-start gap-1 text-xs">
            <span className="relative grid size-28 place-items-center overflow-hidden rounded-lg bg-muted">
              {item.prepared.file.type.startsWith("image/") ? (
                // eslint-disable-next-line react-app/no-raw-img -- a private file held in memory (blob:), which no image service can read
                <img src={item.preview} alt="File being added" className="size-full object-cover" />
                 ) : <span>PDF</span>}
              {item.status === "sending" ? <span className="absolute inset-0 grid place-items-center bg-background/60"><Spinner label="Sending" /></span> : null}
            </span>
            {item.problem ? <span className="text-destructive">{item.problem}</span> : null}
            {item.status === "refused" ? (
              <>
                <Button type="button" variant="outline" size="sm" onClick={() => retry(item.key)}><RotateCw aria-hidden className="size-4" />Send again</Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => drop(item.key)}><X aria-hidden className="size-4" />Remove</Button>
              </>
            ) : null}
          </li>
        ))}
      </ul>
      {waiting ? <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => retryWaiting(owner)}><RotateCw aria-hidden className="size-4" />Send all again</Button> : null}
    </section>
  );
}
