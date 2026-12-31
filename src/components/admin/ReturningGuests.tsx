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
import { useStaffAccess } from "@/components/admin/staff-access";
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
/** What the pick, or "Use saved phone", wrote into a field, and what stood there. */
type Put = { value: string; before: string };
type Row = { key: string; name: string; detail: string; onPick: () => void };

/** How much of each field says who is meant: two letters, four digits, three of an address. */
const enough = (field: keyof GuestFields, text: string) =>
  field === "phone" ? text.replace(/\D/g, "").length >= 4 : text.length >= (field === "name" ? 2 : 3);
const samePhone = (a: string, b: string) => {
  const forms = new Set(phoneLookupDigits(b));
  return a === b || phoneLookupDigits(a).some((form) => forms.has(form));
};
const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** "4821" typed to find +66 81 000 4821 (a phone field may put its country code before it): a search, not another phone. */
const partOfPhone = (typed: string, saved: string) => {
  const digits = typed.replace(/\D/g, "");
  return [digits, digits.replace(/^66/, "")].some((part) => part && phoneLookupDigits(saved).some((form) => form.includes(part)));
};

export function useReturningGuest({ fields, write, date, first }: {
  fields: GuestFields;
  /** Already chosen before the form opened (the calendar's bar): it starts with them picked. */
  first?: Omit<Picked, "before">;
  /** Puts values into the form's own fields. `gone`: the guest who was picked is taken back. */
  write: (next: Partial<GuestFields>, gone?: boolean) => void;
  date: string;
}) {
  // Front desk books villas without this search: the server keeps it to those who book massages too.
  const { capabilities } = useStaffAccess(), mayBook = useMayBook() && capabilities.operations;
  const [typed, setTyped] = useState<{ field: keyof GuestFields; text: string }>();
  const [pick, setPick] = useState<Picked | undefined>(first && { ...first, before: { name: "", phone: "", email: "" } });
  const wanted = mayBook && !pick && typed && enough(typed.field, typed.text) ? typed.text : "";
  const query = useDebounced(wanted);
  const found = useQuery(api.services.guests.guestsToBook, useForToday(query && query === wanted ? { query, date } : "skip"));
  const file = useQuery(api.services.guests.guestContact, useForToday(pick
    ? { name: pick.name, ...(pick.customerId ? { customerId: pick.customerId } : {}), ...(pick.bookingId ? { bookingId: pick.bookingId } : {}) }
    : "skip"));
  const [filled, setFilled] = useState<{ pick: Picked; phone?: Put; email?: Put }>();
  // The contact that came goes into a field that is empty, or holds only the part of it that was searched by.
  if (pick && file && filled?.pick !== pick) {
    const phone = file.phone && !samePhone(fields.phone, file.phone) && (!fields.phone.trim() || partOfPhone(fields.phone, file.phone));
    const email = file.email && !sameEmail(fields.email, file.email) && file.email.toLowerCase().includes(fields.email.trim().toLowerCase());
    setFilled({ pick, ...(phone ? { phone: { value: file.phone, before: fields.phone } } : {}), ...(email ? { email: { value: file.email, before: fields.email } } : {}) });
  }
  const put = pick && filled?.pick === pick ? filled : undefined;
  const written = useRef<Picked>(undefined);
  useEffect(() => {
    if (!put || written.current === put.pick) return;
    written.current = put.pick;
    write({ ...(put.phone ? { phone: put.phone.value } : {}), ...(put.email ? { email: put.email.value } : {}) });
  }, [put, write]);

  /** What leaves with the guest: only what was filled in for them and nobody has changed since. */
  const unfilled = () => ({
    ...(put?.phone && samePhone(fields.phone, put.phone.value) ? { phone: put.phone.before } : {}),
    ...(put?.email && fields.email === put.email.value ? { email: put.email.before } : {}),
  });
  /** The field still holds what their file put there: nothing was typed. */
  const asSaved = (field: "phone" | "email") => Boolean(put?.[field] && (field === "phone" ? samePhone : sameEmail)(fields[field], put[field].value));
  const clear = () => {
    setPick(undefined);
    setTyped(undefined);
  };

  return {
    pick,
    asSaved,
    /** Their contact is on its way into the form: a booking saved now would go without it. */
    loading: Boolean(pick && !put),
    /** The profile the booking is linked to. */
    customerId: pick ? pick.customerId ?? file?.customerId : undefined,
    language: pick ? file?.language : undefined,
    /** A saved phone or email that differs from what had been typed: kept as typed, and said. */
    differs: {
      phone: put && !put.phone && file?.phone && fields.phone.trim() && !samePhone(fields.phone, file.phone) ? file.phone : undefined,
      email: put && !put.email && file?.email && fields.email.trim() && !sameEmail(fields.email, file.email) ? file.email : undefined,
    },
    /** "Use saved phone": taking the guest back then gives back what had been typed. */
    use: (field: "phone" | "email", value: string) => {
      setFilled((now) => now && { ...now, [field]: { value, before: fields[field] } });
      write({ [field]: value });
    },
    /** The last search, for the form to draw; nothing once somebody is picked. */
    found: query && query === wanted ? found : undefined,
    typedIn: typed?.field,
    /** Call for every keystroke in a guest field. */
    type: (field: keyof GuestFields, value: string) => {
      setTyped({ field, text: value.trim() });
      // Another name is another person: what came with the guest who was found stays behind.
      if (pick && field === "name" && value.trim() !== pick.name) {
        write(unfilled());
        setPick(undefined);
      }
    },
    choose: (guest: { name: string; customerId?: Id<"customers"> | null; bookingId?: Id<"bookings"> }) => {
      setPick({ name: guest.name, ...(guest.customerId ? { customerId: guest.customerId } : {}), ...(guest.bookingId ? { bookingId: guest.bookingId } : {}), before: fields });
      write({ name: guest.name });
    },
    takeBack: () => {
      if (!pick) return;
      write({ name: pick.before.name, ...unfilled() }, true);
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
export function ReturningGuestList({ guest, staying, also = [], onStay = guest.choose }: {
  guest: ReturningGuest;
  /** The day shown as "Staying here on"; leave out to list only those who have been here. */
  staying?: string;
  also?: Row[];
  /** Somebody staying was picked, for a form that also links their stay. It calls `guest.choose` itself. */
  onStay?: (stay: FoundGuests["stays"][number]) => void;
}) {
  const found = guest.found;
  const detail = (one: FoundGuests["before"][number] | FoundGuests["stays"][number], first: string) => [first, aboutGuest(one)].filter(Boolean).join(" · ");
  const here = staying && found ? found.stays.slice(0, SHOWN).map((one): Row => ({ key: one.bookingId, name: one.name || "Guest", detail: detail(one, one.villaName), onPick: () => onStay(one) })) : [];
  const before = [...(found?.before ?? []).slice(0, SHOWN).map((one): Row => ({ key: one.customerId ?? one.name, name: one.name || "Guest", detail: detail(one, contactLabel(one.contact)), onPick: () => guest.choose(one) })), ...also];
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
  // The row that was pressed is gone, so the keyboard goes on from the way back.
  const back = useRef<HTMLButtonElement>(null), last = useRef(pick);
  useEffect(() => {
    if (pick && pick !== last.current) back.current?.focus({ preventScroll: true });
    last.current = pick;
  }, [pick]);
  if (!pick) return null;
  const typed = pick.before.name.trim();
  const replaced = typed && !pick.name.toLowerCase().includes(typed.toLowerCase()) ? typed : "";
  const other = (what: "phone" | "email", value: string) => (
    <p className="flex flex-wrap items-center gap-x-2">
      Saved {what}: {value}. What was typed is kept.
      <Button type="button" variant="ghost" size="sm" className="px-1 underline underline-offset-2 pointer-coarse:min-h-11" onClick={() => guest.use(what, value)}>Use saved {what}</Button>
    </p>
  );
  return (
    <div role="status" className="grid text-xs text-muted-foreground">
      <p className="flex flex-wrap items-center gap-x-2">
        {guest.customerId ? "Linked to their saved profile." : "Their details from the stay."}
        {replaced ? ` You had typed “${replaced}”.` : ""}
        <Button ref={back} type="button" variant="ghost" size="sm" className="px-1 underline underline-offset-2 pointer-coarse:min-h-11" onClick={guest.takeBack}>Not them</Button>
      </p>
      {differs.phone ? other("phone", differs.phone) : null}
      {differs.email ? other("email", differs.email) : null}
    </div>
  );
}
