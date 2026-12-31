const legalName = {
  key: "legalName", label: "Legal name", type: "text", subject: "occupant", visibility: "restricted",
  stage: "arrival", audience: ["registration"], purpose: "Villa registration", required: true,
};
type Status = "pending" | "registered" | "expired";
type Guest = { id: string; number: number; revision: number; status: Status; maskedDocument: "••••" | null };
type Target = { bookingId: string; propertyId: string };

/**
 * The guest register of one stay for the booking desk fixture (`?register=<registered guests>`): only what the server
 * answers a desk with, so no name or number of a registered guest is in the page. `closed`: this person may open the
 * register of the other villas, not of this one.
 */
export function guestRegister(stay: { _id: string; propertyId: string; guests: number }, registered: number, write: (name: string, args: unknown) => void, closed = false) {
  const guests: Guest[] = Array.from({ length: registered }, (_, index) => ({ id: `fxguest${index + 1}`, number: index + 1, revision: 1, status: "registered", maskedDocument: "••••" }));
  const is = ({ bookingId, propertyId }: Target) => bookingId === stay._id && propertyId === stay.propertyId;
  const of = (id: string) => guests.find((guest) => guest.id === id)!;
  return {
    /** What moving to another villa would take along. */
    moving: () => (guests.length ? { count: guests.length, registered: guests.filter((guest) => guest.status !== "pending").length, allowed: !closed, registerThere: true } : null),
    queries: {
      "bookings/occupantRegistration:roster": (target: Target) => (is(target) && !closed ? { canAdd: true, canEdit: true, expected: stay.guests, scannerDocuments: [], guests: guests.map((guest) => ({ ...guest })) } : null),
    },
    mutations: {
      "bookings/occupantRegistration:addGuest": (args: Target & { requestId: string; number: number }) => {
        write("addGuest", args);
        if (guests.some((guest) => guest.number === args.number)) throw new Error(`Guest ${args.number} was just added at another desk.`);
        const id = `fxguest${args.number}`;
        guests.push({ id, number: args.number, revision: 0, status: "pending", maskedDocument: null });
        return id;
      },
      "bookings/occupantRegistration:openForEdit": ({ occupantId }: { occupantId: string }) => {
        write("openForEdit", { occupantId });
        return {
          revision: of(occupantId).revision, profileRevision: "fixture", notice: "Used for the villa guest register.", retentionDays: 30, purgeAt: null,
          scannerDocuments: [], hasSavedDocumentNumber: of(occupantId).maskedDocument !== null, answers: {}, fields: [legalName],
        };
      },
      "bookings/occupantRegistration:confirmRegistration": (args: { occupantId: string }) => {
        write("confirmRegistration", args);
        Object.assign(of(args.occupantId), { status: "registered", revision: of(args.occupantId).revision + 1 });
        return of(args.occupantId).revision;
      },
      "bookings/occupantRegistration:removeGuest": (args: { occupantId: string }) => {
        write("removeGuest", args);
        guests.splice(guests.indexOf(of(args.occupantId)), 1);
        return null;
      },
    },
  };
}
