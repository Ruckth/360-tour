import { FileText, ImageOff, PenLine } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useState } from "react";
import { Marks } from "./Marks";
import { useFileUrl, useSeen, type CustomerFile } from "../use-files";

/** The small picture of a file; a paper without one shows an icon. Decorative: the button around it has the words. */
export function Thumb({ file, className }: { file: CustomerFile; className?: string }) {
  const { ref, seen } = useSeen<HTMLSpanElement>();
  // The thumbnail has the picture's own proportions.
  const [ratio, setRatio] = useState<number>();
  const picture = file.hasThumb || file.contentType.startsWith("image/");
  const { url, failed } = useFileUrl(picture ? file.id : null, "thumb", seen);
  const Icon = failed ? ImageOff : file.kind === "signature" ? PenLine : FileText;
  return (
    <span ref={ref} aria-hidden className={cn("relative grid aspect-square place-items-center overflow-hidden rounded-lg bg-muted", className)}>
      {url ? (
        <>
          {/* eslint-disable-next-line react-app/no-raw-img -- a private file held in memory (blob:), which no image service can read */}
          <img src={url} alt="" draggable={false} /* A signature is wide: cropped to the square, its ink can fall outside. */
            className={cn("size-full", file.kind === "signature" ? "bg-white object-contain" : "object-cover")} onLoad={event => setRatio(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight || 1)} />
          {ratio ? <Marks marks={file.marks} ratio={ratio} cover /> : null}
        </>
      ) : picture && !failed ? <Skeleton className="size-full" /> : <Icon className="size-7 text-muted-foreground" />}
    </span>
  );
}
