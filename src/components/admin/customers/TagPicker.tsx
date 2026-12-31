import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { TAG_COLORS, TAGS_PER_CUSTOMER, tagName, tagNameKey, tagNameProblem, type TagColor } from "convex/shared/customerTags";
import { Plus } from "lucide-react";
import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TagSwatch } from "@/components/ui/tag-chip";
import { Spinner } from "@/components/ui/spinner";
import Link from "@/platform/link";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { errorText } from "@/shared/format/errors";
import { cn } from "@/lib/utils";

export type PickedTag = { id: Id<"customerTags">; name: string };
const NOBODY: ReadonlySet<string> = new Set();

export const MANAGE_TAGS_PATH = "/admin/customers/tags" as const;
export const TAG_CAP_MESSAGE = `This customer has ${TAGS_PER_CUSTOMER} tags, the most allowed. Remove one to add another.`;

/** A new tag's colour, picked from its name so tags made in a row don't all look alike (Manage tags changes it). */
export function colorFor(name: string): TagColor {
  let hash = 0;
  for (const char of tagNameKey(name)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return TAG_COLORS[hash % TAG_COLORS.length];
}

type ListedTag = { _id: string; name: string; mergingInto: string | null };

/** Why the list is empty, in words that say what to do. */
function emptyText(query: string, tags: readonly ListedTag[], archived: readonly ListedTag[], current: ReadonlySet<string>, canCreate: boolean) {
  const key = tagNameKey(query);
  if (!key) return tags.length && current.size ? "Every tag is already on this customer." : canCreate ? "No tags yet. Type a name to create one." : "No tags yet. Owners and managers add them.";
  if (tags.some((tag) => current.has(tag._id) && tagNameKey(tag.name) === key)) return "That tag is already on this customer.";
  const retired = archived.find((tag) => tagNameKey(tag.name) === key);
  if (retired) return `“${retired.name}” is archived. Restore it in Manage tags.`;
  if (canCreate) return tagNameProblem(query) ?? "That tag is being merged into another. Pick that one.";
  return "No tag matches. Owners and managers add new tags.";
}

type Option = { kind: "tag"; id: Id<"customerTags">; name: string; color: TagColor } | { kind: "create"; name: string; color: TagColor };

/**
 * "+ Tag": a find-or-create popover, keyboard first. Typing filters the shared list (↑ ↓ to move,
 * Enter to add, Esc to close); staff who manage tags also get Create “…”. It stays open after an add,
 * so several tags go on in a row. `full`: the customer has 20, so it says why nothing can be added.
 */
export function TagPicker({ customerId, current = NOBODY, full = false, canCreate, onPick, label = "Tag", className, disabled }: {
  /** The one customer tagged here; without it `onPick` gets the chosen tag (ticked customers). */
  customerId?: Id<"customers">;
  onPick?: (tag: PickedTag) => Promise<void>;
  label?: string;
  className?: string;
  disabled?: boolean;
  /** Tags already on this customer (archived ones included): never offered again. */
  current?: ReadonlySet<string>;
  full?: boolean;
  /** The lens's tagsManage: may add new names to the shared list. */
  canCreate: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        data-tag-add
        disabled={disabled}
        className={cn("inline-flex min-h-7 items-center gap-1 rounded-full border border-dashed border-border px-2.5 text-xs font-semibold text-muted-foreground hover:border-foreground/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 pointer-coarse:min-h-11", className)}
      >
        <Plus aria-hidden className="size-3.5" /> {label}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-2" aria-label="Add a tag">
        {open ? <PickerBody customerId={customerId} current={current} full={full} canCreate={canCreate}
          onPick={onPick ? async (tag) => { await onPick(tag); setOpen(false); } : undefined} /> : null}
      </PopoverContent>
    </Popover>
  );
}

function PickerBody({ customerId, current, full, canCreate, onPick }: {
  customerId?: Id<"customers">; current: ReadonlySet<string>; full: boolean; canCreate: boolean; onPick?: (tag: PickedTag) => Promise<void>;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [added, setAdded] = useState("");
  const list = useQueryStatus(api.pos.customerTags.listTags, full ? "skip" : {});
  // Archived names, so Create isn't offered for one (only staff who can create need them).
  const archived = useQueryStatus(api.pos.customerTags.listTags, full || !canCreate ? "skip" : { archived: true });
  const addTag = useMutation(api.pos.customerTags.addTag);
  const createTag = useMutation(api.pos.customerTags.createTag);

  const options = useMemo<Option[]>(() => {
    const key = tagNameKey(query);
    const tags = (list.data ?? []).filter((tag) => !tag.mergingInto && !current.has(tag._id));
    const matches = tags
      .filter((tag) => tagNameKey(tag.name).includes(key))
      // Names that start with what was typed come first, then the rest by name (the server's order).
      .sort((a, b) => Number(tagNameKey(b.name).startsWith(key)) - Number(tagNameKey(a.name).startsWith(key)))
      .map((tag): Option => ({ kind: "tag", id: tag._id, name: tag.name, color: tag.color }));
    const exists = [...(list.data ?? []), ...(archived.data ?? [])].some((tag) => tagNameKey(tag.name) === key);
    const create: Option[] = canCreate && key && !exists && !tagNameProblem(query) ? [{ kind: "create", name: tagName(query), color: colorFor(query) }] : [];
    return [...matches, ...create];
  }, [list.data, archived.data, current, query, canCreate]);
  const selected = Math.min(active, Math.max(options.length - 1, 0));
  const optionId = (index: number) => `${id}-option-${index}`;

  async function pick(option: Option | undefined) {
    if (!option || pending) return;
    setPending(true);
    setError("");
    try {
      if (onPick) await onPick({ id: option.kind === "tag" ? option.id : await createTag({ name: option.name, color: option.color }), name: option.name });
      else if (option.kind === "tag") await addTag({ customerId: customerId!, tagId: option.id });
      else await createTag({ name: option.name, color: option.color, customerId });
      const message = option.kind === "tag" ? `Added tag ${option.name}.` : `Created and added tag ${option.name}.`;
      setAdded(message);
      setQuery("");
      setActive(0);
    } catch (err) {
      setError(errorText(err, "Couldn't add this tag. Try again."));
    } finally {
      setPending(false);
      input.current?.focus();
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!options.length) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((selected + step + options.length) % options.length);
    } else if (event.key === "Home" || event.key === "End") {
      if (!options.length) return;
      event.preventDefault();
      setActive(event.key === "Home" ? 0 : options.length - 1);
    } else if (event.key === "Enter") {
      // Enter that confirms an input method's text (Thai, Japanese…) isn't a pick.
      if (event.nativeEvent.isComposing) return;
      event.preventDefault();
      void pick(options[selected]);
    }
  }

  if (full) return <p role="status" className="p-2 text-sm">{TAG_CAP_MESSAGE}</p>;
  return (
    <div className="grid gap-1">
      <input
        ref={input}
        autoFocus
        role="combobox"
        aria-label={canCreate ? "Find or create a tag" : "Find a tag"}
        aria-expanded
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={options.length ? optionId(selected) : undefined}
        aria-busy={pending}
        value={query}
        maxLength={64}
        placeholder={canCreate ? "Find or create a tag" : "Find a tag"}
        onChange={(event) => { setQuery(event.target.value); setActive(0); setError(""); }}
        onKeyDown={onKeyDown}
        className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none max-md:text-base focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11"
      />
      {list.status === "pending" ? <Spinner label="Loading tags" /> : null}
      {list.status === "error" ? <p role="alert" className="px-2 py-1 text-sm text-destructive">Couldn&apos;t load tags. Close this and try again.</p> : null}
      <ul id={listId} role="listbox" aria-label="Tags" className="grid max-h-60 gap-0.5 overflow-y-auto">
        {options.map((option, index) => (
          <li
            key={option.kind === "tag" ? option.id : "create"}
            id={optionId(index)}
            role="option"
            aria-selected={index === selected}
            // Keeps focus in the box, so typing and the arrow keys carry on after a click.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void pick(option)}
            onMouseMove={() => { if (index !== selected) setActive(index); }}
            className={cn(
              "flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm font-medium pointer-coarse:min-h-11",
              index === selected && "bg-muted",
              option.kind === "create" && "text-primary",
            )}
          >
            {option.kind === "create" ? <><Plus aria-hidden className="size-3.5 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">Create “{option.name}”</span></>
              : <><TagSwatch color={option.color} /><span className="min-w-0 [overflow-wrap:anywhere]">{option.name}</span></>}
          </li>
        ))}
      </ul>
      {list.status === "success" && !options.length ? (
        <p className="px-2 py-1 text-sm text-muted-foreground">{emptyText(query, list.data ?? [], archived.data ?? [], current, canCreate)}</p>
      ) : null}
      {error ? <p role="alert" className="px-2 py-1 text-sm text-destructive">{error}</p> : null}
      <p role="status" className="sr-only">{added}</p>
      <p className="mt-1 border-t border-border px-2 pt-2 text-xs text-muted-foreground">
        {canCreate ? <>New tags join the shared list. <Link href={MANAGE_TAGS_PATH} className="underline underline-offset-2">Manage tags</Link></> : "Pick from the shared list."}
      </p>
    </div>
  );
}
