import { SignIn, SignOutButton } from "@clerk/tanstack-react-start";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { releaseSession } from "@/lib/react/held-session";

/**
 * Over a page whose sign-in ended while someone worked on it. The page stays underneath, blurred and out of
 * reach, with what was typed. A native modal dialog, so it also stands over (and takes the focus from) any
 * sheet that was open; what is pressed in here never reaches that sheet, which would close it.
 */
export function SignedOutWindow({ email }: { email?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (!element.open) element.showModal();
    // Not the first button: an Enter already on its way would close the page and lose what was typed.
    title.current?.focus();
    const own = (event: Event) => event.stopPropagation();
    const kept = (event: Event) => event.preventDefault();
    const events = ["pointerdown", "mousedown", "touchstart", "focusin", "focusout", "keydown"] as const;
    for (const type of events) element.addEventListener(type, own);
    element.addEventListener("cancel", kept);
    return () => {
      for (const type of events) element.removeEventListener(type, own);
      element.removeEventListener("cancel", kept);
      if (element.open) element.close();
    };
  }, []);
  // Back to this very page: only the hash changes, so nothing on it is asked about or closed.
  const here = window.location.pathname + window.location.search;
  return createPortal(
    <dialog ref={dialog} aria-labelledby="signed-out-title" data-testid="signed-out-window"
      className="pointer-events-auto m-auto max-h-dvh w-full max-w-md overflow-y-auto bg-transparent p-4 text-foreground backdrop:bg-background/80 backdrop:backdrop-blur-xl">
      <div className="grid grid-cols-1 justify-items-center gap-4">
        <div className="grid gap-1 text-center">
          <h1 ref={title} id="signed-out-title" tabIndex={-1} className="outline-none font-serif text-3xl font-semibold">You were signed out</h1>
          <p className="text-sm text-pretty text-muted-foreground [overflow-wrap:anywhere]">{email ? `Sign in as ${email} to go on.` : "Sign in to go on."} What you typed is still here.</p>
        </div>
        {/* A popup, where the sign-in needs another site: leaving this page would lose it. */}
        <SignIn routing="hash" oauthFlow="popup" withSignUp={false} forceRedirectUrl={here} {...(email ? { initialValues: { emailAddress: email } } : {})} />
        <SignOutButton redirectUrl="/admin"><Button variant="ghost" onClick={releaseSession}>Close this page instead</Button></SignOutButton>
      </div>
    </dialog>,
    document.body,
  );
}
