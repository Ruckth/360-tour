import { useEffect, useMemo, useState } from "react";
import { useConvexAuth, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { accountTag, type DraftContact } from "@/lib/booking/booking-draft";
import { dropDraft } from "@/lib/booking/drop-draft";
import { dropNextVilla } from "@/lib/booking/next-villa";
import { emptyGuestPhone, formatGuestPhone } from "@/lib/booking/guest-phone";
import type { ContactFields } from "@/components/booking/RememberMeChoice";

/**
 * Fills the booking form's contact from the signed-in guest's own account, only while all three fields
 * are empty, so two people's details never mix. Signed out, or signed in without a guest profile: nothing.
 * When that guest signs out or another account signs in, the form and what was kept of it are emptied.
 *
 * `kept`: this visit's contact from before a refresh. What was typed next to an account comes back only
 * once the same account has answered. Returns whether the account still has to be read, so nothing else
 * fills the fields first, and what of the contact may be kept: never what the account itself gave.
 */
export function useAccountDetails({ name, email, phone, setName, setEmail, setPhone }: ContactFields, kept: DraftContact | undefined) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const profile = useQuery(api.pos.guestAccount.profile, isAuthenticated ? {} : "skip");
  const own = useMemo(() => profile ? { name: profile.name, email: profile.email, phone: profile.phone ? formatGuestPhone(profile.phone) : "" } : null, [profile]);
  // Whose form this is: undefined until known, null for nobody's account.
  const account = isAuthenticated ? (profile === undefined ? undefined : own && accountTag(own.email)) : isLoading ? undefined : null;
  const [settled, setSettled] = useState<string | null>();

  useEffect(() => {
    if (account === undefined || account === settled) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the fields follow the account once each time it changes
    setSettled(account);
    let now = { name, email, phone };
    const back = settled === undefined && kept?.account ? kept : undefined;
    const same = back?.account === account;
    if (settled || (back && !same)) {
      dropDraft();
      dropNextVilla();
    }
    if (settled) now = { name: "", email: "", phone: emptyGuestPhone };
    if (back && same) now = { name: name || back.guest.name, email: email || back.guest.email, phone: phone.text ? phone : back.guest.phone };
    if (own && (same || !(now.name || now.email || now.phone.text))) {
      now = { name: now.name || own.name, email: now.email || own.email, phone: now.phone.text ? now.phone : { ...now.phone, text: own.phone } };
    }
    setName(now.name);
    setEmail(now.email);
    setPhone(now.phone);
  }, [account, settled, own, kept, name, email, phone, setName, setEmail, setPhone]);

  // Until the account that typed it answers, what is kept stays as it is.
  const waiting = settled === undefined && kept?.account !== undefined;
  const typed = (value: string, given: string | undefined) => (value === given ? "" : value);
  const mine = { name: typed(name, own?.name), email: typed(email, own?.email), text: typed(phone.text, own?.phone), country: phone.country };
  const keep = useMemo<DraftContact | null>(
    () => waiting ? null : { guest: { name: mine.name, email: mine.email, phone: { country: mine.country, text: mine.text } }, account: account ?? undefined },
    [waiting, mine.name, mine.email, mine.text, mine.country, account],
  );
  return { reading: isAuthenticated && account !== null && settled === undefined, keep };
}
