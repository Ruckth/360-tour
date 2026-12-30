import { Switch } from "@/components/ui/switch";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useNow } from "@/lib/staff-bookings";
import { resortDateTime, resortTodayIso, resortTime24 } from "convex/shared/time";
import { MONEY_METHOD_LABELS } from "./admin-bookings-shared";
import { heardLine } from "./guest-news";
import { cn } from "@/lib/utils";

/**
 * Form pieces shared by the booking money dialogs: the business date something happened (any
 * past date, never the future), how money moved, and whether the guest is emailed.
 */

/** A resort-time date and time, defaulting to when the dialog opened. Returns the timestamp or null. */
export function useEffectiveTime(initial?: number) {
  const now = useNow();
  const [opened] = useState(() => initial ?? Date.now());
  const [date, setDate] = useState(resortTodayIso(opened));
  const [time, setTime] = useState(resortTime24(opened));
  const at = date && /^\d{2}:\d{2}$/.test(time) ? resortDateTime(date, time) : Number.NaN;
  // The server allows a few minutes of clock drift; anything later is a future date.
  const valid = Number.isFinite(at) && at <= Math.max(now, opened) + 5 * 60_000;
  const edited = date !== resortTodayIso(opened) || time !== resortTime24(opened);
  return { date, setDate, time, setTime, at: valid ? at : null, future: Number.isFinite(at) && !valid, today: resortTodayIso(Math.max(now, opened)), edited };
}

/**
 * "Received now · Change", as at the till: when the money moved is usually now, so the date and
 * time (and anything passed as children, such as a note) stay folded until Change.
 */
export function ReceivedAtField({
  id,
  verb = "Received",
  label,
  value,
  children,
}: {
  id: string;
  /** "Received", "Effective". */
  verb?: string;
  /** Label of the date field once open, e.g. "Received on". */
  label: string;
  value: ReturnType<typeof useEffectiveTime>;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="grid min-w-0 gap-2">
      <p className="flex min-h-11 flex-wrap items-center gap-x-1.5 text-sm">
        <span className="text-muted-foreground">
          {value.edited ? <>{verb} <span className="font-sans tabular-nums">{value.date} · {value.time}</span> Bangkok</> : `${verb} now`}
        </span>
        <span aria-hidden className="text-muted-foreground">·</span>
        <Button
          type="button"
          variant="link"
          aria-expanded={open}
          aria-controls={`${id}-at`}
          aria-label={`Change ${verb.toLowerCase()} time`}
          className="min-h-11 px-0 text-sm"
          onClick={() => setOpen((current) => !current)}
        >
          Change
        </Button>
      </p>
      {open ? (
        <div id={`${id}-at`} className="grid min-w-0 gap-3">
          <EffectiveTimeFields id={id} label={label} value={value} />
          {children}
        </div>
      ) : value.future ? (
        <p className="text-xs text-destructive">Pick a time that has already happened.</p>
      ) : value.at === null ? (
        <p className="text-xs text-destructive">Enter a date and time.</p>
      ) : null}
    </div>
  );
}

export function EffectiveTimeFields({
  id,
  label,
  value,
}: {
  id: string;
  label: string;
  value: ReturnType<typeof useEffectiveTime>;
}) {
  return (
    <div className="grid gap-2">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8.5rem]">
        <div className="grid gap-2">
          <Label htmlFor={`${id}-date`}>{label}</Label>
          <DatePicker id={`${id}-date`} value={value.date} onValueChange={value.setDate} max={value.today} aria-label={label} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor={`${id}-time`}>Time (Bangkok)</Label>
          <Input id={`${id}-time`} type="time" required value={value.time} onChange={(event) => value.setTime(event.target.value)} />
        </div>
      </div>
      {value.future ? <p className="text-xs text-destructive">Pick a time that has already happened.</p> : null}
    </div>
  );
}

export function MethodPicker<T extends string>({
  label,
  methods,
  value,
  onChange,
}: {
  label: string;
  methods: readonly T[];
  /** `null` selects nothing until staff pick one. */
  value: T | null;
  onChange: (value: T) => void;
}) {
  const labelId = useId();
  return (
    <div className="grid gap-2">
      <span className="text-sm font-medium" id={labelId}>{label}</span>
      <ToggleGroup<T | ""> variant="segmented" tone="subtle" value={value ?? ""} onValueChange={(next) => { if (next) onChange(next); }} aria-labelledby={labelId} className={cn("flex-wrap gap-1 rounded-full bg-muted p-1", methods.length > 5 && "grid grid-cols-[repeat(auto-fit,minmax(6rem,1fr))] rounded-2xl sm:flex sm:rounded-full")}>
        {methods.map((method) => (
          <ToggleGroupItem key={method} value={method} className="min-h-11 min-w-11 rounded-full px-1 group-data-[variant=segmented]/toggle:flex-auto max-sm:group-data-[variant=segmented]/toggle:text-[13px] sm:px-3">
            {MONEY_METHOD_LABELS[method] ?? method}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}

type StayNews = { bookingId: Id<"bookings">; message: "confirmed" | "changed" | "cancelled"; /** What staff typed and have not saved. */ email?: string; phone?: string };
type NotifyProps = {
  id: string;
  guestEmail?: string;
  /** The viewer may not see the guest's contact, so whether an email is on file is unknown here. */
  hidden?: boolean;
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** What the message is about, e.g. "the cancellation". */
  action: string;
  /** For a stay that exists: who would hear of it while booking messages are on. */
  news?: StayNews;
  /** Shown when nothing can go and booking messages are off. */
  none?: ReactNode;
};

/** One action-labelled notification choice; defaults and explicit opt-in stay with the caller. */
export function NotifyGuestField({ news, ...props }: NotifyProps) {
  return news ? <NotifyOfStay news={news} {...props} /> : <EmailGuestField {...props} />;
}

/** While booking messages are on, the guest may hear of it by another app than email, and the server says which. */
function NotifyOfStay({ news, ...props }: Omit<NotifyProps, "news"> & { news: StayNews }) {
  const heard = useQuery(api.notifications.admin.beforeStayChange, news);
  const { id, guestEmail, checked, onChange, action } = props;
  if (!heard) return <EmailGuestField {...props} />;
  if (heard.nothing) return <p className="text-xs text-muted-foreground wrap-anywhere">{heardLine(heard, news.message)}</p>;
  return (
    <NotifyChoice id={id} label={`Tell the guest about ${action}`} checked={checked} onChange={onChange}>
      {checked ? <>{heardLine(heard, news.message)}{heard.apps.includes("email") && guestEmail ? <><br />{guestEmail}</> : null}</> : "Nothing is sent to the guest."}
    </NotifyChoice>
  );
}

function EmailGuestField({ id, guestEmail, hidden = false, checked, onChange, action, none = <p className="text-xs text-muted-foreground">No guest email on file.</p> }: Omit<NotifyProps, "news">) {
  if (!guestEmail && !hidden) return none;
  return (
    <NotifyChoice id={id} label={`Email guest about ${action}`} checked={checked} onChange={onChange}>
      {guestEmail || "Sent only if an email is on file. You can’t see it."}
    </NotifyChoice>
  );
}

function NotifyChoice({ id, label, checked, onChange, children }: { id: string; label: string; checked: boolean; onChange: (checked: boolean) => void; children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="flex min-h-12 items-center justify-between gap-3 text-sm">
        <span>{label}</span>
        <Switch id={id} checked={checked} onCheckedChange={onChange} aria-describedby={`${id}-email`} />
      </label>
      <p id={`${id}-email`} className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{children}</p>
    </div>
  );
}
