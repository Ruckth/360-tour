import { useEffect, useId, useRef, useState } from "react";
import { useAction } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Textarea } from "@/components/ui/textarea";
import { SelectField } from "@/components/ui/select-field";
import { Button } from "@/components/ui/button";
import { INSTAGRAM_TEXT_BYTE_LIMIT, MAX_ADMIN_REPLY_LENGTH } from "convex/shared/adminReply";
import { utf8ByteLength } from "convex/shared/richMessages";
import { errorText } from "@/shared/format/errors";

type Options = { mode: "manual" | "utility" | null; templates: { name: string; language: string; text: string }[] };
type Props = { sessionId: Id<"conversations">; replyToMessageId: Id<"messages">; instagram: boolean };

function FollowUpComposer({ sessionId, replyToMessageId, instagram }: Props) {
  const loadOptions = useAction(api.messaging.adminReply.followUpOptions);
  const send = useAction(api.messaging.adminReply.sendFollowUp);
  const hintId = useId();
  const [options, setOptions] = useState<Options>();
  const [selection, setSelection] = useState("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const active = useRef(false);
  const attempted = useRef<{ text: string; key: string; id: string } | null>(null);
  const template = options?.templates.find(item => JSON.stringify([item.name, item.language]) === selection);
  const content = template?.text ?? draft.trim();
  const instagramBytes = instagram ? utf8ByteLength(content) : 0;
  const oversized = instagram && instagramBytes > INSTAGRAM_TEXT_BYTE_LIMIT;
  const showInstagramByteCounter = instagram && !oversized && instagramBytes >= INSTAGRAM_TEXT_BYTE_LIMIT - 150;

  const [reload, setReload] = useState(0);
  const [loadError, setLoadError] = useState(false);
  useEffect(() => {
    let mounted = true;
    void loadOptions({ sessionId }).then(result => {
      if (!mounted) return;
      setOptions(result);
      setErrorMessage("");
      if (!result.mode) setStatus("No approved follow-up route is available for this conversation.");
      else if (result.mode === "utility" && !result.templates.length) setStatus("No approved utility templates with a fixed text message are available.");
      else setStatus("");
    }, () => {
      if (mounted) {
        setLoadError(true);
        setStatus("");
        setErrorMessage("Could not check how this guest can be reached. Close this and open it again.");
      }
    });
    return () => { mounted = false; };
  }, [loadOptions, sessionId, reload]);

  async function submitFollowUp() {
    if (active.current || !content || oversized) return;
    active.current = true;
    setBusy(true);
    setStatus("");
    setErrorMessage("");
    try {
      if (!attempted.current || attempted.current.text !== content || attempted.current.key !== selection) {
        attempted.current = { text: content, key: selection, id: crypto.randomUUID() };
      }
      await send({
        sessionId,
        replyToMessageId,
        content,
        requestId: attempted.current.id,
        ...(template ? { template: { name: template.name, language: template.language } } : {}),
      });
      setSubmitted(true);
      setStatus("Follow-up sent and recorded in this chat.");
    } catch (error) {
      setErrorMessage(
        errorText(error, "Unable to confirm the follow-up. Check the conversation before trying again."),
      );
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return <div className="mt-3 space-y-2">
    {loadError && <Button size="sm" type="button" variant="secondary" className="pointer-coarse:min-h-11" onClick={() => { setLoadError(false); setErrorMessage(""); setStatus(""); setReload(reload + 1); }}>Try again</Button>}
    {options?.mode === "manual" && !submitted && <label className="grid gap-1 text-sm">
      Staff follow-up about this guest’s request
      <Textarea
        className="rounded-lg border bg-background p-2"
        maxLength={MAX_ADMIN_REPLY_LENGTH}
        value={draft}
        disabled={busy}
        aria-invalid={oversized || undefined}
        aria-describedby={oversized || showInstagramByteCounter ? hintId : undefined}
        onChange={event => setDraft(event.target.value)}
      />
    </label>}
    {options?.mode === "utility" && options.templates.length > 0 && !submitted && <label className="grid gap-1 text-sm">
      Approved WhatsApp utility template
      <SelectField aria-label="Approved WhatsApp utility template" value={selection} disabled={busy} onValueChange={setSelection}
        options={[{ value: "", label: "Choose a template" }, ...options.templates.map(item => ({ value: JSON.stringify([item.name, item.language]), label: item.name + " · " + item.language }))]} />
      {template && <span className="whitespace-pre-wrap">{template.text}</span>}
    </label>}
    {showInstagramByteCounter && <p id={hintId} role="status" className="text-xs text-muted-foreground">{instagramBytes.toLocaleString("en-US")} of {INSTAGRAM_TEXT_BYTE_LIMIT.toLocaleString("en-US")} UTF-8 bytes</p>}
    {oversized && <p id={hintId} role="alert" className="text-xs text-destructive">Shorten the reply to 1,000 UTF-8 bytes for Instagram.</p>}
    {options?.mode && !submitted && content && <Button size="sm" type="button" className="pointer-coarse:min-h-11" disabled={busy || oversized} onClick={() => void submitFollowUp()}>Send follow-up</Button>}
    {errorMessage ? <p role="alert" className="text-xs text-destructive">{errorMessage}</p> : null}
    {busy || (!options && !loadError) || status ? <p role="status" className="text-xs">{busy || (!options && !loadError) ? "Contacting the channel…" : status}</p> : null}
  </div>;
}

export function ClosedWindowReply(props: Props) {
  const [open, setOpen] = useState(false);
  return open ? <FollowUpComposer {...props} /> : <Button className="mt-3 h-auto min-h-9 max-w-full whitespace-normal pointer-coarse:min-h-11" type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>Follow-up options</Button>;
}
