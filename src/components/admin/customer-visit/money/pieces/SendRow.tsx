import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import { cleanSendTo } from "convex/shared/papers";
import { ExternalLink, Printer, Send } from "lucide-react";
import { useState } from "react";
import { PAPER_TITLES } from "@/components/receipt/paper-words";
import { Button } from "@/components/ui/button";
import { buildEmailHref, buildWhatsAppHref } from "@/lib/contact-links";
import { errorText } from "@/shared/format/errors";
import { useOperationKey } from "../../use-operation-key";
import { linkOf, paperMessage } from "../../papers/SendPaper";
import { addressWords, paperName, sendAddress, type Paper } from "../model";

/**
 * One tap sends the row's paper to the address on the button. Without an address the paper opens, where
 * one can be typed. With sending switched off the button says to print instead.
 */
export default function SendRow({ paper, all, onOpen }: { paper: Paper; all: readonly Paper[]; onOpen: (paper: Paper) => void }) {
  const send = useMutation(api.pos.taxDocuments.sendLink), key = useOperationKey();
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [sent, setSent] = useState(0);
  const [ready, setReady] = useState<{ href: string; way: "email" | "whatsapp" } | null>(null);
  const { send: step } = paper.actions;
  if (!step) return <Button type="button" variant="outline" className="h-auto min-h-11 whitespace-normal text-left" onClick={() => onOpen(paper)}><Printer aria-hidden className="size-4 shrink-0" />Print (sending is off)</Button>;
  if (!step.ok) return null;
  const address = sendAddress(paper, all);
  if (!address) return <Button type="button" variant="outline" className="min-h-11" aria-label={`Send ${paperName(paper)}`} onClick={() => onOpen(paper)}><Send aria-hidden className="size-4" />Send</Button>;

  async function submit() {
    const { way, to } = address!, checked = cleanSendTo(way, to);
    if ("problem" in checked) return onOpen(paper);
    // Opened by the tap itself, or the browser blocks it as a pop-up.
    const tab = way === "whatsapp" ? window.open("", "_blank") : null;
    if (tab) tab.opener = null;
    setBusy(true);
    setError("");
    try {
      const thai = paper.language === "th";
      const { secret } = await send({ paper: paper.ref, channel: way, to: checked.to!, operationKey: key([paper.ref, way, checked.to, sent]) });
      const link = linkOf(secret, thai), message = paperMessage(paper, thai, link);
      const href = way === "email" ? buildEmailHref(checked.to!, message, `${PAPER_TITLES[paper.kind][thai ? 1 : 0]} ${paper.number ?? ""}`.trim()) : buildWhatsAppHref(checked.to!, message);
      setReady({ href, way });
      setSent(sent + 1);
      if (tab) tab.location.replace(href);
      else window.location.assign(href);
    } catch (failure) {
      tab?.close();
      setError(errorText(failure, "Not sent. Try again."));
    }
    setBusy(false);
  }
  return (
    <div className="grid min-w-0 justify-items-start gap-1">
      <Button type="button" variant="outline" disabled={busy} className="h-auto min-h-11 max-w-full whitespace-normal text-left [overflow-wrap:anywhere]" aria-label={`Send ${paperName(paper)} to ${addressWords(address)}`} onClick={() => void submit()}>
        <Send aria-hidden className="size-4 shrink-0" />{busy ? "Sending…" : `Send to ${addressWords(address)}`}
      </Button>
      {ready ? <p role="status" className="text-xs">Message ready. <a className="inline-flex min-h-11 items-center gap-1 underline underline-offset-4" href={ready.href} target={ready.way === "email" ? undefined : "_blank"} rel="noreferrer"><ExternalLink aria-hidden className="size-3.5" />Open {ready.way === "email" ? "email" : "WhatsApp"}</a></p> : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
