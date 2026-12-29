import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { REMEMBER_ME_DAYS } from "convex/shared/guestPolicy";
import { Button } from "@/components/ui/button";
import { forgetGuest, recallGuest, rememberGuest, type RememberedGuest } from "@/lib/booking/guest-memory";
import { emptyGuestPhone, formatGuestPhone, type GuestPhoneDraft } from "@/lib/booking/guest-phone";
import { useRememberMeOffered } from "@/lib/booking/guest-switches";
import { useTranslations } from "use-intl";

export type ContactFields = {
  name: string;
  email: string;
  phone: GuestPhoneDraft;
  setName: Dispatch<SetStateAction<string>>;
  setEmail: Dispatch<SetStateAction<string>>;
  setPhone: Dispatch<SetStateAction<GuestPhoneDraft>>;
};

/**
 * "Remember me on this device" for the booking form's contact fields (W1a-1, mounted in WIRE-1d).
 * Nothing happens until the `rememberGuestDetails` switch answers on. Then, if the contact fields are
 * all still empty, details this device kept fill them once (never mixed with what the guest typed).
 * Ticking saves the name, email and phone only after the booking is created (`save`). Forget me
 * removes them from the device and from the form. A switch answered off clears the device
 * (`useRememberMeOffered`). `wait`: the guest's own account is still being read, and comes first.
 */
export function useRememberMe({ name, email, phone, setName, setEmail, setPhone }: ContactFields, wait: boolean) {
  const offered = useRememberMeOffered();
  const [ticked, setTicked] = useState(false);
  const [recalled, setRecalled] = useState(false);
  const tried = useRef(false);
  useEffect(() => {
    if (!offered || wait || tried.current) return;
    tried.current = true;
    // Anything typed already: the form is left alone, so two people's details never mix.
    if (name || email || phone.text) return;
    const guest = recallGuest();
    if (!guest) return;
    setName(guest.name);
    setEmail(guest.email);
    setPhone(guest.phone ? { ...phone, text: formatGuestPhone(guest.phone) } : phone);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- device storage is client-only and is read once, after the switch answers on
    setRecalled(true);
  }, [offered, wait, name, email, phone, setName, setEmail, setPhone]);
  return {
    offered,
    ticked,
    recalled,
    setTicked,
    /** Called once the booking is created: keeps the contact fields only if the switch is on and the guest ticked. */
    save: (guest: RememberedGuest) => {
      if (offered && ticked) rememberGuest(guest);
    },
    forget: () => {
      forgetGuest();
      setRecalled(false);
      setTicked(false);
      setName("");
      setEmail("");
      setPhone(emptyGuestPhone);
    },
  };
}

/** The tick, its notice and, for recalled details, Forget me. Renders nothing while the switch is off or unanswered. */
export function RememberMeChoice({ memory }: { memory: ReturnType<typeof useRememberMe> }) {
  const g = useTranslations("GuestPolicy");
  if (!memory.offered) return null;
  return (
    <div className="space-y-1 text-sm" data-testid="booking-remember-me">
      <div className="flex items-start gap-3">
        <input
          id="booking-remember-me"
          type="checkbox"
          className="mt-0.5 h-5 w-5 shrink-0 accent-gold"
          checked={memory.ticked}
          aria-describedby="booking-remember-me-notice"
          onChange={(event) => memory.setTicked(event.target.checked)}
        />
        <label htmlFor="booking-remember-me" className="leading-snug">{g("consent.rememberMe")}</label>
      </div>
      <p id="booking-remember-me-notice" className="ps-8 text-xs leading-5 text-muted-foreground">
        {g("consent.rememberMeNotice", { days: REMEMBER_ME_DAYS })}
      </p>
      {memory.recalled ? (
        <Button type="button" variant="link" className="ms-8 min-h-11 pointer-coarse:min-h-11" onClick={memory.forget}>
          {g("consent.forgetMe")}
        </Button>
      ) : null}
    </div>
  );
}
