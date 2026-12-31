import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { ClipboardPaste, UserPlus, UserRound } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useDebounced } from "@/components/admin/admin-bulk";
import { contactLabel } from "@/components/admin/customers/customer-ui";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { GuestLanguageField, useNewGuestLanguage } from "@/components/admin/GuestLanguageField";
import { useFindsGuests } from "@/components/admin/SiteStayDetails";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { aboutGuest, asNew, type FoundGuests, type HandGuest } from "@/lib/admin/in-hand/hold";
import { formatDate } from "@/shared/format/dates";
import { Lines, type Line } from "./Choice";
import { useStill } from "./use-still";

const WALK_IN = "walkin", NEW = "new", PASTE = "paste";
type New = Extract<HandGuest, { kind: "new" }>;

/** The list's own question: somebody typed a name that nobody here has, so it is a new guest's and nothing is left to choose. */
export function useNobodyYet(search: string, day: string): boolean {
  const text = search.trim(), query = useDebounced(text.length < 2 ? "" : text), answer = useQuery(api.services.guests.guestsToBook, useForToday(useFindsGuests() && query && text ? { query, date: day } : "skip"));
  return Boolean(answer && query === text && asNew(text).name) && !answer!.stays.length && !answer!.before.length;
}

/**
 * Who it is for: a walk-in for a massage needs no name, guests staying here come first, then those who have been here
 * before. Somebody who may not look guests up types the name, phone and email instead.
 */
export function GuestTray({ guest, search, day, today, walkIn = true, onSearch, onGuest, onDone, onPaste }: {
  guest: HandGuest | null;
  search: string;
  day: string;
  today: string;
  /** Not for a stay: that has a name. */
  walkIn?: boolean;
  onSearch: (search: string) => void;
  onGuest: (guest: HandGuest) => void;
  onDone: () => void;
  /** For a booking that came as text: the form reads it. */
  onPaste?: () => void;
}) {
  const [asks, setAsks] = useState(guest?.kind !== "new");
  if (!useFindsGuests()) return <NewGuest guest={guest?.kind === "new" ? guest : asNew(search.trim())} onGuest={onGuest} onDone={onDone} onPaste={onPaste} />;
  if (guest?.kind === "new" && !asks) return <NewGuest guest={guest} onGuest={onGuest} onDone={onDone} onOther={() => setAsks(true)} />;
  return (
    <FindGuest
      guest={guest} search={search} day={day} today={today} walkIn={walkIn} onSearch={onSearch} onPaste={onPaste}
      onChoose={(next) => {
        onGuest(next);
        if (next.kind === "new") setAsks(false);
        else onDone();
      }}
    />
  );
}

function FindGuest({ guest, search, day, today, walkIn, onSearch, onChoose, onPaste }: { guest: HandGuest | null; search: string; day: string; today: string; walkIn: boolean; onSearch: (search: string) => void; onChoose: (guest: HandGuest) => void; onPaste?: () => void }) {
  const text = search.trim(), query = useDebounced(text.length < 2 ? "" : text);
  const answer = useQuery(api.services.guests.guestsToBook, useForToday({ query, date: day }));
  // The last answer stays while the next one is on its way, and nothing moves under a finger.
  const [last, setLast] = useState<{ query: string; found: FoundGuests }>();
  if (answer && (last?.found !== answer || last.query !== query)) setLast({ query, found: answer });
  const shown = useStill(last), found = shown?.found, looking = shown?.query !== (text.length < 2 ? "" : text);

  const staying = day === today ? "Staying here" : `Staying here on ${formatDate(day, { style: "short", weekday: true })}`;
  const lines: Line[] = [
    ...(walkIn ? [{ value: WALK_IN, label: "Walk-in", detail: "No name needed", icon: <UserRound aria-hidden className="size-4 shrink-0" /> }] : []),
    ...(onPaste && !text ? [{ value: PASTE, label: "Paste a booking", detail: "From an email or a chat", icon: <ClipboardPaste aria-hidden className="size-4 shrink-0" /> }] : []),
    ...(found?.stays ?? []).map((one): Line => ({ value: one.bookingId, label: one.name || "Guest", detail: [one.villaName, aboutGuest(one)].filter(Boolean).join(" · "), group: staying })),
    ...(found?.before ?? []).map((one): Line => ({ value: one.customerId ?? one.name, label: one.name || "Guest", detail: [contactLabel(one.contact), aboutGuest(one)].filter(Boolean).join(" · "), group: "Been before" })),
    ...(text ? [{ value: NEW, label: `Add “${text}” as a new guest`, icon: <UserPlus aria-hidden className="size-4 shrink-0" />, group: found?.stays.length || found?.before.length ? "Somebody else" : undefined } satisfies Line] : []),
  ];
  // While it is still looking, nobody on screen is an answer to what is typed.
  const first = looking ? undefined : lines.find(({ value }) => value !== WALK_IN && value !== PASTE)?.value;
  const choose = (value: string) => {
    if (value === WALK_IN) return onChoose({ kind: "walkin" });
    if (value === NEW) return onChoose(asNew(text));
    if (value === PASTE) return onPaste?.();
    const stay = found?.stays.find((one) => one.bookingId === value), before = found?.before.find((one) => (one.customerId ?? one.name) === value);
    if (stay) onChoose({ kind: "stay", ...stay });
    else if (before) onChoose({ kind: "before", ...before });
  };
  return (
    <>
      <Lines
        label="Guest" lines={lines} onChoose={choose} search={{ words: "Name, phone or villa", value: search, onChange: onSearch, first }}
        empty={looking ? "" : "Nobody is staying here. Type a name."}
        value={guest?.kind === "walkin" ? WALK_IN : guest?.kind === "stay" ? guest.bookingId : guest?.kind === "before" ? guest.customerId ?? guest.name : undefined}
      />
      <p role="status" className="px-2.5 pt-1 text-xs text-muted-foreground empty:hidden">
        {looking ? "Looking for guests…" : found?.more ? text.length < 2 ? "There are more. Type a name or a villa." : "There are more. Type more of the name." : ""}
      </p>
    </>
  );
}

function NewGuest({ guest, onGuest, onDone, onOther, onPaste }: { guest: New; onGuest: (guest: HandGuest) => void; onDone: () => void; onOther?: () => void; onPaste?: () => void }) {
  const [language, setLanguage] = useNewGuestLanguage(guest, guest.language), first = useRef<HTMLInputElement>(null);
  // The language a guest with this phone or email chose before comes with them.
  useEffect(() => { if (language && language !== guest.language) onGuest({ ...guest, language }); }, [guest, language, onGuest]);
  useEffect(() => { if (!window.matchMedia("(pointer: coarse)").matches) first.current?.focus(); }, []);
  const enter = (event: KeyboardEvent) => { if (event.key === "Enter") { event.preventDefault(); onDone(); } };
  const field = (key: "name" | "phone" | "email", label: string, type: string) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`hand-${key}`}>{label}</Label>
      <Input id={`hand-${key}`} type={type} value={guest[key]} maxLength={200} autoComplete="off" onKeyDown={enter} onChange={(event) => onGuest({ ...guest, [key]: event.target.value })} className="h-10 max-md:text-base" ref={key === (guest.name ? "phone" : "name") ? first : undefined} />
    </div>
  );
  return (
    <div className="grid gap-3 p-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <p className="px-1 text-sm font-semibold">New guest</p>
        {onOther ? <Button type="button" variant="ghost" size="sm" className="border-0 pointer-coarse:min-h-11" onClick={onOther}>Find somebody else</Button> : onPaste && !guest.name && !guest.phone && !guest.email ? <Button type="button" variant="ghost" size="sm" className="border-0 pointer-coarse:min-h-11" onClick={onPaste}><ClipboardPaste aria-hidden className="size-4" />Paste a booking</Button> : null}
      </div>
      {field("name", "Name", "text")}
      {field("phone", "Phone (optional)", "tel")}
      {field("email", "Email (optional)", "email")}
      <GuestLanguageField id="hand-language" value={language} onChange={(next) => { setLanguage(next); onGuest({ ...guest, language: next }); }} />
      <Button type="button" variant="ghost" className="justify-self-end pointer-coarse:min-h-11" onClick={onDone}>Done</Button>
    </div>
  );
}
