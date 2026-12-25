import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useForToday } from "@/components/admin/customers/use-for-today";
import type { Id } from "convex/_generated/dataModel";
import { PAPER_REASON_MAX, type PaperStep } from "convex/shared/papers";
import { FilePlus2, Pencil, Printer, QrCode as QrIcon, ReceiptText, Send, XCircle } from "lucide-react";
import { useCallback, useRef, useState, type ComponentType } from "react";
import { flushSync } from "react-dom";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { PaperDocument } from "@/components/receipt/PaperDocument";
import { PAPER_TITLES, paperDay, paperTotal } from "@/components/receipt/paper-words";
import { paperPrintCss } from "@/components/receipt/print-paper";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { ReasonField } from "@/components/ui/reason-field";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Toast, useToast } from "@/components/ui/toast";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { staffDateTime } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import type { PaperViewProps } from "../types";
import { useOperationKey } from "../use-operation-key";
import MakePaper, { FormButtons, type MadePaper } from "./MakePaper";
import SendRow from "../money/pieces/SendRow";
import { MoreMenu } from "@/components/ui/more-menu";
import { sendAddress, type Paper as MoneyPaper } from "../money/model";
import { eventWords } from "./pieces/event-words";
import SendPaper, { PaperCode, type Paper, type PaperRef, type SendWay } from "./SendPaper";

type View = "paper" | "send" | "taxInvoice" | "creditNote" | "replace" | "cancel" | "skipCredit";
type Mark = "original" | "copy";
const STATUS = { replaced: "Replaced", cancelled: "Cancelled" } as const;
const FORM_TITLE: Record<Exclude<View, "paper">, string> = { send: "Send", taxInvoice: "Make a tax invoice", creditNote: "Make a credit note", replace: "Fix the name or address", cancel: "Cancel", skipCredit: "No credit note needed" };

const nameOf = (paper: Paper) => `${PAPER_TITLES[paper.kind][0]} ${paper.number ?? ""}`.trim();
/** One receipt, invoice, tax invoice or credit note: look at it, print it, send it, and what else can be done with it now. */
export default function PaperView({ customerId: asker, paper: asked, onClose, actions, details, history }: PaperViewProps) {
  const askedKey = JSON.stringify(asked);
  // Papers opened from this one (the new one, the one it replaced). Another paper from the page starts over.
  const [moved, setMoved] = useState<{ from: string; ref: PaperRef } | null>(null);
  const [view, setView] = useState<View>("paper"), [typed, setTyped] = useState(false), [way, setWay] = useState<SendWay | undefined>(undefined);
  const ref = moved?.from === askedKey ? moved.ref : asked;
  const found = useQuery(api.pos.taxDocuments.get, useForToday({ paper: ref }));
  const toast = useToast();
  const { confirmDiscard } = useUnsavedGuard(typed);
  const show = (next: View) => { setView(next); setTyped(false); };
  const openRef = (to: PaperRef) => { setMoved({ from: askedKey, ref: to }); show("paper"); };
  const open = (documentId: Id<"taxDocuments">) => openRef({ documentId });
  const send = (chosen?: SendWay) => { setWay(chosen); show("send"); };
  const made = (paper: MadePaper) => { toast.show(`${paper.documentNumber} is made.`); open(paper.documentId); };
  // On a paper of nobody there is no one to make a tax invoice for, and the server offers none.
  const paper = found?.paper, customerId = asker ?? found?.customerId;
  const leave = async (then: () => void) => { if (await confirmDiscard()) then(); };

  return (
    <Sheet open onOpenChange={(next) => { if (!next) void leave(onClose); }}>
      <SheetContent className="w-full max-w-full sm:w-[min(46rem,calc(100vw-2rem))] sm:max-w-none" header={(
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <SheetTitle className="min-w-0 [overflow-wrap:anywhere]">{!paper ? "Paper" : view === "paper" ? nameOf(paper) : view === "send" || view === "cancel" ? `${FORM_TITLE[view]} ${paper.number ?? ""}` : FORM_TITLE[view]}</SheetTitle>
            {paper && paper.status !== "issued" ? <Badge variant="muted">{STATUS[paper.status]}</Badge> : null}
          </div>
          <SheetDescription>{paper ? `${paper.buyer?.name ?? "Walk-in customer"}, ${paperDay(paper.at, "en")}` : "Opening the paper."}</SheetDescription>
        </>
      )}>
        {!paper || !found ? <SkeletonRows label="Loading paper" rows={6} /> : view === "paper" ? (
          <div className="grid gap-4">
            {actions}
            <PaperPage key={JSON.stringify(ref)} paper={paper} size={found.size} history={history} onView={show} onSend={send} onOpen={open} onRefundPaper={(snapshotId) => openRef({ snapshotId })} />
            {details}
          </div>
        ) : (
          <div onInput={() => setTyped(true)}>
            {view === "send" ? <SendPaper paper={paper} start={way} onBack={() => show("paper")} /> : null}
            {view === "taxInvoice" && customerId && "snapshotId" in paper.ref ? <MakePaper renews={paper.renews} customerId={customerId} task={{ kind: "taxInvoice", snapshotId: paper.ref.snapshotId }} person={paper.buyer} onDone={made} onCancel={() => void leave(() => show("paper"))} /> : null}
            {view === "replace" && customerId && "documentId" in paper.ref ? <MakePaper renews={paper.renews} customerId={paper.payerChanged?.customerId ?? customerId} task={{ kind: "replace", documentId: paper.ref.documentId, revision: paper.revision, language: paper.language, newPayer: paper.payerChanged !== null }} person={paper.payerChanged ? null : paper.buyer} onDone={made} onCancel={() => void leave(() => show("paper"))} /> : null}
            {view === "creditNote" || view === "cancel" || view === "skipCredit" ? <ReasonForm paper={paper} view={view} onMade={made} onCancelled={() => { toast.show(view === "cancel" ? `${paper.number} is cancelled.` : "Noted. This refund stays without a credit note."); show("paper"); }} onBack={() => void leave(() => show("paper"))} /> : null}
          </div>
        )}
        <Toast {...toast} />
      </SheetContent>
    </Sheet>
  );
}

function PaperPage({ paper, size, history, onView, onSend, onOpen, onRefundPaper }: {
  paper: Paper; size: "a4" | "80" | "58"; history?: readonly MoneyPaper[]; onView: (view: View) => void; onSend: (way?: SendWay) => void;
  onOpen: (id: Id<"taxDocuments">) => void; onRefundPaper: (id: Id<"receiptSnapshots">) => void;
}) {
  const key = useOperationKey(), record = useMutation(api.pos.taxDocuments.printed), send = useMutation(api.pos.taxDocuments.sendLink), stop = useMutation(api.pos.taxDocuments.stopLink);
  // The roll is cut to the paper's own length, also when the browser's own print command is used.
  const [height, setHeight] = useState(0);
  const sheet = useCallback((element: HTMLElement) => {
    const observer = new ResizeObserver(() => setHeight(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // What is being printed now. At any other time the paper says "Copy", so the browser's own print command never gives a second original.
  const [printing, setPrinting] = useState<Mark | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [secret, setSecret] = useState<string | null>(null);
  const prints = useRef(0), { actions, events } = paper;

  async function print() {
    const mark = actions.print;
    setBusy(true);
    setError("");
    try {
      await record({ paper: paper.ref, copy: mark, operationKey: key([paper.ref, mark, prints.current]) });
      prints.current++;
      flushSync(() => setPrinting(mark));
      window.addEventListener("afterprint", () => setPrinting(null), { once: true });
      window.print();
    } catch (failure) {
      setError(errorText(failure, "The print was not noted, so nothing was printed. Try again."));
    }
    setBusy(false);
  }
  async function showCode() {
    if (secret) return setSecret(null);
    setBusy(true);
    setError("");
    try {
      setSecret((await send({ paper: paper.ref, channel: "qr", operationKey: crypto.randomUUID() })).secret);
    } catch (failure) {
      setError(errorText(failure, "The code was not made. Try again."));
    }
    setBusy(false);
  }
  async function stopLink(linkId: Id<"receiptLinks">) {
    setBusy(true);
    setError("");
    try {
      await stop({ paper: paper.ref, linkId, operationKey: key(["stop", linkId]) });
      setSecret(null);
    } catch (failure) {
      setError(errorText(failure, "The link still works. Try again."));
    }
    setBusy(false);
  }
  const last = events[0];
  // One way to send: one tap to the address on file, and every other way in the menu beside it.
  const address = actions.send?.ok ? sendAddress(paper, history ?? [paper]) : null;
  return (
    <div className="grid gap-4">
      <style>{paperPrintCss(size, height)}</style>
      {paper.status !== "issued" ? (
        <Alert variant="warning" role="status" className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 basis-56">{paper.status === "replaced" ? "A newer paper took its place." : "This paper no longer counts."}{paper.over ? <> {paper.over.reason ? `${paper.over.reason}. ` : ""}<span className="text-muted-foreground">{paper.over.by}, {staffDateTime(paper.over.at)}</span></> : null}</p>
          {paper.replacedBy ? <Button type="button" size="sm" variant="outline" onClick={() => onOpen(paper.replacedBy!)}>Open the new one</Button> : null}
        </Alert>
      ) : null}
      {paper.payerChanged ? <Alert variant="warning" role="status">Someone else is named as the payer of this sale now. This tax invoice still has the first name on it, so make a new one for the person who paid.</Alert> : null}
      {paper.billState === "closed" ? <Alert variant="warning" role="status">The bill was changed or cancelled, so this invoice is closed. It can’t be sent. Make a new one if there is still something to pay.</Alert> : null}
      <div role="group" aria-label="Give it to the customer" className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy} onClick={() => void print()}><Printer aria-hidden className="size-4" />{actions.print === "copy" ? "Print a copy" : "Print"}</Button>
        {address ? <>
          <SendRow paper={paper} all={history ?? [paper]} onOpen={() => onSend()} />
          <MoreMenu label="Other ways to send" align="start" items={otherWays(address.way).map(([way, label]) => ({ label, onSelect: () => onSend(way) }))} />
        </> : actions.send ? <Button type="button" variant="outline" disabled={!actions.send.ok} onClick={() => onSend()}><Send aria-hidden className="size-4" />Send</Button> : null}
        {actions.send ? <Button type="button" variant="outline" aria-pressed={secret !== null} disabled={busy || (!actions.send.ok && !secret)} onClick={() => void showCode()}><QrIcon aria-hidden className="size-4" />{secret ? "Hide the code" : "Show a code"}</Button> : null}
      </div>
      {actions.send && !actions.send.ok && paper.status === "issued" && paper.billState !== "closed" ? <p className="text-sm text-muted-foreground">{actions.send.why}</p> : null}
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {secret ? <PaperCode secret={secret} thai={paper.language === "th"} /> : null}
      {paper.refunded > 0 ? (
        <div data-testid="paper-refunds" className="grid gap-2 rounded-lg border border-border p-3 text-sm">
          <p className="font-medium tabular-nums">{paperTotal(paper.refunded, paper.currency)} refunded</p>
          {paper.refunds.map((refund) => (
            <div key={refund.snapshotId} className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 tabular-nums">{paperTotal(refund.total, paper.currency)}, {staffDateTime(refund.at)}</span>
              <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => onRefundPaper(refund.snapshotId)}>Open refund receipt</Button>
            </div>
          ))}
        </div>
      ) : null}
      <div className="rounded-lg border border-border bg-muted p-2 sm:p-4"><PaperDocument ref={sheet} paper={paper} size={size} mark={printing ?? "copy"} /></div>
      <div className="grid gap-2 empty:hidden">
        <Step icon={FilePlus2} label="Make a tax invoice" step={actions.taxInvoice} live={paper.status === "issued"} onClick={() => onView("taxInvoice")} />
        <Step icon={ReceiptText} label="Make a credit note" step={actions.creditNote} live={paper.status === "issued"} onClick={() => onView("creditNote")} />
        <Step icon={XCircle} label="No credit note needed" step={actions.skipCredit} live={paper.status === "issued"} onClick={() => onView("skipCredit")} />
        {paper.noCredit ? <p className="px-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">No credit note needed: {paper.noCredit.reason}. {paper.noCredit.by}, {staffDateTime(paper.noCredit.at)}</p> : null}
        <Step icon={Pencil} label={paper.payerChanged ? "Make it for the person who paid" : "Fix the name or address"} step={actions.replace} live={paper.status === "issued"} onClick={() => onView("replace")} />
        <Step icon={XCircle} label="Cancel this paper" step={actions.cancel} live={paper.status === "issued"} onClick={() => onView("cancel")} />
        {paper.replaces ? <Button type="button" variant="outline" className="h-auto min-h-11 justify-start whitespace-normal text-left" onClick={() => onOpen(paper.replaces!)}>Open {paper.replacesNumber}, the one it replaced</Button> : null}
        {paper.creditFor ? <Button type="button" variant="outline" className="h-auto min-h-11 justify-start whitespace-normal text-left" onClick={() => onOpen(paper.creditFor!)}>Open {paper.correction?.number ?? "the first paper"}</Button> : null}
      </div>
      <Disclosure label="History" hint={last ? `${eventWords(last)}, ${staffDateTime(last.at)}` : undefined}>
        <ul className="grid gap-2 pt-2 text-sm">
          {events.map((event, index) => (
            <li key={index} className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">{eventWords(event)} <span className="text-muted-foreground">{event.by}, {staffDateTime(event.at)}</span></span>
              {event.kind !== "sent" ? null : event.link === "stopped" ? <span className="text-muted-foreground">No longer works</span> : actions.send ? <Button type="button" size="sm" variant="outline" className="min-h-11" disabled={busy} onClick={() => void stopLink(event.linkId!)}>Stop this link</Button> : null}
            </li>
          ))}
          <li className="[overflow-wrap:anywhere]">Made <span className="text-muted-foreground">{paper.by ?? "Online payment"}, {staffDateTime(paper.at)}</span></li>
        </ul>
      </Disclosure>
    </div>
  );
}

const OTHER_WAYS: [SendWay, string][] = [["whatsapp", "WhatsApp"], ["email", "Email"], ["line", "LINE"], ["copy", "Copy link"]];
/** The ways beside the one-tap one; its own way is there for another address. */
const otherWays = (used: "email" | "whatsapp") => OTHER_WAYS.map(([way, label]): [SendWay, string] => [way, way !== used ? label : way === "email" ? "Another email address" : "Another WhatsApp number"]);

/** One thing to do with the paper; when it can't be done now, the reason in its place. */
function Step({ icon: Icon, label, step, live, onClick }: { icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>; label: string; step: PaperStep; live: boolean; onClick: () => void }) {
  // A paper that no longer counts says so once, at the top.
  if (!step || (!step.ok && !live)) return null;
  if (!step.ok) return <p className="flex items-start gap-2 px-1 text-sm text-muted-foreground"><Icon aria-hidden className="mt-0.5 size-4 shrink-0" /><span className="min-w-0">{label}: {step.why}</span></p>;
  return <Button type="button" variant="outline" className="h-auto min-h-11 justify-start whitespace-normal text-left" onClick={onClick}><Icon aria-hidden className="size-4 shrink-0" />{label}</Button>;
}

const REASON_WORDS = {
  creditNote: { ask: "Why was the money given back?", chips: ["Service not given", "Goods returned", "Wrong amount"], note: "The reason is printed on the credit note.", save: "Make credit note" },
  cancel: { ask: "Why is it cancelled?", chips: ["Made by mistake", "Wrong details", "Guest changed plan"], note: "The paper stays on the list, marked as cancelled, and keeps its number. No money moves. Take back a printed one.", save: "Cancel this paper" },
  skipCredit: { ask: "Why does this refund need no credit note?", chips: ["Agreed with the accountant", "Made by hand"], note: "Your name and the reason stay on the refund. A new tax invoice for this sale still makes its credit note.", save: "No credit note needed" },
} as const;
function ReasonForm({ paper, view, onMade, onCancelled, onBack }: { paper: Paper; view: "creditNote" | "cancel" | "skipCredit"; onMade: (paper: MadePaper) => void; onCancelled: () => void; onBack: () => void }) {
  const key = useOperationKey(), credit = useMutation(api.pos.taxDocuments.creditFor), cancel = useMutation(api.pos.taxDocuments.cancel), skip = useMutation(api.pos.taxDocuments.skipCredit);
  const [reason, setReason] = useState(view === "creditNote" ? paper.reason ?? "" : ""), [busy, setBusy] = useState(false), [error, setError] = useState(""), words = REASON_WORDS[view];
  async function save() {
    const why = reason.trim();
    if (!why) return setError("Say why.");
    setBusy(true);
    setError("");
    try {
      const operationKey = key([view, paper.ref, paper.revision, why]);
      if (view === "creditNote" && "snapshotId" in paper.ref) return onMade(await credit({ refundSnapshotId: paper.ref.snapshotId, reason: why, operationKey }));
      if (view === "skipCredit" && "snapshotId" in paper.ref) {
        await skip({ refundSnapshotId: paper.ref.snapshotId, reason: why, operationKey });
        return onCancelled();
      }
      if (view === "cancel" && "documentId" in paper.ref) {
        await cancel({ documentId: paper.ref.documentId, expectedRevision: paper.revision, reason: why, operationKey });
        return onCancelled();
      }
    } catch (failure) {
      setError(errorText(failure, "Nothing changed. Try again."));
    }
    setBusy(false);
  }
  return (
    <form className="grid gap-5" onSubmit={(event) => { event.preventDefault(); if (!busy) void save(); }}>
      <ReasonField chipsLabel="Quick reasons" label={words.ask} value={reason} onChange={setReason} maxLength={PAPER_REASON_MAX} chips={words.chips} />
      <p className="text-sm text-muted-foreground">{view === "cancel" && paper.kind === "creditNote" ? `${words.note} The refund then has no credit note, so it stays on the list in Settings, Receipts until someone makes one or says it needs none.` : words.note}</p>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <FormButtons busy={busy} destructive={view === "cancel"} label={words.save} onCancel={onBack} />
    </form>
  );
}
