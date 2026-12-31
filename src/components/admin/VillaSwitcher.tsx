import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { AppHref } from "@/platform/href";
import { useRouter } from "@/platform/navigation";

/** The villa's name in its editor opens the other villas (379). The open tab stays; unsaved changes are asked about by the page's guard. */
export function VillaSwitcher({ propertyId, name, tab }: { propertyId: string; name: string; tab: string }) {
  const router = useRouter();
  // Asked only once the list is opened: the editor itself needs just its own villa.
  const [asked, setAsked] = useState(false);
  const villas = useQuery(api.catalog.properties.adminList, asked ? {} : "skip");
  const options = villas ?? [{ _id: propertyId, name }];
  return (
    <Select value={propertyId} onOpenChange={(open) => { if (open) setAsked(true); }}
      onValueChange={(next) => router.push(`/admin/properties/${next}${tab === "details" ? "" : `?tab=${tab}`}` as AppHref)}>
      {/* Looks like the heading it is, with a chevron; a 44px target on touch. */}
      <SelectTrigger aria-label={`Villa: ${name}. Switch villa`} className="h-auto min-h-9 w-auto max-w-full gap-1.5 border-0 bg-transparent px-0 text-lg font-semibold shadow-none pointer-coarse:min-h-11 [&>span]:[overflow-wrap:anywhere] [&>span]:whitespace-normal [&>span]:text-left">
        <SelectValue>{name}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((villa) => <SelectItem key={villa._id} value={villa._id}>{villa.name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
