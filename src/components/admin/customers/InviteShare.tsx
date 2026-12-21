import { invitePath } from "convex/shared/inviteOffers";
import { Download, QrCode as QrIcon } from "lucide-react";
import { useState } from "react";
import { CopyButton } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { QrCode, downloadQrCode } from "@/components/ui/qr-code";
import { displayLink } from "@/lib/invite/invite-text";
import { useSiteOrigin } from "@/components/admin/share/use-shareables";

/**
 * The guest's own invite link on their profile, ready to hand over: Copy link, and a QR code to show
 * on a phone or tablet at the desk (or save as a PNG). Only for a code that works now; a paused or
 * blocked code is explained above instead.
 */
export function InviteShare({ code, firstName }: { code: string; firstName: string }) {
  const origin = useSiteOrigin();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  if (!origin) return null;
  const link = `${origin}${invitePath(code)}`;
  const shown = displayLink(link);
  return (
    <div data-testid="invite-share" className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2">
      <span className="grid min-w-0 flex-1">
        <span className="text-xs text-muted-foreground">{firstName}’s invite link</span>
        <span className="truncate font-mono text-sm font-semibold">{shown}</span>
      </span>
      <CopyButton text={link} label={`Copy ${firstName}’s invite link`} showLabel variant="outline" size="sm" />
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)} aria-label={`Show QR code for ${firstName}’s invite link`}>
        <QrIcon aria-hidden className="size-4" /> QR
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{firstName}’s invite QR</DialogTitle>
            <DialogDescription>Friends scan it to book with {firstName}’s offer.</DialogDescription>
          </DialogHeader>
          <div className="grid justify-items-center gap-3">
            <QrCode value={link} label={`QR code for ${shown}`} className="size-56 border border-border" />
            <span className="font-mono text-sm [overflow-wrap:anywhere]">{shown}</span>
            <div className="flex flex-wrap justify-center gap-2">
              <CopyButton text={link} label={`Copy ${firstName}’s invite link`} showLabel variant="outline" />
              <Button
                type="button"
                variant="outline"
                onClick={async () => {
                  setError("");
                  try {
                    await downloadQrCode(link, `invite-${code.toLowerCase()}`);
                  } catch {
                    setError("Couldn’t make the image. Show the code on screen instead.");
                  }
                }}
              >
                <Download aria-hidden className="size-4" /> Save PNG
              </Button>
            </div>
            {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
