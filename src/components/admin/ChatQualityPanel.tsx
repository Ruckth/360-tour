import { useState } from "react";
import { useQuery, useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { errorText } from "@/shared/format/errors";

function waitMinutes(ms: number | null) {
  return ms === null ? "—" : `${Math.round(ms / 60000)} min`;
}

function QualityNumbers() {
  const data = useQuery(api.messaging.adminChat.chatQuality);
  if (!data) return <p role="status">Loading measurements…</p>;
  const rows = [
    ["Automated answers", `${data.answered} / ${data.sampled} inbound turns`],
    ["Guests who wrote again within 24 hours", `${data.repeated} / ${data.observedAnswers} answers observed for a full day`],
    ["Evidence supported the answer", `${data.supported} / ${data.reviewed} desk reviews`],
    ["Staff response time after escalation", `Median ${waitMinutes(data.waitP50)} · p90 ${waitMinutes(data.waitP90)} (${data.completedWaits} of ${data.handoffs} escalations)`],
    ["Possible duplicate replies", String(data.duplicateAnswers)],
    ["Uncertain deliveries", String(data.uncertain)],
    ["Failed deliveries", String(data.failed)],
    ["New questions resolved with an approved fact", `${data.unknowns.resolvedWithFact} / ${data.unknowns.sampled}${data.unknowns.capped ? " most recent" : ""} logged questions`],
  ];
  return <><p className="text-sm text-muted-foreground">Last seven days. Showing the latest {data.sampled} inbound turns, up to {data.limit}. Follow-ups can include new questions.</p>
    <dl className="divide-y">{rows.map(([label, value]) => <div key={label} className="grid grid-cols-2 gap-3 py-2 text-sm"><dt>{label}</dt><dd className="font-medium">{value}</dd></div>)}</dl></>;
}

/** No trigger of its own: the Chats ⋯ menu opens it and takes focus back on close. */
export function ChatQualityPanel({ open, onOpenChange, onCloseAutoFocus }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-h-[85dvh] overflow-y-auto" onCloseAutoFocus={onCloseAutoFocus}><DialogTitle>Chat quality</DialogTitle><DialogDescription>Response times, delivery exceptions and evidence reviews.</DialogDescription>{open && <QualityNumbers />}</DialogContent></Dialog>;
}

function ReviewButtons({messageId}: {messageId: Id<"messages">}) {
  const save = useMutation(api.messaging.adminChat.reviewAnswerEvidence);
  const [status,setStatus] = useState("");
  const [busy,setBusy] = useState(false);
  async function review(supported: boolean) {
    setBusy(true);
    try { await save({messageId, supported}); setStatus(supported ? "Recorded as supported." : "Recorded as unsupported."); }
    catch (error) { setStatus(errorText(error, "Could not save the review.")); }
    finally { setBusy(false); }
  }
  return <><p className="text-xs">Does the available evidence support the most recent automated answer?</p><div className="flex gap-2">{[true,false].map(supported => <Button type="button" variant="secondary" size="sm" key={String(supported)} disabled={busy} onClick={() => void review(supported)}>{supported ? "Supported" : "Unsupported"}</Button>)}</div><p role="status" className="text-xs">{status}</p></>;
}

export function AnswerEvidenceReview({messageId}: {messageId: Id<"messages">}) {
  const [open,setOpen] = useState(false);
  return <details className="grid gap-2" onToggle={event => setOpen(event.currentTarget.open)}><summary className="cursor-pointer text-sm font-medium">Review answer evidence</summary>{open && <ReviewButtons messageId={messageId} />}</details>;
}
