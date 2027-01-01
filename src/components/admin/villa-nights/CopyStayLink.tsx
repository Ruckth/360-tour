import { Check, Link2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { staySearch } from "@/lib/booking/stay-link";

/**
 * The website's own booking link for a villa and these nights, to paste in a message. It only goes to the clipboard:
 * nothing is sent and no night is held by it.
 */
export function CopyStayLink({ slug, checkIn, checkOut, disabled }: { slug: string; checkIn: string; checkOut: string; disabled?: boolean }) {
  const url = new URL(`/booking?${staySearch({ unit: slug, checkIn, checkOut })}`, window.location.origin).href;
  const [done, setDone] = useState<{ url: string; copied: boolean } | null>(null);
  const said = done?.url === url ? done : null;
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setDone({ url, copied: true });
    } catch {
      setDone({ url, copied: false });
    }
  }
  return (
    <>
      <Button type="button" variant="ghost" className="-ms-2 w-fit justify-start px-2 text-sm text-muted-foreground" disabled={disabled} onClick={() => void copy()}>
        {said?.copied ? <Check aria-hidden className="size-4" /> : <Link2 aria-hidden className="size-4" />}
        {said?.copied ? "Link copied" : "Copy link for these nights"}
      </Button>
      <p role="status" className={said && !said.copied ? "basis-full text-xs text-muted-foreground" : "sr-only"}>
        {said ? said.copied ? "Link copied" : <>Copy it from here: <span className="select-all break-all">{url}</span></> : null}
      </p>
    </>
  );
}
