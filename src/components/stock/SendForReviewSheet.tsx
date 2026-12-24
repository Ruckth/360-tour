import { useConvex, useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Callout, EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { Button, ButtonLink } from "@/components/ui/button";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { staffTime } from "@/shared/format/dates";
import { newStockText, type CountHeader } from "./count-display";
import { countError, type CountCopy } from "./count-errors";
import type { CountAutosave } from "./use-count-autosave";
import { useOpeningGuard } from "./use-opening-guard";

/**
 * Send for review. Counts lock once sent. A whole-branch count needs every line, or goes as a
 * partial count (uncounted items stay as they are, and it won't unlock Block). Partial scopes need
 * one counted line. Nothing is sent while a count on this phone hasn't reached the server, or while offline.
 */
export function SendForReviewSheet({ t, branchId, branchName, header: live, autosave, onClose }: {
  t: CountCopy; branchId: Id<"branches">; branchName: string; header: CountHeader; autosave: CountAutosave; onClose: () => void;
}) {
  const convex = useConvex();
  const client = useRef(convex);
  useEffect(() => { client.current = convex; });
  const sendCountForReview = useMutation(api.commerce.stockCount.sendCountForReview);
  const [busy, setBusy] = useState(false);
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [failure, setFailure] = useState<{ code?: string; text: string } | null>(null);
  const { unsaved, invalid, savedAt, saving } = autosave.status;
  const offline = !autosave.online;
  // A save that failed may still have reached the server. Once nothing waits on the phone and no save is on
  // its way, the round is read again (after the last save landed) before Send unlocks, so the send never
  // rests on numbers from before.
  const settled = !offline && unsaved === 0 && !saving;
  const [reread, setReread] = useState<{ after: number | null; header: CountHeader | null } | null>(null);
  // Each time it settles again, it reads again: an earlier read never unlocks Send.
  const [wasSettled, setWasSettled] = useState(settled);
  if (wasSettled !== settled) {
    setWasSettled(settled);
    if (!settled) setReread(null);
  }
  useEffect(() => {
    if (!settled) return;
    let current = true;
    const after = savedAt;
    client.current.query(api.commerce.stockCount.countSession, { branchId, sessionId: live._id }).then(
      (latest) => { if (current) setReread({ after, header: latest }); },
      () => { if (current) setReread({ after, header: null }); },
    );
    return () => { current = false; };
  }, [settled, savedAt, branchId, live._id]);
  const checked = reread !== null && reread.after === savedAt;
  const header = reread?.header && reread.header.revision > live.revision ? reread.header : live;
  const { totals } = header;
  const recount = header.state === "recount";
  const wholeBranch = header.scope.kind === "branch";
  const left = Math.max(0, totals.lines - totals.counted);
  const newStock = totals.newStock;
  const blocked = offline || unsaved > 0 || invalid > 0 || !checked;
  // Sending locks the counts: the second half of a double tap on the button that opened this must not send.
  const justOpened = useOpeningGuard(!blocked);
  // A whole-branch count sent in full: every line counted, nothing new uncounted, not cut at the cap.
  // The server's refusal wins over totals that may be a moment old.
  const refused = failure?.code === "COUNT_NEW_STOCK" || failure?.code === "COUNT_NOT_FINISHED" ? failure : null;
  const needsPartial = wholeBranch && !recount && (left > 0 || newStock > 0 || header.partial || refused !== null);

  const markSent = () => setSentAt(Date.now());
  const send = async (asPartial: boolean) => {
    if (busy || blocked) return;
    setBusy(true);
    setFailure(null);
    try {
      await sendCountForReview({ branchId, sessionId: header._id, ...(asPartial ? { asPartial: true } : {}) });
      markSent();
    } catch (error) {
      setFailure(countError(t, error, "send.couldNotSend"));
    } finally {
      setBusy(false);
    }
  };

  const title = recount ? t("send.recountTitle") : t("send.title");
  const footer = (children: ReactNode) => (
    <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">{children}</div>
  );

  if (sentAt !== null) {
    return (
      <EditorSheet open onClose={onClose} header={<SheetTitle>{t("send.sentTitle", { time: staffTime(sentAt) })}</SheetTitle>}>
        <div className="grid content-start gap-3 px-5 py-4 sm:px-6" data-testid="send-count">
          <Callout tone="success" role="status">{recount ? t("send.recountSent") : t("send.sent")}</Callout>
        </div>
        {footer(<ButtonLink href="/admin/stock/counts" className="min-h-11">{t("send.backToCounts")}</ButtonLink>)}
      </EditorSheet>
    );
  }

  let body: ReactNode;
  /** The send button, if this state has one; a partial send sits beside "Count them". */
  let sendAs: { label: string; asPartial?: boolean } | null = null;

  if (recount) {
    body = <p className="text-sm">{t("send.recountReady")}</p>;
    sendAs = { label: t("send.sendRecount") };
  } else if (needsPartial) {
    body = (
      <div className="grid gap-2 text-sm">
        <p className="font-medium">
          {header.partial ? t("send.capped")
            : newStock > 0 ? t("send.newStock", { total: newStockText(newStock) })
              : left > 0 ? t("send.notFinished", { total: totals.lines }) : refused?.text}
        </p>
        <p className="text-muted-foreground">{t("send.partialNote")}</p>
      </div>
    );
    sendAs = { label: t("send.asPartial"), asPartial: true };
  } else if (wholeBranch) {
    body = (
      <div className="grid gap-2 text-sm">
        <p className="font-medium">{t("send.allCounted", { count: totals.lines })}</p>
        {!header.blind && totals.changed !== undefined ? <p className="text-muted-foreground">{t("send.differences", { count: totals.changed, total: totals.overRule ?? 0 })}</p> : null}
        <p className="text-muted-foreground">{t("send.locks")}</p>
      </div>
    );
    sendAs = { label: t("send.send") };
  } else if (totals.counted === 0) {
    body = <p className="text-sm font-medium">{t("send.nothingCounted")}</p>;
  } else {
    body = (
      <div className="grid gap-2 text-sm">
        <p className="font-medium">{t("send.someCounted", { count: totals.counted, total: totals.lines })}</p>
        {left > 0 ? <p className="text-muted-foreground">{t("send.restStay", { count: left })}</p> : null}
        <p className="text-muted-foreground">{t("send.locks")}</p>
      </div>
    );
    sendAs = { label: t("send.sendSome", { count: totals.counted }) };
  }
  const partial = sendAs?.asPartial === true;
  const actions = (
    <>
      {partial ? null : <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={onClose}>{t("send.keepCounting")}</Button>}
      {sendAs ? (
        <Button type="button" variant={partial ? "outline" : "default"} className="min-h-11" disabled={busy || blocked} onClick={() => { if (!justOpened()) void send(partial); }}>
          {busy ? <Spinner label={sendAs.label} className="text-current" /> : null}
          {sendAs.label}
        </Button>
      ) : null}
      {partial ? (
        <Button type="button" className="min-h-11" disabled={busy} onClick={onClose}>
          {header.partial ? t("send.keepCounting") : t("send.countThem")}
        </Button>
      ) : null}
    </>
  );

  return (
    <EditorSheet
      open
      onClose={() => { if (!busy) onClose(); }}
      header={<><SheetTitle>{title}</SheetTitle><SheetDescription>{t("sheet.title", { branch: branchName })}</SheetDescription></>}
    >
      <div className="grid content-start gap-3 px-5 py-4 sm:px-6" data-testid="send-count">
        {offline ? <Callout tone="warning" role="alert">{t("offline.sendBlocked")}</Callout> : null}
        {unsaved > 0 ? (
          <Callout
            tone="warning"
            role="alert"
            title={t("send.unsaved", { count: unsaved })}
            action={autosave.status.failed && !offline ? <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => void autosave.retry()}>{t("save.retry")}</Button> : undefined}
          >
            {t("send.unsavedHint")}
          </Callout>
        ) : null}
        {invalid > 0 ? <Callout tone="danger" role="alert">{t("send.fixFirst", { count: invalid })}</Callout> : null}
        {failure && !refused ? <Callout tone="danger" role="alert">{failure.text}</Callout> : null}
        {body}
        {!offline && unsaved > 0 ? <p className="text-sm text-muted-foreground">{t("send.waitForSave")}</p> : null}
        {settled && !checked ? <p className="text-sm text-muted-foreground" role="status" data-testid="send-checking">{t("send.checking")}</p> : null}
      </div>
      {footer(actions)}
    </EditorSheet>
  );
}
