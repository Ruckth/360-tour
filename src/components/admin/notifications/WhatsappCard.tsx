import { api } from "convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Disclosure } from "@/components/ui/disclosure";
import { Spinner } from "@/components/ui/spinner";
import { useNow } from "@/lib/staff-bookings";
import { errorText } from "@/shared/format/errors";
import { staffDateTime, staffTime } from "@/shared/format/dates";
import type { NotificationState } from "./StateCard";
import { WhatsappTexts } from "./WhatsappTexts";
import { askQuestion, countWords, metaWords, needsLook, setupWords, type WhatsappSetup, type WhatsappText } from "./whatsappWords";
import { count } from "./words";

/** For so long after a press the server refuses the next one (ASK_AGAIN_MS), unless the press ended early. */
const ASK_AGAIN_MS = 5 * 60_000;
/** Meta answers in a few seconds; after this the page stops saying that it checks. */
const CHECK_MS = 30_000;

/** WhatsApp for booking messages: what is set up, where our texts stand at Meta, and a test. The owner sets it up. */
export function WhatsappCard({ state }: { state: NotificationState }) {
  const owner = useStaffAccess().capabilities.manageTeam;
  const title = useRef<HTMLHeadingElement>(null);
  const code = state.apps.find((app) => app.id === "whatsapp")?.code ?? null;
  return (
    <Card role="region" aria-labelledby="whatsapp-card" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 p-4 sm:p-5 lg:p-6">
      <h3 ref={title} id="whatsapp-card" tabIndex={-1} className="-mb-3 text-lg font-semibold">WhatsApp</h3>
      {owner
        ? <InlineErrorBoundary resetKey={code ?? "ready"} message="Couldn't load how WhatsApp is set up."><Setup state={state} focusTitle={() => title.current?.focus()} /></InlineErrorBoundary>
        : <p className="text-sm text-muted-foreground"><Where code={code} texts={null} state={state} brief /> Only the owner can set it up.</p>}
    </Card>
  );
}

function Where({ code, texts, state, brief = false }: { code: string | null; texts: readonly WhatsappText[] | null; state: NotificationState; brief?: boolean }) {
  const { title, next } = setupWords({ code, texts, on: state.on, paused: state.paused !== null, allowed: state.config.allowed.whatsapp, language: state.config.language });
  return <><span className="font-medium text-foreground">{title}</span>{brief ? null : ` ${next}`}</>;
}

function Setup({ state, focusTitle }: { state: NotificationState; focusTitle: () => void }) {
  const setup = useQuery(api.notifications.whatsapp.overview, {});
  if (!setup) return <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner label="Loading" />Loading how WhatsApp is set up…</p>;
  return (
    <>
      <p className="text-sm text-muted-foreground" data-testid="whatsapp-state"><Where code={setup.code} texts={setup.texts} state={state} /></p>
      {setup.keys ? <TextsAtMeta setup={setup} focusTitle={focusTitle} /> : null}
    </>
  );
}

function TextsAtMeta({ setup, focusTitle }: { setup: WhatsappSetup; focusTitle: () => void }) {
  const ask = useMutation(api.notifications.whatsapp.askApproval);
  const read = useMutation(api.notifications.whatsapp.readAgain);
  const confirm = useConfirm();
  const now = useNow(15_000);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // What Meta said last when Check was pressed: a newer answer ends the wait.
  const [checking, setChecking] = useState<{ since: number | null; over: boolean } | null>(null);
  const waits = checking !== null && !checking.over && checking.since === setup.checkedAt;
  useEffect(() => {
    if (!waits) return;
    const timer = window.setTimeout(() => setChecking((old) => old && { ...old, over: true }), CHECK_MS);
    return () => window.clearTimeout(timer);
  }, [waits]);
  // Opens by itself when a text needs a look. It never closes by itself: someone may be reading in it.
  const look = setup.texts.some((text) => needsLook(text.state));
  const [list, setList] = useState({ look, open: look });
  if (look !== list.look) setList({ look, open: look || list.open });
  const unsent = setup.texts.filter((text) => text.state === "not_sent").length;
  // Until then no button: a press would only be refused.
  const againAt = setup.askedAt !== null && setup.readCode === null && now - setup.askedAt < ASK_AGAIN_MS ? setup.askedAt + ASK_AGAIN_MS : null;
  const onTheWay = unsent > 0 && againAt !== null;
  const all = setup.texts.length;

  async function send() {
    if (busy || !await confirm(askQuestion(setup.missing))) return;
    setBusy(true);
    setError("");
    try {
      await ask({});
      // The button goes once the texts are on their way: the title takes the keyboard.
      focusTitle();
    } catch (err) {
      setError(errorText(err, "The texts were not sent. Try again."));
    } finally {
      setBusy(false);
    }
  }

  async function check() {
    if (waits) return;
    setError("");
    setChecking({ since: setup.checkedAt, over: false });
    try {
      await read({});
    } catch (err) {
      setChecking(null);
      setError(errorText(err, "Meta was not asked. Try again in a minute."));
    }
  }

  return (
    <>
      {setup.readCode ? <Alert variant="warning"><AlertDescription>Last time we asked: {metaWords(setup.readCode)} We check again every hour.</AlertDescription></Alert> : null}
      {onTheWay ? <p role="status" className="flex items-center gap-2 text-sm"><Spinner label="Sending" />Sending the texts to Meta: {all - unsent} of {all} done.</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        {setup.missing && againAt === null ? <Button type="button" className="min-h-11" aria-disabled={busy} onClick={() => void send()}>{busy ? <Spinner label="Sending" className="text-current" /> : null}Send texts to Meta</Button> : null}
        {setup.checkedAt !== null && !onTheWay ? <Button type="button" variant="outline" className="min-h-11" aria-disabled={waits} onClick={() => void check()}>Check with Meta now</Button> : null}
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          {waits ? <><Spinner label="Checking" />Checking…</> : checking?.over && checking.since === setup.checkedAt ? "Meta has not answered yet. This page changes by itself when it does."
            : setup.readAt !== null ? `Checked ${staffDateTime(setup.readAt)}` : null}
        </p>
      </div>
      {setup.missing && againAt !== null && !onTheWay ? <p className="text-sm text-muted-foreground">You can send {count(setup.missing, "text")} again at {staffTime(Math.ceil(againAt / 60_000) * 60_000)}.</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <Disclosure className="border-t border-border pt-2" contentClassName="pb-0" label="Texts" hint={countWords(setup.texts)} open={list.open} onOpenChange={(open) => setList((old) => ({ ...old, open }))}>
        <WhatsappTexts texts={setup.texts} />
      </Disclosure>
    </>
  );
}
