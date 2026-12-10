import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { addDays } from "convex/shared/dates";
import { useMutation, useQuery } from "convex/react";
import { useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { errorCode } from "@/lib/account/account-format";
import { formatDate } from "@/shared/format";
import { useLocale, useTranslations } from "use-intl";
import { LoadingBlock, Notice, SectionTitle } from "./AccountParts";
import { useResortToday } from "./useResortToday";

type Actions = NonNullable<FunctionReturnType<typeof api.pos.guestBookingActions.bookingActions>>;
type RequestKind = "cancel" | "change";

const MESSAGE_MAX = 500;
const STAY_NIGHTS_MAX = 60;

/**
 * Change or cancel one of the signed-in guest's own bookings (My bookings detail). Cancels itself only
 * what the server says the guest may (`cancel === "self"`: unpaid, unconfirmed, nothing attached);
 * everything else is sent to the resort as a request. Never shows a refund amount or a moved date it
 * has not got from the resort. Renders nothing for a booking the server does not answer (not theirs).
 */
export function GuestBookingActions({ bookingKey }: { bookingKey: string }) {
  const t = useTranslations("AccountBookingActions");
  const actions = useQuery(api.pos.guestBookingActions.bookingActions, { key: bookingKey });
  const [dialog, setDialog] = useState<null | "selfCancel" | RequestKind>(null);
  const [done, setDone] = useState("");
  if (actions === undefined) return <LoadingBlock lines={1} label={t("loading")} />;
  if (actions === null) return null;
  const nothing = actions.cancel === "unavailable" && actions.change === "unavailable";
  return (
    <section aria-labelledby="bd-actions" data-testid="booking-actions">
      <SectionTitle id="bd-actions">{t("title")}</SectionTitle>
      <div className="grid gap-3 py-2">
        <p role="status" aria-live="polite" className="text-sm font-semibold text-foreground empty:hidden">{done}</p>
        <RequestNotices actions={actions} />
        {actions.blocker ? <p className="text-sm text-foreground" data-testid="booking-actions-why">{t(`why.${actions.blocker}`)}</p> : null}
        {!nothing ? (
          <div className="flex flex-wrap gap-3">
            {actions.change === "request" && !actions.requests.change ? (
              <Button variant="outline" className="min-h-11" onClick={() => setDialog("change")}>
                {actions.kind === "stay" ? t("askChangeDates") : t("askChangeTime")}
              </Button>
            ) : null}
            {actions.cancel === "self" ? (
              <Button variant="destructive" className="min-h-11" onClick={() => setDialog("selfCancel")}>{t("cancelBooking")}</Button>
            ) : (actions.cancel === "request" || actions.cancel === "wait") && !actions.requests.cancel ? (
              <Button variant="outline" className="min-h-11" onClick={() => setDialog("cancel")}>{t("askCancel")}</Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {dialog === "selfCancel" ? (
        <SelfCancelDialog
          actions={actions}
          onClose={() => setDialog(null)}
          onDone={() => { setDialog(null); setDone(t("cancelledDone")); }}
        />
      ) : null}
      {dialog === "cancel" || dialog === "change" ? (
        <RequestDialog
          kind={dialog}
          actions={actions}
          onClose={() => setDialog(null)}
          onDone={(already) => { setDialog(null); setDone(already ? t("alreadyRequested") : t("requestSent")); }}
        />
      ) : null}
    </section>
  );
}

function RequestNotices({ actions }: { actions: Actions }) {
  const t = useTranslations("AccountBookingActions");
  const locale = useLocale();
  const rows = (["cancel", "change"] as const).flatMap((kind) => {
    const request = actions.requests[kind];
    return request ? [{ kind, request }] : [];
  });
  if (!rows.length) return null;
  return (
    <>
      {rows.map(({ kind, request }) => (
        <Notice key={kind}>
          {t(request.state === "in_progress" ? `requestInProgress.${kind}` : `requestOpen.${kind}`, { date: formatDate(request.at, { locale }) })}
        </Notice>
      ))}
    </>
  );
}

function failureText(t: ReturnType<typeof useTranslations>, failure: unknown) {
  const code = errorCode(failure);
  if (code === "STALE") return t("errors.stale");
  if (code === "NOT_ELIGIBLE") return t("errors.notEligible");
  if (code === "NOT_FOUND" || code === "GUEST_NOT_LINKED") return t("errors.notFound");
  if (code === "TOO_MANY_REQUESTS") return t("errors.tooMany");
  return t("errors.failed");
}

function SelfCancelDialog({ actions, onClose, onDone }: { actions: Actions; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("AccountBookingActions");
  const cancel = useMutation(api.pos.guestBookingActions.cancelBooking);
  // Snapshot the revision the guest opened the confirmation dialog against so a live update cannot bypass STALE.
  const [expectedRevision] = useState(() => actions.revision);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const keep = useRef<HTMLButtonElement>(null);
  async function confirm() {
    setPending(true);
    setError("");
    try {
      await cancel({ key: actions.key, expectedRevision });
      onDone();
    } catch (failure) {
      setError(failureText(t, failure));
    } finally {
      setPending(false);
    }
  }
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !pending) { setError(""); onClose(); } }}>
      <DialogContent onOpenAutoFocus={(event) => { event.preventDefault(); keep.current?.focus(); }}>
        <DialogHeader>
          <DialogTitle>{t("cancelTitle")}</DialogTitle>
          <DialogDescription>{t("cancelBody")}</DialogDescription>
        </DialogHeader>
        {actions.policy ? <p className="whitespace-pre-line text-sm text-foreground">{actions.policy}</p> : null}
        {error ? <Notice tone="warn" role="alert">{error}</Notice> : null}
        <DialogFooter>
          <Button ref={keep} variant="outline" className="min-h-11" disabled={pending} onClick={onClose}>{t("keepBooking")}</Button>
          <Button variant="destructive" className="min-h-11" disabled={pending} aria-busy={pending} onClick={() => void confirm()}>
            {pending ? t("cancelling") : t("cancelBooking")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RequestDialog({ kind, actions, onClose, onDone }: { kind: RequestKind; actions: Actions; onClose: () => void; onDone: (already: boolean) => void }) {
  const t = useTranslations("AccountBookingActions");
  const today = useResortToday();
  const send = useMutation(api.pos.guestBookingActions.requestBookingChange);
  const ids = { message: useId(), from: useId(), to: useId(), error: useId() };
  const [message, setMessage] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const stay = actions.kind === "stay";
  const dates = kind === "change";

  function invalid(): string | null {
    const text = message.trim();
    if (text.length > MESSAGE_MAX) return t("errors.messageLong", { max: MESSAGE_MAX });
    if (!dates) return null;
    if (!from && !to) return text.length >= 3 ? null : t("errors.sayWhat");
    if (!from) return t("errors.chooseFrom");
    if (from < today) return t("errors.past");
    if (stay) {
      if (!to || to <= from) return t("errors.checkoutAfter");
      if (to > addDays(from, STAY_NIGHTS_MAX)) return t("errors.tooLong", { nights: STAY_NIGHTS_MAX });
    }
    return null;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = invalid();
    setError(problem ?? "");
    if (problem) return;
    setPending(true);
    try {
      const result = await send({
        key: actions.key, kind, message: message.trim(),
        preferredFrom: dates && from ? from : null, preferredTo: dates && stay && to ? to : null,
      });
      onDone(result.state === "already_requested");
    } catch (failure) {
      setError(failureText(t, failure));
    } finally {
      setPending(false);
    }
  }

  const describedBy = error ? ids.error : undefined;
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !pending) onClose(); }}>
      <DialogContent>
        <form onSubmit={(event) => void submit(event)} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{kind === "cancel" ? t("askCancelTitle") : stay ? t("askChangeDatesTitle") : t("askChangeTimeTitle")}</DialogTitle>
            <DialogDescription>{kind === "cancel" ? t("askCancelBody") : t("askChangeBody")}</DialogDescription>
          </DialogHeader>
          {kind === "cancel" && actions.policy ? <p className="whitespace-pre-line text-sm text-foreground">{actions.policy}</p> : null}
          {dates ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor={ids.from}>{stay ? t("newCheckIn") : t("newDate")}</Label>
                <Input id={ids.from} type="date" min={today} value={from} onChange={(event) => setFrom(event.target.value)} aria-describedby={describedBy} className="min-h-11" />
              </div>
              {stay ? (
                <div className="grid gap-1.5">
                  <Label htmlFor={ids.to}>{t("newCheckOut")}</Label>
                  <Input id={ids.to} type="date" min={from || today} value={to} onChange={(event) => setTo(event.target.value)} aria-describedby={describedBy} className="min-h-11" />
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor={ids.message}>{dates ? t("messageLabelChange") : t("messageLabelCancel")}</Label>
            <Textarea id={ids.message} value={message} maxLength={MESSAGE_MAX} rows={4} onChange={(event) => setMessage(event.target.value)} aria-describedby={describedBy} />
          </div>
          {error ? <div id={ids.error}><Notice tone="warn" role="alert">{error}</Notice></div> : null}
          <p className="text-sm text-muted-foreground">{t("requestPromise")}</p>
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" disabled={pending} onClick={onClose}>{t("close")}</Button>
            <Button type="submit" className="min-h-11" disabled={pending} aria-busy={pending}>{pending ? t("sending") : t("sendRequest")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
