import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { TAG_COLORS, TAG_NAME_MAX, TAGS_PER_CUSTOMER, TAGS_TOTAL, tagNameProblem, type TagColor } from "convex/shared/customerTags";
import { ChevronLeft } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { EmptyState, pluralize, SkeletonRows } from "@/components/admin/admin-bulk";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MoreMenu } from "@/components/ui/more-menu";
import { SelectField } from "@/components/ui/select-field";
import { TAG_TONES, TagChip } from "@/components/ui/tag-chip";
import { Toast, useToast } from "@/components/ui/toast";
import Link from "@/platform/link";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { errorText } from "@/shared/format/errors";
import { cn } from "@/lib/utils";
import { Failure } from "./customer-parts";
import { colorFor } from "./TagPicker";
import { directoryPath, TOUCH } from "./customer-ui";
import { useCustomerLens } from "./use-customer-lens";

type Tag = FunctionReturnType<typeof api.pos.customerTags.listTags>[number];
type Editing = { kind: "edit" | "merge"; tag: Tag } | null;

const CARD = "grid content-start gap-3 max-sm:border-t max-sm:border-border max-sm:pt-4 sm:rounded-xl sm:border sm:border-border sm:bg-card sm:p-6";

/**
 * Manage tags (/admin/customers/tags): the shared list with how many customers carry each tag, new
 * tags, rename, recolour, merge, archive and restore. Only for those who shape the list (the lens's
 * tagsManage); front desk sees and picks tags on a customer, never this page (PR 6).
 */
export function ManageTags() {
  const { lens, status } = useCustomerLens();
  const toast = useToast();
  return (
    <div className="mx-auto grid w-full max-w-4xl gap-4 px-4 py-4 sm:px-6">
      <nav aria-label="Breadcrumb">
        <Link href={directoryPath(false)} className={cn("inline-flex items-center gap-1 rounded-md text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring", TOUCH)}>
          <ChevronLeft aria-hidden className="size-4" /> Customers
        </Link>
      </nav>
      <header className="grid gap-1">
        <h2 className="text-2xl font-semibold tracking-tight">Manage tags</h2>
        <p className="text-sm text-muted-foreground">Tags are for staff only; guests never see them. Up to {TAGS_PER_CUSTOMER} per customer and {TAGS_TOTAL} in all, archived ones included.</p>
      </header>
      {status === "pending" ? <SkeletonRows label="Loading tags" rows={4} />
        : !lens?.tagsManage ? <EmptyState>Your role can&apos;t open customer tags.</EmptyState>
        : <TagLists toast={toast} />}
      <Toast {...toast} />
    </div>
  );
}

function TagLists({ toast }: { toast: ReturnType<typeof useToast> }) {
  const active = useQueryStatus(api.pos.customerTags.listTags, {});
  const archived = useQueryStatus(api.pos.customerTags.listTags, { archived: true });
  const archiveTag = useMutation(api.pos.customerTags.archiveTag);
  const restoreTag = useMutation(api.pos.customerTags.restoreTag);
  const [editing, setEditing] = useState<Editing>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function run(task: () => Promise<unknown>, success: string, undo?: () => Promise<unknown>) {
    setPending(true);
    setError("");
    try {
      await task();
      toast.show(success, undo ? { label: "Undo", run: async () => { await undo(); } } : undefined);
    } catch (err) {
      setError(errorText(err, "Couldn't save this tag. Try again."));
    } finally {
      setPending(false);
    }
  }

  if (active.status === "error" || archived.status === "error") return <Failure className={CARD} message="Couldn't load tags. Check your connection and try again." retry={() => window.location.reload()} />;
  if (!active.data || !archived.data) return <SkeletonRows label="Loading tags" rows={4} />;
  const total = active.data.length + archived.data.length;
  return (
    <>
      <NewTag total={total} onCreated={(name) => toast.show(`Created tag ${name}.`)} />
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <section aria-labelledby="active-tags" className={CARD}>
        <div className="grid gap-1">
          <h3 id="active-tags" className="text-base font-semibold">Tags <span className="font-normal text-muted-foreground">· {active.data.length}</span></h3>
          <p className="text-xs text-muted-foreground">Customer counts include archived customers.</p>
        </div>
        {active.data.length === 0 ? <p className="text-sm text-muted-foreground">No tags yet. Add one above, or from a customer&apos;s profile.</p> : (
          <ul className="grid divide-y divide-border">
            {active.data.map((tag) => (
              <li key={tag._id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <TagChip name={tag.name} color={tag.color} />
                <span className="text-sm text-muted-foreground tabular-nums">{pluralize(tag.customers ?? 0, "customer")}</span>
                {tag.mergingInto ? <span role="status" className="text-sm text-muted-foreground">Merging into {tag.mergingInto}…</span> : null}
                {!tag.mergingInto ? (
                  <MoreMenu
                    label={`Actions for tag ${tag.name}`}
                    disabled={pending}
                    className="ml-auto"
                    items={[
                      { label: "Rename or recolour…", onSelect: () => setEditing({ kind: "edit", tag }) },
                      { label: "Merge into another tag…", onSelect: () => setEditing({ kind: "merge", tag }), hidden: active.data.length < 2 },
                      { label: "Archive", destructive: true, onSelect: () => void run(() => archiveTag({ tagId: tag._id }), `Archived tag ${tag.name}.`, () => restoreTag({ tagId: tag._id })) },
                    ]}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      {archived.data.length ? (
        <section aria-labelledby="archived-tags" className={CARD}>
          <div className="grid gap-1">
            <h3 id="archived-tags" className="text-base font-semibold">Archived <span className="font-normal text-muted-foreground">· {archived.data.length}</span></h3>
            <p className="text-xs text-muted-foreground">Archived tags leave the picker and the customer list, but stay on customers&apos; profiles. Restore puts them back.</p>
          </div>
          <ul className="grid divide-y divide-border">
            {archived.data.map((tag) => (
              <li key={tag._id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <TagChip name={tag.name} color={tag.color} archived />
                <span className="text-sm text-muted-foreground tabular-nums">{pluralize(tag.customers ?? 0, "customer")}</span>
                <Button variant="ghost" size="sm" className="ml-auto" disabled={pending} onClick={() => void run(() => restoreTag({ tagId: tag._id }), `Restored tag ${tag.name}.`)}>Restore<span className="sr-only"> {tag.name}</span></Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <Dialog open={editing !== null} onOpenChange={(open) => { if (!open) setEditing(null); }}>
        <DialogContent>
          {editing?.kind === "edit" ? <EditTag tag={editing.tag} onDone={(message) => { setEditing(null); toast.show(message); }} /> : null}
          {editing?.kind === "merge" ? <MergeTag tag={editing.tag} others={active.data.filter((tag) => tag._id !== editing.tag._id && !tag.mergingInto)} onDone={(message) => { setEditing(null); toast.show(message); }} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The 8 colours as a radio group of swatches. */
function ColorChoice({ value, onChange, disabled }: { value: TagColor; onChange: (color: TagColor) => void; disabled?: boolean }) {
  const name = useId();
  return (
    <fieldset className="grid gap-1.5" disabled={disabled}>
      <legend className="text-sm font-medium">Colour</legend>
      <div className="flex flex-wrap gap-2">
        {TAG_COLORS.map((color) => (
          <label key={color} className="relative grid size-9 cursor-pointer place-items-center rounded-full pointer-coarse:size-11">
            <input type="radio" name={name} value={color} checked={value === color} onChange={() => onChange(color)} className="peer sr-only" />
            <span aria-hidden className={cn("size-6 rounded-full ring-offset-2 ring-offset-background peer-checked:ring-2 peer-checked:ring-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-ring", TAG_TONES[color].swatch)} />
            <span className="sr-only">{TAG_TONES[color].label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function NewTag({ total, onCreated }: { total: number; onCreated: (name: string) => void }) {
  const createTag = useMutation(api.pos.customerTags.createTag);
  const nameId = useId();
  const [name, setName] = useState("");
  const [color, setColor] = useState<TagColor | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const full = total >= TAGS_TOTAL;
  const shownColor = color ?? (name.trim() ? colorFor(name) : "grey");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = tagNameProblem(name);
    if (problem) return setError(problem);
    setPending(true);
    setError("");
    try {
      await createTag({ name, color: shownColor });
      onCreated(name.trim());
      setName("");
      setColor(null);
    } catch (err) {
      setError(errorText(err, "Couldn't add this tag. Try again."));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className={CARD} aria-labelledby={`${nameId}-title`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id={`${nameId}-title`} className="text-base font-semibold">New tag</h3>
        <span className="text-xs text-muted-foreground tabular-nums">{total} of {TAGS_TOTAL} tags used</span>
      </div>
      {full ? <p className="text-sm">You have {TAGS_TOTAL} tags, the most allowed. Merge two tags to make room.</p> : <>
        <div className="grid gap-1.5">
          <Label htmlFor={nameId}>Name</Label>
          <Input id={nameId} value={name} maxLength={TAG_NAME_MAX + 8} disabled={pending} onChange={(event) => { setName(event.target.value); setError(""); }} aria-invalid={Boolean(error)} aria-describedby={error ? `${nameId}-error` : undefined} />
        </div>
        <ColorChoice value={shownColor} onChange={setColor} disabled={pending} />
        {error ? <p id={`${nameId}-error`} role="alert" className="text-sm text-destructive">{error}</p> : null}
        <Button type="submit" className="justify-self-start" disabled={pending || !name.trim()}>Add tag</Button>
      </>}
    </form>
  );
}

function EditTag({ tag, onDone }: { tag: Tag; onDone: (message: string) => void }) {
  const updateTag = useMutation(api.pos.customerTags.updateTag);
  const nameId = useId();
  const [name, setName] = useState(tag.name);
  const [color, setColor] = useState<TagColor>(tag.color);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = tagNameProblem(name);
    if (problem) return setError(problem);
    setPending(true);
    setError("");
    try {
      await updateTag({ tagId: tag._id, name, color });
      onDone(`Saved tag ${name.trim()}.`);
    } catch (err) {
      setError(errorText(err, "Couldn't save this tag. Try again."));
      setPending(false);
    }
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Rename or recolour</DialogTitle>
        <DialogDescription>Every customer with this tag shows the change.</DialogDescription>
      </DialogHeader>
      <div className="grid gap-1.5">
        <Label htmlFor={nameId}>Name</Label>
        <Input id={nameId} value={name} maxLength={TAG_NAME_MAX + 8} disabled={pending} onChange={(event) => { setName(event.target.value); setError(""); }} aria-invalid={Boolean(error)} />
      </div>
      <ColorChoice value={color} onChange={setColor} disabled={pending} />
      <div className="flex items-center gap-2 text-sm"><span className="text-muted-foreground">Preview</span><TagChip name={name.trim() || tag.name} color={color} /></div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <DialogFooter><Button type="submit" disabled={pending}>Save</Button></DialogFooter>
    </form>
  );
}

function MergeTag({ tag, others, onDone }: { tag: Tag; others: Tag[]; onDone: (message: string) => void }) {
  const mergeTags = useMutation(api.pos.customerTags.mergeTags);
  const intoId = useId();
  const [into, setInto] = useState<string>("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const target = others.find((other) => other._id === into);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target) return setError("Choose the tag to keep.");
    setPending(true);
    setError("");
    try {
      await mergeTags({ fromId: tag._id, intoId: target._id as Id<"customerTags"> });
      onDone(`Merging ${tag.name} into ${target.name}.`);
    } catch (err) {
      setError(errorText(err, "Couldn't merge these tags. Try again."));
      setPending(false);
    }
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Merge “{tag.name}”</DialogTitle>
        <DialogDescription>
          {pluralize(tag.customers ?? 0, "customer")} with “{tag.name}” get the tag you keep instead (once, if they already have it). “{tag.name}” is then deleted. This can&apos;t be undone.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-1.5">
        <Label htmlFor={intoId}>Tag to keep</Label>
        <SelectField id={intoId} value={into} onValueChange={(value) => { setInto(value); setError(""); }} disabled={pending} options={others.map((other) => ({ value: other._id, label: `${other.name} (${pluralize(other.customers ?? 0, "customer")})` }))} />
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <DialogFooter><Button type="submit" variant="destructive" disabled={pending || !target}>Merge tags</Button></DialogFooter>
    </form>
  );
}
