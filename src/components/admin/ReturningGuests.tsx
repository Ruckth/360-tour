import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { phoneLookupDigits } from "convex/shared/phone";
import { UserRound } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useDebounced } from "@/components/admin/admin-bulk";
import { contactLabel } from "@/components/admin/customers/customer-ui";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { useMayBook } from "@/components/admin/SiteStayDetails";
import { Button } from "@/components/ui/button";
import { aboutGuest, type FoundGuests } from "@/lib/admin/in-hand/hold";
import { formatDate } from "@/shared/format/dates";

/*
 * A guest who comes back, in the older booking forms: the calendar bar's search (services/guests),
 * and what a pick puts into the form. Typing somebody new stays as it was: nothing has to be picked.
 */

export type GuestFields = { name: string; phone: string; email: string };
/** A guest chosen from a list. `before`: the form as it was, for taking the choice back. */
type Picked = { name: string; customerId?: Id<"customers">; bookingId?: Id<"bookings">; before: GuestFields };
type Row = { key: string; name: string; detail: string; onPick: () => void };

/** How much of each field says who is meant: two letters, four digits, three of an address. */
const enough = (field: keyof GuestFields, text: string) =>
  field === "phone" ? text.replace(/\D/g, "").length >= 4 : text.length >= (field === "name" ? 2 : 3);
const samePhone = (a: string, b: string) => {
  const forms = new Set(phoneLookupDigits(b));
  return phoneLookupDigits(a).some((form) => forms.has(form));
};

export function useReturningGuest({ fields, write, date }: {
  fields: GuestFields;
  /** Puts values into the form's own fields. */
  write: (next: Partial<GuestFields>) => void;
  date: string;
}) {
  const mayBook = useMayBook();
  const [typed, setTyped] = useState<{ field: keyof GuestFields; text: string }>();
  const [pick, setPick] = useState<Picked>();
  const wanted = mayBook && !pick && typed && enough(typed.field, typed.text) ? typed.text : "";
  const query = useDebounced(wanted);
  const found = useQuery(api.services.guests.guestsToBook, useForToday(query && query === wanted ? { query, date } : "skip"));
  const file = useQuery(api.services.guests.guestContact, useForToday(pick
    ? { name: pick.name, ...(pick.customerId ? { customerId: pick.customerId } : {}), ...(pick.bookingId ? { bookingId: pick.bookingId } : {}) }
    : "skip"));
  /** What the pick itself put into an empty phone and email, so taking it back removes that and nothing typed. */
  const filled = useRef<{ pick: Picked; phone?: string; email?: string }>(undefined);
  useEffect(() => {
    if (!pick || !file || filled.current?.pick === pick) return;
    const next = {
      ...(!fields.phone.trim() && file.phone ? { phone: file.phone } : {}),
      ...(!fields.email.trim() && file.email ? { email: file.email } : {}),
    };
    filled.current = { pick, ...next };
    write(next);
  }, [pick, file, fields, write]);

  /** What leaves with the guest: only what the pick filled and nobody has changed since. */
  const unfilled = () => {
    const put = filled.current;
    if (!pick || put?.pick !== pick) return {};
    return {
      ...(put.phone !== undefined && (fields.phone === put.phone || samePhone(fields.phone, put.phone)) ? { phone: pick.before.phone } : {}),
      ...(put.email !== undefined && fields.email === put.email ? { email: pick.before.email } : {}),
    };
  };
  const clear = () => {
    filled.current = undefined;
    setPick(undefined);
    setTyped(undefined);
  };

  return {
    pick,
    /** The profile the booking is linked to. */
    customerId: pick ? pick.customerId ?? file?.customerId : undefined,
    language: pick ? file?.language : undefined,
    /** A saved phone or email that differs from what had been typed: kept as typed, and said. */
    differs: {
      phone: pick && file?.phone && fields.phone.trim() && !samePhone(fields.phone, file.phone) ? file.phone : undefined,
      email: pick && file?.email && fields.email.trim() && fields.email.trim().toLowerCase() !== file.email.toLowerCase() ? file.email : undefined,
    },
    use: (next: Partial<GuestFields>) => write(next),
    /** The last search, for the form to draw; nothing once somebody is picked. */
    found: query && query === wanted ? found : undefined,
    typedIn: typed?.field,
    /** Call for every keystroke in a guest field. */
    type: (field: keyof GuestFields, value: string) => {
      setTyped({ field, text: value.trim() });
      // Another name is another person: what came with the guest who was found stays behind.
      if (pick && field === "name" && value.trim() !== pick.name) {
        write(unfilled());
        filled.current = undefined;
        setPick(undefined);
      }
    },
    choose: (guest: { name: string; customerId?: Id<"customers"> | null; bookingId?: Id<"bookings"> }) => {
      setPick({ name: guest.name, ...(guest.customerId ? { customerId: guest.customerId } : {}), ...(guest.bookingId ? { bookingId: guest.bookingId } : {}), before: fields });
      write({ name: guest.name });
    },
    takeBack: () => {
      if (!pick) return;
      write({ name: pick.before.name, ...unfilled() });
      clear();
    },
    forget: clear,
  };
}
export type ReturningGuest = ReturnType<typeof useReturningGuest>;

const SHOWN = 5;

/**
 * The guests a search found: those who have been here before and, where the form has no list of its own for
 * them, those staying. `also` adds the form's own suggestions under the same heading.
 */
export function ReturningGuestList({ guest, staying, also = [], onPick }: {
  guest: ReturningGuest;
  /** The day shown as "Staying here on"; leave out to list only those who have been here. */
  staying?: string;
  also?: Row[];
  onPick?: () => void;
}) {
  const found = guest.found;
  const detail = (one: FoundGuests["before"][number] | FoundGuests["stays"][number], first: string) => [first, aboutGuest(one)].filter(Boolean).join(" · ");
  const row = (one: { name: string; customerId: Id<"customers"> | null; bookingId?: Id<"bookings"> }, key: string, text: string): Row => ({
    key, name: one.name || "Guest", detail: text,
    onPick: () => {
      onPick?.();
      guest.choose(one);
    },
  });
  const here = staying && found ? found.stays.slice(0, SHOWN).map((one) => row(one, one.bookingId, detail(one, one.villaName))) : [];
  const before = [...(found?.before ?? []).slice(0, SHOWN).map((one) => row(one, one.customerId ?? one.name, detail(one, contactLabel(one.contact)))), ...also];
  const more = Boolean(found && (found.more || found.before.length > SHOWN || (staying && found.stays.length > SHOWN)));
  // Brought into view under a field being typed in: a phone's keyboard can hide it.
  const list = useRef<HTMLDivElement>(null);
  const shown = here.length + before.length > 0;
  useEffect(() => {
    if (shown) list.current?.scrollIntoView?.({ block: "nearest" });
  }, [shown]);
  if (!shown || guest.pick) return null;
  const group = (title: ReactNode, rows: Row[]) => rows.length ? (
    <div>
      <p className="text-xs text-muted-foreground">{title}</p>
      <ul className="divide-y divide-border">
        {rows.map((item) => (
          <li key={item.key}>
            <Button type="button" variant="ghost" className="h-auto min-h-11 w-full justify-start gap-2 whitespace-normal px-1 py-1.5 text-start font-normal" onClick={item.onPick}>
              <UserRound aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="grid min-w-0">
                <span className="font-medium [overflow-wrap:anywhere]">{item.name}</span>
                {item.detail ? <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{item.detail}</span> : null}
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </div>
  ) : null;
  return (
    <div ref={list} role="group" aria-label="Saved guests" className="grid gap-2">
      {group(`Staying here${staying ? ` on ${formatDate(staying, { style: "short", weekday: true })}` : ""}`, here)}
      {group("Been here before", before)}
      {more ? <p className="text-xs text-muted-foreground">There are more. Type more of the name.</p> : null}
    </div>
  );
}

/** Who was picked, the way back, and anything typed that the saved contact disagrees with. */
export function PickedGuest({ guest }: { guest: ReturningGuest }) {
  const { pick, differs } = guest;
  if (!pick) return null;
  const typed = pick.before.name.trim();
  const replaced = typed && !pick.name.toLowerCase().includes(typed.toLowerCase()) ? typed : "";
  const other = (what: string, value: string, next: Partial<GuestFields>) => (
    <p className="flex flex-wrap items-center gap-x-2">
      Saved {what}: {value}. What was typed is kept.
      <Button type="button" variant="ghost" size="sm" className="px-1 underline underline-offset-2 pointer-coarse:min-h-11" onClick={() => guest.use(next)}>Use saved {what}</Button>
    </p>
  );
  return (
    <div role="status" className="grid text-xs text-muted-foreground">
      <p className="flex flex-wrap items-center gap-x-2">
        {guest.customerId ? "Linked to their saved profile." : "Their details from the stay."}
        {replaced ? ` You had typed “${replaced}”.` : ""}
        <Button type="button" variant="ghost" size="sm" className="px-1 underline underline-offset-2 pointer-coarse:min-h-11" onClick={guest.takeBack}>Not them</Button>
      </p>
      {differs.phone ? other("phone", differs.phone, { phone: differs.phone }) : null}
      {differs.email ? other("email", differs.email, { email: differs.email }) : null}
    </div>
  );
}
