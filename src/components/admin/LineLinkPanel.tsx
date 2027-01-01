import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { LineOwnerType } from "convex/shared/notifications/staff";
import { useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { QrCode } from "@/components/ui/qr-code";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/shared/format/errors";
import { staffDate } from "@/shared/format/dates";

/** The button that was pressed is gone: what took its place takes the keyboard, once, as it appears. */
const takeFocus = (node: HTMLElement | null) => node?.focus();

/** Link LINE for one person: the code as a QR and a link, or what is linked and Unlink. */
export function LineLinkPanel({ ownerType, ownerId }: { ownerType: Exclude<LineOwnerType, "booking">; ownerId: string }) {
  const status = useQuery(api.notifications.lineLinks.status, { ownerType, ownerId });
  const create = useMutation(api.notifications.lineLinks.create);
  const unlink = useMutation(api.notifications.lineLinks.unlink);
  // Shown once: the linked state replaces it as soon as their chat links.
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [unlinked, setUnlinked] = useState(false);

  async function run(task: () => Promise<void>, fallback: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  if (status === undefined) return <Spinner label="Loading LINE" />;
  return (
    <div className="grid min-w-0 justify-items-start gap-2">
      {status.linkedAt !== null ? <>
        <p className="text-sm">LINE linked {staffDate(status.linkedAt)}.</p>
        <Button type="button" variant="ghost" className="-ms-4 min-h-11" disabled={busy} onClick={() => void run(async () => {
          await unlink({ ownerType, ownerId });
          setUrl(null);
          setUnlinked(true);
        }, "Couldn’t unlink LINE.")}>Unlink LINE</Button>
      </> : unlinked ? <>
        {/* Same height as before and no button, so nothing moves under the finger: opening this again offers Link LINE. */}
        <p ref={takeFocus} tabIndex={-1} role="status" className="text-sm">LINE unlinked.</p>
        <div aria-hidden className="h-11" />
      </> : !status.ready ? <p className="text-sm text-muted-foreground">LINE sending isn’t set up yet.</p> : url ? <>
        <p ref={takeFocus} tabIndex={-1} className="text-sm">Scan with their phone, then press send in LINE.</p>
        <QrCode value={url} label="QR code to link LINE" className="size-44" />
        <a className={buttonVariants({ variant: "ghost", className: "-ms-4 min-h-11" })} href={url} target="_blank" rel="noreferrer">Open LINE on this device</a>
        <p className="text-[13px] text-muted-foreground">Works once, within 24 hours.</p>
      </> : (
        <Button type="button" variant="ghost" className="-ms-4 min-h-11" disabled={busy} onClick={() => void run(async () => {
          setUrl((await create({ ownerType, ownerId })).url);
        }, "Couldn’t make a code.")}>
          {busy ? <Spinner className="text-current" /> : null}Link LINE
        </Button>
      )}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
