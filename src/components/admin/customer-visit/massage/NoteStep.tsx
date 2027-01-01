import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useId, useState } from "react";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { cn } from "@/lib/utils";
import StepActions from "../steps/StepActions";
import type { StepBodyProps } from "../types";
import { useNoteDraft, type NoteDraft } from "./pieces/note-draft";
import { useVisitWrite } from "./pieces/use-visit-write";
import { lockedWhile } from "../locked";
import { PICK } from "../look";

/** The note after the treatment: tap what fits, save. Own words are optional. */
function Step({ visit, customerId, permissions, step, onDone }: StepBodyProps) {
  const care = permissions.includes("care");
  const current = useQuery(api.visits.care.current, { visit: visit.key });
  const save = useMutation(api.visits.care.saveNote);
  const { write, busy, error } = useVisitWrite(visit, customerId);
  const id = useId();
  const [draft, setDraft] = useNoteDraft(visit.key, customerId);
  useUnsavedGuard(!!draft?.text.trim());
  /** What was just saved: where the step stays on screen, it shows that in place of the boxes. */
  const [sent, setSent] = useState<{ quick: string[]; text: string } | null>(null);

  if (!customerId) return <p className="text-sm text-muted-foreground">Link a customer to this visit first.</p>;
  if (!current) return <SkeletonRows label="Loading note" rows={3} />;
  const saved = current.note;
  const version = current.noteVersion ?? 0;
  const note: NoteDraft = draft ?? { base: version, quick: saved?.quick ?? [], text: saved?.text ?? "", warn: false };
  const chips = [...new Set([...visit.quickNotes, ...note.quick])];
  const toggle = (chip: string) => setDraft({ ...note, quick: note.quick.includes(chip) ? note.quick.filter((item) => item !== chip) : [...note.quick, chip] });
  // Someone else saved since this draft began: nothing is replaced until the person has seen it.
  const changed = !busy && note.base !== version && !(saved && saved.text === note.text && saved.quick.join() === note.quick.join());
  const join = () => saved && setDraft({
    ...note, base: version, text: [...new Set([saved.text, note.text].filter(Boolean))].join("\n"), quick: [...new Set([...saved.quick, ...note.quick])],
  });

  async function submit() {
    const { warn, ...words } = note;
    const next = { ...words, base: saved && note.base !== version ? version : note.base, ...(warn ? { warn } : {}) };
    if (await write(next, (head) => save({ ...head, ...next }))) {
      setDraft(null);
      setSent({ quick: note.quick, text: note.text.trim() });
      onDone();
    }
  }

  if (sent && !draft) {
    const shown = saved ?? sent;
    return (
      <div className="grid min-w-0 gap-1 text-sm">
        <p role="status" className="font-semibold">Note saved</p>
        {shown.quick.length ? <p>{shown.quick.join(", ")}</p> : null}
        {shown.text ? <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{shown.text}</p> : null}
        <Button type="button" variant="ghost" className="mt-2 min-h-11 -ml-4 justify-self-start" onClick={() => setSent(null)}>Change</Button>
      </div>
    );
  }

  return (
    <form id={id} {...lockedWhile(busy)} className="grid min-w-0 gap-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      {!care && step.state === "done" ? <p className="text-sm text-muted-foreground">A note is already saved. Saving replaces it.</p> : null}
      {changed ? (
        <div role="alert" className="grid min-w-0 gap-2 rounded-lg border border-foreground p-3 text-sm">
          <p className="font-semibold">Someone else saved a note while you were writing.</p>
          {saved ? (
            <>
              <p className="text-muted-foreground">Theirs{saved.by ? `, ${saved.by}` : ""}</p>
              <p className="whitespace-pre-wrap break-words">{[saved.quick.join(", "), saved.text].filter(Boolean).join("\n")}</p>
              <p className="text-muted-foreground">Yours is below.</p>
              <Button type="button" className="min-h-11 justify-self-start" onClick={join}>Join both</Button>
            </>
          ) : (
            <Button type="button" variant="ghost" className="h-auto min-h-11 -ml-4 justify-self-start whitespace-normal" onClick={() => setDraft({ ...note, base: version })}>
              Replace theirs with mine
            </Button>
          )}
        </div>
      ) : null}
      <div role="group" aria-label="Tap what fits" className="flex min-w-0 flex-wrap gap-2">
        {chips.map((chip) => (
          <Button key={chip} type="button" size="sm" variant="ghost" className={cn(PICK, "h-auto min-h-11 whitespace-normal")}
            aria-pressed={note.quick.includes(chip)} onClick={() => toggle(chip)}>{chip}</Button>
        ))}
      </div>
      <label className="grid min-w-0 gap-1 text-sm font-semibold">
        Anything else
        <Textarea rows={2} maxLength={1000} value={note.text} placeholder="Optional" onChange={(event) => setDraft({ ...note, text: event.target.value })} />
      </label>
      <label className="flex min-h-11 min-w-0 items-center gap-2 text-sm font-semibold">
        <Switch checked={note.warn} onCheckedChange={(warn) => setDraft({ ...note, warn })} />
        Keep as a warning at every visit
      </label>
      <StepActions error={error}>
        <Button type="submit" form={id} disabled={busy || changed || !note.quick.length && !note.text.trim()}>{busy ? "Saving…" : "Save note"}</Button>
      </StepActions>
    </form>
  );
}

export default function NoteStep(props: StepBodyProps) {
  // Words written about one person are never carried to another.
  return <Step key={`${props.visit.key}:${props.customerId ?? ""}`} {...props} />;
}
