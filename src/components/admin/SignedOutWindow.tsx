import { SignIn, SignOutButton, useClerk } from "@clerk/tanstack-react-start";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { releaseSession } from "@/lib/react/held-session";

/** How long the sign-in may load before the window says that it is slow. */
const SLOW_MS = 15_000;

/** The sign-in service is busy or its form doesn't come: a spinner first, then what is wrong and a way on that keeps the page. */
function Waiting({ onRetry }: { onRetry: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (slow) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, [slow]);
  if (!slow) return <Spinner label="Loading the sign-in" className="my-6 size-6" />;
  return (
    <div className="grid justify-items-center gap-3 text-center">
      <p role="alert" className="text-sm text-pretty">Signing in is taking longer than usual. Check the connection. What you typed is still here.</p>
      <Button className="min-h-11" onClick={() => { setSlow(false); onRetry(); }}>Try again</Button>
    </div>
  );
}

/**
 * Over a page whose sign-in ended while someone worked on it. The page stays underneath with what was typed, hidden
 * from everyone (app.css, `data-signed-out`). A native modal dialog, so it also stands over (and takes the focus
 * from) any sheet that was open; what is pressed in here never reaches that sheet, which would close it.
 */
export function SignedOutWindow({ email, signingIn = false }: { email?: string; /** The sign-in service is setting a session. */ signingIn?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const clerk = useClerk();
  // A new number mounts Clerk's form again.
  const [round, setRound] = useState(0);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const show = () => {
      if (element.open) return;
      element.showModal();
      // Not the first button: an Enter already on its way would close the page and lose what was typed.
      title.current?.focus();
    };
    show();
    // A browser lets a page refuse only the first Escape, so however the window was closed, it comes back.
    const closed = new MutationObserver(show);
    closed.observe(element, { attributes: true, attributeFilter: ["open"] });
    const own = (event: Event) => event.stopPropagation();
    const kept = (event: Event) => event.preventDefault();
    const events = ["pointerdown", "mousedown", "touchstart", "focusin", "focusout", "keydown"] as const;
    for (const type of events) element.addEventListener(type, own);
    element.addEventListener("cancel", kept);
    return () => {
      closed.disconnect();
      for (const type of events) element.removeEventListener(type, own);
      element.removeEventListener("cancel", kept);
      if (element.open) element.close();
    };
  }, []);
  function retry() {
    // Signed in already, but the page was never told: set that session again. Else a fresh form.
    const session = clerk.client?.signedInSessions.at(-1);
    if (session) clerk.setActive({ session: session.id }).catch((error: unknown) => console.warn("Could not finish signing in", error));
    else setRound((value) => value + 1);
  }
  // Back to this very page: only the hash changes, so nothing on it is asked about or closed.
  const here = window.location.pathname + window.location.search;
  return createPortal(
    <dialog ref={dialog} aria-labelledby="signed-out-title" data-testid="signed-out-window" data-signed-out-window=""
      className="pointer-events-auto m-auto max-h-dvh w-full max-w-md overflow-y-auto bg-transparent p-4 text-foreground backdrop:bg-background">
      <div className="grid grid-cols-1 justify-items-center gap-4">
        <div className="grid gap-1 text-center">
          <h1 ref={title} id="signed-out-title" tabIndex={-1} className="outline-none font-serif text-3xl font-semibold">You were signed out</h1>
          <p className="text-sm text-pretty text-muted-foreground [overflow-wrap:anywhere]">{email ? `Sign in as ${email} to go on.` : "Sign in to go on."} What you typed is still here.</p>
        </div>
        {signingIn ? <Waiting onRetry={retry} /> : null}
        {/* A popup, where the sign-in needs another site: leaving this page would lose it. */}
        <SignIn key={round} routing="hash" oauthFlow="popup" withSignUp={false} forceRedirectUrl={here} {...(signingIn ? {} : { fallback: <Waiting onRetry={retry} /> })}
          {...(email ? { initialValues: { emailAddress: email } } : {})} />
        <SignOutButton redirectUrl="/admin"><Button variant="ghost" onClick={releaseSession}>Close this page instead</Button></SignOutButton>
      </div>
    </dialog>,
    document.body,
  );
}
