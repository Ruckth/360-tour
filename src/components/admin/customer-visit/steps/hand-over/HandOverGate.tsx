import { useAuth } from "@clerk/tanstack-react-start";
import { Activity, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Spinner } from "@/components/ui/spinner";
import { useHideRest } from "./hide-rest";
import { endHandOver, forgetCodes, stampHandOver, useHandOver } from "./lock";
import { lazyPart } from "../../load/lazy-part";

const LockedScreen = lazyPart(() => import("./LockedScreen"));
const waiting = <div className="grid min-h-dvh place-items-center"><Spinner label="Loading" className="size-6" /></div>;

/**
 * In front of every staff page (the root route): while this browser is handed to a customer, only the form
 * can be seen or reached. A page already on screen stays mounted but hidden, so what was typed is still
 * there afterwards; after a reload it is not drawn at all.
 */
export default function HandOverGate({ children }: { children: ReactNode }) {
  const lock = useHandOver();
  const { isLoaded, sessionId } = useAuth();
  // Signing in again is the other way back. A reload keeps the same session, so it doesn't count.
  const signedInAgain = !!lock?.session && !!sessionId && lock.session !== sessionId;
  // A lock that can't be read remembers who was signed in when it was found, so the next sign-in lifts it.
  const unstamped = !!lock && !lock.session && isLoaded;
  useEffect(() => { if (unstamped) stampHandOver(sessionId ?? "signed-out"); }, [unstamped, sessionId]);
  useEffect(() => { if (signedInAgain) { forgetCodes(); endHandOver(); } }, [signedInAgain]);
  // Signed out, the pages behind show only their sign-in; the lock waits for it.
  const covered = !!lock && !signedInAgain && !(isLoaded && !sessionId);
  const [drawn, setDrawn] = useState(false);
  if (!drawn && lock !== undefined && !covered) setDrawn(true);
  if (lock === undefined) return waiting;
  return (
    <>
      {drawn ? <Activity mode={covered ? "hidden" : "visible"}>{children}</Activity> : null}
      {covered ? <Cover><Suspense fallback={waiting}><LockedScreen lock={lock!} /></Suspense></Cover> : null}
    </>
  );
}

/** Hides what was already drawn outside the app's tree (panels, notices), which hiding the page leaves. */
function Cover({ children }: { children: ReactNode }) {
  const own = useRef<HTMLDivElement>(null);
  useHideRest(own, true);
  return <div ref={own} data-hand-over>{children}</div>;
}
