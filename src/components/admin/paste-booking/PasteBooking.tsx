import { ClipboardPaste } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { PastedBooking } from "@/lib/admin/pasted-booking";
import type { StayDates } from "@/lib/admin/pasted-dates";
import { serverTodayIso, stayRange } from "../admin-bookings-shared";
import { listed, type Placed } from "./place-pasted";

/**
 * "Paste booking": the text of a confirmation or a chat fills the form. It is read on this device by rules, never sent
 * and never kept; nothing is saved by it. Dates that can be read two ways are asked about.
 */
export function PasteBooking({ onRead, onDates, disabled, starts = false }: {
  /** Puts what was found in the form. */
  onRead: (found: PastedBooking) => Placed;
  /** The dates somebody chose of two readings. */
  onDates?: (dates: StayDates) => void;
  disabled?: boolean;
  /** Open from the start, with the cursor in it. */
  starts?: boolean;
}) {
  const id = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(starts);
  const [text, setText] = useState("");
  const [said, setSaid] = useState("");
  const [choices, setChoices] = useState<StayDates[]>([]);

  async function read(pasted: string) {
    const { MAX_PASTE, readPastedBooking } = await import("@/lib/admin/pasted-booking");
    if (pasted.length > MAX_PASTE) {
      setText(pasted.slice(0, MAX_PASTE));
      setSaid("This text is too long. Paste only the booking.");
      return;
    }
    const found = readPastedBooking(pasted, serverTodayIso()), { filled, left, guesses, ways } = onRead(found);
    if (!filled.length && !left.length && !ways.length) {
      setSaid("Nothing could be read from this text. Fill in the form yourself.");
      return;
    }
    setSaid([
      filled.length ? `Filled in: ${listed(filled)}.${guesses.length ? " Check what is marked." : ""}` : "",
      left.length ? `Not filled in: ${listed(left)}.` : "",
    ].filter(Boolean).join(" "));
    setChoices(onDates ? ways : []);
    // The text itself is gone from here on.
    setText("");
    setOpen(false);
    opener.current?.focus({ preventScroll: true });
  }

  return (
    <div className="grid gap-2" data-testid="paste-booking">
      <Button ref={opener} type="button" variant="ghost" size="sm" className="-ms-2 min-h-11 w-fit justify-start px-2 text-sm text-muted-foreground" aria-expanded={open} aria-controls={id} disabled={disabled}
        onClick={() => { setOpen((now) => !now); setText(""); setSaid(""); setChoices([]); }}>
        <ClipboardPaste aria-hidden className="size-4" />Paste booking
      </Button>
      {open ? (
        <div id={id} className="grid gap-2">
          <Label htmlFor={`${id}-text`}>Text of the confirmation or the chat</Label>
          <Textarea id={`${id}-text`} autoFocus rows={4} className="max-h-48 min-h-24" value={text} disabled={disabled} autoComplete="off" spellCheck={false}
            aria-describedby={`${id}-note`} onChange={(event) => { setText(event.target.value); setSaid(""); }}
            onPaste={(event) => {
              const pasted = event.clipboardData.getData("text/plain");
              if (text.trim() || !pasted.trim()) return;
              event.preventDefault();
              setText(pasted);
              void read(pasted);
            }} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p id={`${id}-note`} className="text-xs text-muted-foreground">Read on this device. The text isn’t kept.</p>
            <Button type="button" variant="outline" size="sm" className="min-h-11" disabled={disabled || !text.trim()} onClick={() => void read(text)}>Fill in</Button>
          </div>
        </div>
      ) : null}
      <p aria-live="polite" className={said ? "text-sm wrap-anywhere text-muted-foreground" : "sr-only"}>{said}</p>
      {choices.length ? (
        <div role="group" aria-labelledby={`${id}-ways`} className="grid gap-2">
          <p id={`${id}-ways`} className="text-sm font-medium">The dates can be read two ways. Which are they?</p>
          <div className="flex flex-wrap gap-2">
            {choices.map((dates) => (
              <Button key={dates.checkIn} type="button" variant="outline" size="sm" className="min-h-11" disabled={disabled} onClick={() => { setChoices([]); onDates?.(dates); opener.current?.focus({ preventScroll: true }); }}>
                {stayRange({ start: dates.checkIn, end: dates.checkOut })}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
