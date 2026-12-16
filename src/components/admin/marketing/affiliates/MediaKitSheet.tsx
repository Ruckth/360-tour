import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ArrowDown, ArrowUp, Check, Images, Trash2 } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldLabel } from "@/components/ui/label";
import { Row } from "@/components/ui/layout/row";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { useIsMobile } from "@/hooks/use-mobile";
import Image from "@/platform/image";
import { usePageSearchParams, useRouter } from "@/platform/navigation";
import { errorText } from "@/shared/format/errors";
import { useMarketingAccess } from "../MarketingAccess";

type Kit = FunctionReturnType<typeof api.marketing.partnerKit.list>;
type Item = Kit["items"][number];
type Caption = Item["caption"];

/** `?mediaKit=open` on the Affiliates page opens the sheet, so any header action can open it. */
const MEDIA_KIT_PARAM = "mediaKit";
const PATH = "/admin/marketing/affiliates";

function useMediaKitParam() {
  const router = useRouter();
  const params = usePageSearchParams();
  const set = (open: boolean) => {
    const query = new URLSearchParams(params.toString());
    if (open) query.set(MEDIA_KIT_PARAM, "open");
    else query.delete(MEDIA_KIT_PARAM);
    const search = query.toString();
    router.replace(search ? `${PATH}?${search}` : PATH, { scroll: false });
  };
  return { open: params.get(MEDIA_KIT_PARAM) === "open", set };
}

/** Affiliates header action that opens the media kit sheet. */
export function MediaKitButton() {
  const { set } = useMediaKitParam();
  return (
    <Button size="sm" variant="outline" onClick={() => set(true)}>
      <Images className="size-4" aria-hidden="true" />
      Media kit
    </Button>
  );
}

/**
 * The owner curates the photos partners may post. Photos come from the villas' own
 * published images; each gets alt text and optional captions in English, Thai and Chinese, in the
 * order partners see them. Managers and the owner edit; everyone with Affiliates access can look.
 */
export function MediaKitSheet() {
  const { open, set } = useMediaKitParam();
  return (
    <Sheet open={open} onOpenChange={set}>
      <SheetContent className="sm:w-[34rem]" header={<SheetTitle>Media kit</SheetTitle>}>
        {open ? <MediaKitEditor /> : null}
      </SheetContent>
    </Sheet>
  );
}

function MediaKitEditor() {
  const kit = useQuery(api.marketing.partnerKit.list, {});
  const { capabilities } = useMarketingAccess();
  const canEdit = capabilities.partners;
  if (kit === undefined) return <p role="status" className="text-sm text-muted-foreground">Loading the media kit…</p>;
  return (
    <div className="grid gap-5">
      <SheetDescription className="flex flex-wrap items-center gap-2">
        <StatusBadge tone={kit.enabled ? "success" : "muted"} label={kit.enabled ? "Shown to partners" : "Hidden from partners"} />
        <span>Photos partners may post. Turn the media kit on or off in Settings › Portal and privacy.</span>
      </SheetDescription>
      <KitList kit={kit} canEdit={canEdit} />
      {canEdit ? <PhotoPicker kit={kit} /> : null}
    </div>
  );
}

function KitList({ kit, canEdit }: { kit: Kit; canEdit: boolean }) {
  const reorder = useMutation(api.marketing.partnerKit.reorder);
  const remove = useMutation(api.marketing.partnerKit.remove);
  const [editing, setEditing] = useState<Id<"partnerKitItems"> | null>(null);
  const [error, setError] = useState<string | null>(null);
  // On a phone the sheet is too narrow for a photo, a title and three buttons on one line.
  const phone = useIsMobile(640);
  const ids = kit.items.map((item) => item.id);

  async function run(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorText(err, "Couldn’t save. Try again."));
    }
  }
  const move = (index: number, by: -1 | 1) => {
    const next = [...ids];
    [next[index], next[index + by]] = [next[index + by]!, next[index]!];
    void run(() => reorder({ ids: next }));
  };

  return (
    <section aria-labelledby="media-kit-list" className="grid gap-2">
      <h3 id="media-kit-list" className="text-sm font-semibold">In the kit · {kit.items.length} of {kit.max}</h3>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {kit.items.length ? (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {kit.items.map((item, index) => {
            const tools = canEdit ? (
              <>
                <Button size="icon" variant="ghost" aria-label={`Move “${item.alt}” up`} disabled={index === 0} onClick={() => move(index, -1)}>
                  <ArrowUp className="size-4" aria-hidden="true" />
                </Button>
                <Button size="icon" variant="ghost" aria-label={`Move “${item.alt}” down`} disabled={index === kit.items.length - 1} onClick={() => move(index, 1)}>
                  <ArrowDown className="size-4" aria-hidden="true" />
                </Button>
                <Button size="icon" variant="ghost" aria-label={`Remove “${item.alt}”`} onClick={() => void run(() => remove({ id: item.id }))}>
                  <Trash2 className="size-4" aria-hidden="true" />
                </Button>
              </>
            ) : null;
            return (
              <Row
                key={item.id}
                leading={<Image src={item.url} alt="" width={48} height={36} className="h-9 w-12 rounded object-cover" loading="lazy" />}
                title={item.alt}
                subtitle={[item.propertyName, captionSummary(item.caption)].filter(Boolean).join(" · ")}
                onClick={() => { if (canEdit) setEditing(editing === item.id ? null : item.id); }}
                disabled={!canEdit}
                open={editing === item.id}
                trailing={phone ? undefined : tools}
                controls={phone && tools ? <div className="-mt-2 flex gap-1 ps-12">{tools}</div> : undefined}
                detail={<ItemEditor item={item} onDone={() => setEditing(null)} />}
              />
            );
          })}
        </ul>
      ) : <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">No photos yet. Add villa photos below.</p>}
    </section>
  );
}

const captionSummary = (caption: Caption) => {
  const languages = (["en", "th", "zh"] as const).filter((key) => caption[key]);
  return languages.length ? `Captions: ${languages.map((key) => key.toUpperCase()).join(", ")}` : "No captions";
};

const LANGUAGES = [
  { key: "en", label: "Caption (English)" },
  { key: "th", label: "Caption (Thai)" },
  { key: "zh", label: "Caption (Chinese)" },
] as const;

function ItemEditor({ item, onDone }: { item: Item; onDone: () => void }) {
  const update = useMutation(api.marketing.partnerKit.update);
  const id = useId();
  const [alt, setAlt] = useState(item.alt);
  const [caption, setCaption] = useState<Caption>(item.caption);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await update({ id: item.id, alt, caption });
      onDone();
    } catch (err) {
      setError(errorText(err, "Couldn’t save this photo. Try again."));
    } finally {
      setPending(false);
    }
  }
  return (
    <form className="grid gap-3 py-3" onSubmit={(event) => void submit(event)}>
      <div className="grid gap-1.5">
        <FieldLabel htmlFor={`${id}-alt`}>Describe the photo (alt text)</FieldLabel>
        <Input id={`${id}-alt`} value={alt} maxLength={200} onChange={(event) => setAlt(event.target.value)} />
      </div>
      {LANGUAGES.map(({ key, label }) => (
        <div key={key} className="grid gap-1.5">
          <FieldLabel htmlFor={`${id}-${key}`}>{label}</FieldLabel>
          <Textarea id={`${id}-${key}`} rows={2} maxLength={300} lang={key === "zh" ? "zh-CN" : key} value={caption[key] ?? ""}
            onChange={(event) => setCaption({ ...caption, [key]: event.target.value })} />
        </div>
      ))}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <Button type="submit" size="sm" className="justify-self-start" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
    </form>
  );
}

/** The villas' published photos; one click adds a photo to the end of the kit (named after its villa). */
function PhotoPicker({ kit }: { kit: Kit }) {
  const add = useMutation(api.marketing.partnerKit.add);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const inKit = new Set(kit.items.map((item) => item.url));
  const full = kit.items.length >= kit.max;

  async function pick(propertyId: Id<"properties">, name: string, url: string) {
    setAdding(url);
    setError(null);
    try {
      await add({ propertyId, url, alt: name, caption: {} });
    } catch (err) {
      setError(errorText(err, "Couldn’t add this photo. Try again."));
    } finally {
      setAdding(null);
    }
  }

  return (
    <section aria-labelledby="media-kit-add" className="grid gap-3">
      <h3 id="media-kit-add" className="text-sm font-semibold">Add villa photos</h3>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {kit.photos.length ? kit.photos.map((property) => (
        <div key={property.propertyId} className="grid gap-1.5">
          <p className="text-xs font-medium text-muted-foreground">{property.name}</p>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2">
            {property.urls.map((url, index) => {
              const added = inKit.has(url);
              return (
                <li key={url}>
                  <button
                    type="button"
                    disabled={added || full || adding !== null}
                    aria-label={added ? `${property.name} photo ${index + 1}, in the kit` : `Add ${property.name} photo ${index + 1}`}
                    onClick={() => void pick(property.propertyId, property.name, url)}
                    className="relative block aspect-[4/3] w-full overflow-hidden rounded-md border border-border outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
                  >
                    <Image src={url} alt="" width={176} height={132} sizes="6rem" className="size-full object-cover" loading="lazy" />
                    {added ? (
                      <span className="absolute inset-0 grid place-items-center bg-background/60">
                        <Check className="size-5 text-foreground" aria-hidden="true" />
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )) : <p className="text-sm text-muted-foreground">No published villa photos yet.</p>}
    </section>
  );
}
