import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import { cleanSendTo } from "convex/shared/papers";
import type { FunctionReturnType } from "convex/server";
import { Check, Copy, ExternalLink } from "lucide-react";
import { useId, useState } from "react";
import { PAPER_TITLES, paperDay, paperTotal } from "@/components/receipt/paper-words";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { QrCode } from "@/components/ui/qr-code";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { buildEmailHref, buildWhatsAppHref } from "@/lib/contact-links";
import { shareHref } from "@/lib/invite/invite-text";
import { errorText } from "@/shared/format/errors";
import { useOperationKey } from "../use-operation-key";
import { Field, FormButtons } from "./MakePaper";
import { lockedWhile } from "../locked";

type Paper = FunctionReturnType<typeof api.pos.taxDocuments.get>["paper"];
type Ref = Paper["ref"];
export type SendWay = "email" | "whatsapp" | "line" | "copy";
const WAYS: { value: SendWay; label: string }[] = [{ value: "email", label: "Email" }, { value: "whatsapp", label: "WhatsApp" }, { value: "line", label: "LINE" }, { value: "copy", label: "Copy link" }];

export const linkOf = (secret: string, thai: boolean) => `${window.location.origin}${thai ? "/th" : ""}/receipt/${secret}`;
type Told = Pick<Paper, "kind" | "number" | "totals" | "left" | "currency" | "dueDate">;
/** Never what was bought: someone else may see the phone. */
export function paperMessage(paper: Told, thai: boolean, link: string) {
  const open = paper.kind === "invoice" && paper.left !== 0, amount = paperTotal(open ? paper.left ?? paper.totals.total : paper.totals.total, paper.currency);
  const number = paper.number ? ` ${paper.number}` : "";
  if (thai) return `สวัสดี นี่คือ${PAPER_TITLES[paper.kind][1]}${number} ยอด ${amount}${open && paper.dueDate ? ` กรุณาชำระภายใน ${paperDay(paper.dueDate, "th")}` : ""} ${link}`;
  return `Hello. Here is your ${PAPER_TITLES[paper.kind][0].toLowerCase()}${number}${open ? `, ${amount} to pay${paper.dueDate ? ` by ${paperDay(paper.dueDate, "en")}` : ""}` : ` for ${amount}`}. ${link}`;
}
/** Opens the email or WhatsApp app with that message written. */
export function messageHref(way: "email" | "whatsapp", to: string, paper: Told, thai: boolean, link: string) {
  const message = paperMessage(paper, thai, link);
  return way === "email" ? buildEmailHref(to, message, `${PAPER_TITLES[paper.kind][thai ? 1 : 0]} ${paper.number ?? ""}`.trim()) : buildWhatsAppHref(to, message);
}

/** Sends a link that opens only this paper. The app that sends it opens with the message written. */
export default function SendPaper({ paper, start, onBack }: { paper: Paper; start?: SendWay; onBack: () => void }) {
  const id = useId(), key = useOperationKey(), send = useMutation(api.pos.taxDocuments.sendLink);
  const [way, setWay] = useState<SendWay>(start ?? (paper.buyer?.email ? "email" : "whatsapp"));
  const [to, setTo] = useState({ email: paper.buyer?.email ?? "", whatsapp: paper.buyer?.phone ?? "" });
  const [language, setLanguage] = useState<"en" | "th">(paper.language === "th" ? "th" : "en");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [sent, setSent] = useState(0), [ready, setReady] = useState<{ way: SendWay; href: string; copied: boolean } | null>(null);
  const thai = language === "th";

  async function submit() {
    const address = way === "email" ? to.email : way === "whatsapp" ? to.whatsapp : undefined;
    const checked = cleanSendTo(way, address);
    if ("problem" in checked) return setError(checked.problem);
    // Opened by the tap itself, or the browser blocks it as a pop-up.
    const tab = way === "whatsapp" || way === "line" ? window.open("", "_blank") : null;
    if (tab) tab.opener = null;
    setBusy(true);
    setError("");
    try {
      const { secret } = await send({ paper: paper.ref, channel: way, ...(checked.to ? { to: checked.to } : {}), operationKey: key([paper.ref, way, checked.to, sent]) });
      const link = linkOf(secret, thai);
      const href = way === "line" ? shareHref("line", paperMessage(paper, thai, link), link) : way === "copy" ? link : messageHref(way, checked.to!, paper, thai, link);
      const copied = way === "copy" && await navigator.clipboard.writeText(link).then(() => true, () => false);
      setReady({ way, href, copied });
      setSent(sent + 1);
      if (tab) tab.location.replace(href);
      else if (way === "email") window.location.assign(href);
    } catch (failure) {
      tab?.close();
      setError(errorText(failure, "The link was not made. Try again."));
    }
    setBusy(false);
  }
  const label = way === "email" ? "email" : WAYS.find((row) => row.value === way)!.label;
  return (
    <form {...lockedWhile(busy)} className="grid gap-5" onSubmit={(event) => { event.preventDefault(); if (!busy) void submit(); }}>
      <div className="grid gap-2">
        <p id={`${id}-way`} className="text-sm font-medium">Send by</p>
        <ToggleGroup variant="segmented" sizing="fit" value={way} onValueChange={(next) => { setWay(next); setReady(null); setError(""); }} aria-labelledby={`${id}-way`}>
          {WAYS.map((row) => <ToggleGroupItem key={row.value} value={row.value}>{row.label}</ToggleGroupItem>)}
        </ToggleGroup>
      </div>
      {way === "email" ? <Field id={`${id}-to`} label="Email"><Input id={`${id}-to`} type="email" autoComplete="off" value={to.email} onChange={(event) => setTo({ ...to, email: event.target.value })} /></Field> : null}
      {way === "whatsapp" ? <Field id={`${id}-to`} label="Phone"><Input id={`${id}-to`} type="tel" autoComplete="off" value={to.whatsapp} onChange={(event) => setTo({ ...to, whatsapp: event.target.value })} /></Field> : null}
      <div className="grid gap-2">
        <p id={`${id}-language`} className="text-sm font-medium">Message</p>
        <ToggleGroup variant="segmented" sizing="fit" value={language} onValueChange={setLanguage} aria-labelledby={`${id}-language`}><ToggleGroupItem value="en">English</ToggleGroupItem><ToggleGroupItem value="th">Thai</ToggleGroupItem></ToggleGroup>
        {way === "copy" ? null : <p lang={language} data-testid="paper-message" className="rounded-lg bg-muted px-4 py-3 text-sm [overflow-wrap:anywhere]">{paperMessage(paper, thai, "[link]")}</p>}
        <p className="text-xs text-muted-foreground">It never says what was bought, in case someone else sees the phone. The link works for a year.</p>
      </div>
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {ready ? (
        <div role="status" className="grid gap-2 rounded-lg border border-border p-4 text-sm">
          {ready.way === "copy" ? (
            <><p className="flex items-center gap-2 font-medium">{ready.copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}{ready.copied ? "Link copied." : "Copy this link:"}</p>{ready.copied ? null : <Input readOnly aria-label="Link to the paper" value={ready.href} onFocus={(event) => event.target.select()} />}</>
          ) : <><p>The message is ready. If nothing opened, open it here.</p><Button asChild variant="outline" className="justify-self-start"><a href={ready.href} target={ready.way === "email" ? undefined : "_blank"} rel="noreferrer"><ExternalLink aria-hidden className="size-4" />Open {label}</a></Button></>}
        </div>
      ) : null}
      <FormButtons busy={busy} label={way === "copy" ? "Copy link" : ready ? `Send again by ${label}` : `Send by ${label}`} onCancel={onBack} />
    </form>
  );
}

/** A code the customer scans from the screen. Each showing is its own link, made when asked for. */
export function PaperCode({ secret, thai }: { secret: string; thai: boolean }) {
  return (
    <div data-testid="paper-code" className="flex flex-wrap items-center gap-4 rounded-lg border border-border p-4">
      <QrCode value={linkOf(secret, thai)} label="Code that opens this paper on a phone" className="size-40" />
      <p className="min-w-0 flex-1 basis-40 text-sm">The customer can scan this. It opens the paper on their phone, where they can save it.</p>
    </div>
  );
}
export type { Paper, Ref as PaperRef };
