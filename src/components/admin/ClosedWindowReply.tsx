import { useEffect, useRef, useState } from "react";
import { useAction } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Textarea } from "@/components/ui/textarea";
import { SelectField } from "@/components/ui/select-field";
import { Button } from "@/components/ui/button";
import { MAX_ADMIN_REPLY_LENGTH } from "convex/shared/adminReply";

type Options = { mode: "manual" | "utility" | null; templates: {name: string; language: string; text: string}[] };
type Props = { sessionId: Id<"conversations">; replyToMessageId: Id<"messages">; instagram: boolean };

function FollowUpComposer({sessionId, replyToMessageId, instagram}: Props) {
  const loadOptions = useAction(api.messaging.adminReply.followUpOptions);
  const send = useAction(api.messaging.adminReply.sendFollowUp);
  const [options, setOptions] = useState<Options>();
  const [selection, setSelection] = useState("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const active = useRef(false);
  const attempted = useRef<{text: string; key: string; id: string} | null>(null);
  const template = options?.templates.find(item => JSON.stringify([item.name, item.language]) === selection);
  const content = template?.text ?? draft.trim();
  const oversized = instagram && new TextEncoder().encode(content).byteLength > 1000;

  const [reload, setReload] = useState(0);
  const [loadError, setLoadError] = useState(false);
  useEffect(() => {
    let mounted = true;
    void loadOptions({sessionId}).then(result => {
      if (!mounted) return;
      setOptions(result);
      if (!result.mode) setStatus("No approved follow-up route is available for this conversation.");
      if (result.mode === "utility" && !result.templates.length) setStatus("No approved utility templates with a fixed text message are available.");
    }, () => {
      if (mounted) { setLoadError(true); setStatus("Could not check the available follow-up routes."); }
    });
    return () => { mounted = false; };
  }, [loadOptions, sessionId, reload]);

  async function submitFollowUp() {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setStatus("");
    try {
        if (!attempted.current || attempted.current.text !== content || attempted.current.key !== selection) {
          attempted.current = {text: content, key: selection, id: crypto.randomUUID()};
        }
        await send({ sessionId, replyToMessageId, content, requestId: attempted.current.id,
          ...(template ? { template: {name: template.name, language: template.language} } : {}) });
        setSubmitted(true);
        setStatus("Follow-up sent and recorded in this chat.");

    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Unable to confirm the follow-up. Check the conversation before trying again.");
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return <div className="mt-3 space-y-2">
    {loadError && <Button size="sm" type="button" variant="outline" onClick={() => { setLoadError(false); setStatus(""); setReload(reload + 1); }}>Try again</Button>}
    {options?.mode === "manual" && !submitted && <label className="grid gap-1 text-sm">
      Staff follow-up about this guest’s request
      <Textarea className="rounded-lg border bg-background p-2" maxLength={MAX_ADMIN_REPLY_LENGTH} value={draft} disabled={busy} onChange={event => setDraft(event.target.value)} />
    </label>}
    {options?.mode === "utility" && options.templates.length > 0 && !submitted && <label className="grid gap-1 text-sm">
      Approved WhatsApp utility template
      <SelectField aria-label="Approved WhatsApp utility template" value={selection} disabled={busy} onValueChange={setSelection}
        options={[{value: "", label: "Choose a template"}, ...options.templates.map(item => ({value: JSON.stringify([item.name, item.language]), label: item.name + " · " + item.language}))]} />
      {template && <span className="whitespace-pre-wrap">{template.text}</span>}
    </label>}
    {oversized && <p role="alert" className="text-xs">Shorten the reply to 1,000 UTF-8 bytes for Instagram.</p>}
    {options?.mode && !submitted && content && <Button size="sm" type="button" disabled={busy || oversized} onClick={() => void submitFollowUp()}>Send follow-up</Button>}
    <p role="status" className="text-xs">{busy || (!options && !loadError) ? "Contacting the channel…" : status}</p>
  </div>;
}

export function ClosedWindowReply(props: Props) {
  const [open, setOpen] = useState(false);
  return open ? <FollowUpComposer {...props} /> : <Button className="mt-3" type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>Follow-up options</Button>;
}
