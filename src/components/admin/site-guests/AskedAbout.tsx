import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { Button } from "@/components/ui/button";
import type { AppHref } from "@/platform/href";
import Link from "@/platform/link";
import { stayRange } from "../admin-bookings-shared";
import { useConfirm } from "../ConfirmDialog";
import { sourceLabel } from "../labels";
import { useMayBook } from "../may-book";
import { useWork } from "../SiteStayDetails";

export type Asked = FunctionReturnType<typeof api.bookings.calendar.siteStays.today>["asked"][number];

const LINK = "inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** The question in one line, for the list on Today. */
export const askedText = (asked: Asked) => asked.ask === "gone"
  ? `${asked.name}: ${sourceLabel(asked.site)} no longer has this stay`
  : `${asked.name}: ${sourceLabel(asked.site)} moved the stay to ${stayRange(asked.to!)}`;

/** A guest staff added to another site's stay, which that site has dropped or moved since. The booking stands until staff answer. */
export function AskedAbout({ asked }: { asked: Asked }) {
  const answer = useMutation(api.bookings.calendar.siteGuests.answer);
  const confirm = useConfirm();
  const { busy, error, run } = useWork("Could not save.");
  const mayBook = useMayBook();
  const { bookingId, name, villa, ask, becomes, revision } = asked, site = sourceLabel(asked.site), was = stayRange(asked);
  const say = (said: "move" | "keep" | "cancel") => run(() => answer({ bookingId, answer: said, expectedRevision: revision }));
  return (
    <div className="grid gap-2 py-2 text-sm">
      <p className="[overflow-wrap:anywhere]">
        <span className="font-semibold">{name}, {villa}, {was}.</span>{" "}
        {ask === "gone" ? `${site} no longer has this stay. The booking and its nights stay until you decide.`
          : `${site} has it on ${stayRange(asked.to!)} now. The booking stays on the old dates until you decide.`}
      </p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {mayBook && ask === "moved" && becomes ? <Button size="sm" className="min-h-11" disabled={busy} onClick={() => void say("move")}>Move to {stayRange(becomes)}</Button> : null}
        {mayBook && ask === "gone" && !asked.open ? <Button size="sm" className="min-h-11" disabled={busy} onClick={async () => {
          if (await confirm({ title: `Cancel ${name}’s booking?`, description: `${villa}, ${was}. The nights open again, here and on the other sites. Nothing is sent to the guest.`, confirmLabel: "Cancel booking", destructive: true })) await say("cancel");
        }}>Cancel booking</Button> : null}
        {mayBook ? <Button variant="ghost" size="sm" className="min-h-11" disabled={busy} onClick={async () => {
          if (ask === "moved" || await confirm({ title: `Keep ${name}’s booking?`, description: `${site} no longer pays for the villa. Open the booking to set a price, if the guest pays you.`, confirmLabel: "Keep booking" })) await say("keep");
        }}>{ask === "moved" ? "Keep old dates" : "Keep booking"}</Button> : null}
        <Link href={`/admin/hotel?booking=${encodeURIComponent(bookingId)}` as AppHref} className={LINK}>Open booking</Link>
        {asked.link ? <a href={asked.link} target="_blank" rel="noreferrer" className={LINK}>Open on {site}</a> : null}
      </div>
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
    </div>
  );
}
