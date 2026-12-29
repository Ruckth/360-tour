import { useEffect, useState } from "react";
import { useConvexAuth, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { formatGuestPhone } from "@/lib/booking/guest-phone";
import type { ContactFields } from "@/components/booking/RememberMeChoice";

/**
 * Fills the booking form's contact from the signed-in guest's own account, once, and only while all
 * three fields are empty, so two people's details never mix. Signed out, or signed in without a guest
 * profile: nothing. Returns whether the account still has to be read, so nothing else fills them first.
 */
export function useAccountDetails({ name, email, phone, setName, setEmail, setPhone }: ContactFields) {
  const { isAuthenticated } = useConvexAuth();
  const profile = useQuery(api.pos.guestAccount.profile, isAuthenticated ? {} : "skip");
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!profile || done) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the account is read once, when it answers
    setDone(true);
    if (name || email || phone.text) return;
    setName(profile.name);
    setEmail(profile.email);
    if (profile.phone) setPhone({ ...phone, text: formatGuestPhone(profile.phone) });
  }, [profile, done, name, email, phone, setName, setEmail, setPhone]);
  return isAuthenticated && profile !== null && !done;
}
