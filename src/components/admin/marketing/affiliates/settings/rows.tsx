import {
  AlertTriangle, BedDouble, CalendarClock, Clapperboard, Coins, ConciergeBell, DoorOpen, Eye, FileText, Fingerprint, Flower2, Gift,
  HandCoins, Images, KeyRound, Landmark, Languages, Link2, ListOrdered, MessageSquareText, Plus, QrCode, Receipt, Route, Scale,
  Share2, ShieldCheck, Smartphone, Timer, Trash2, Trophy, UserCheck, Users, UtensilsCrossed, Wallet,
} from "lucide-react";
import type { ReactNode } from "react";
import type { Id } from "convex/_generated/dataModel";
import { RAW_MARKETING_RETENTION_DAYS } from "convex/shared/marketingPolicy";
import {
  CATEGORIES, pathKind, type Category, type ChangeKind, type FriendOffer, type PartnerType, type ProgrammeSettings, type Rate,
} from "convex/shared/referralProgram";
import { maskThaiId, thaiIdDigits } from "convex/shared/thaiId";
import { ContactAppBrandIcon } from "@/components/chat/ContactAppBrandIcon";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  CATEGORY_LABEL, CHANNEL, LANGUAGE, METHOD, PAYEE, SIGN_IN, baht, capital, listText, offerLine, ordinal, orderLine, paydayText,
  percentText, plural, rateText, ratesLine, rewardLine, usableText,
} from "../programme-copy";
import { AmountEditor, Chips, Field, MessageEditor, Num, OrderEditor, RateEditor, Unavailable } from "./editors";

type P = ProgrammeSettings;
type Override = P["partners"]["overrides"][number];
const ICON = "size-4 text-muted-foreground";
const HEAD_OFFICE = "Head office (00000)";

/**
 * One setting as one Row. `toggle` rows are an on/off button that saves at once. Others
 * open in place: money rows keep a draft until Save with a reason and a start date; the rest save as they
 * change, when focus leaves a text editor (`onBlur`) or once a stepper pauses (`pause`). `keys` are the
 * change paths the row writes.
 */
export type SettingRow<T = unknown> = {
  id: string;
  title: string;
  icon: ReactNode;
  keys: string[];
  kind: ChangeKind;
  toggle?: boolean;
  onBlur?: boolean;
  /** A stepper row that saves as it changes: one save after the steps pause (or focus leaves), not one per step. */
  pause?: boolean;
  tone?: (value: T) => "warning" | undefined;
  get: (s: P) => T;
  put: (s: P, value: T) => P;
  /** The subtitle: what the setting does, in plain words. */
  effect: (value: T, s: P) => ReactNode;
  edit?: (value: T, set: (value: T) => void, s: P) => ReactNode;
  meta?: (value: T, s: P) => ReactNode;
  chips?: readonly string[];
  /** Removes the item (money rows: with a reason). */
  remove?: (s: P) => P;
  removeLabel?: string;
  /** A plain action row (Add a friend offer). */
  action?: () => void;
  /** An item drafted on this page, not saved yet. */
  isNew?: boolean;
};
const row = <T,>(definition: Omit<SettingRow<T>, "kind"> & { kind?: ChangeKind }) =>
  ({ kind: pathKind(definition.keys[0]!), ...definition }) as unknown as SettingRow;

const inv = (s: P, v: Partial<P["invites"]>): P => ({ ...s, invites: { ...s.invites, ...v } });
const par = (s: P, v: Partial<P["partners"]>): P => ({ ...s, partners: { ...s.partners, ...v } });
const att = (s: P, v: Partial<P["attribution"]>): P => ({ ...s, attribution: { ...s.attribution, ...v } });
const pay = (s: P, v: Partial<P["payouts"]>): P => ({ ...s, payouts: { ...s.payouts, ...v } });
const por = (s: P, v: Partial<P["portal"]>): P => ({ ...s, portal: { ...s.portal, ...v } });
const upsert = <X,>(list: X[], item: X, same: (a: X) => boolean) => (list.some(same) ? list.map((x) => (same(x) ? item : x)) : [...list, item]);
const sameOverride = (a: Override, b: Pick<Override, "affiliateId" | "category">) => a.affiliateId === b.affiliateId && a.category === b.category;

const TYPE_ICON: Record<string, ReactNode> = {
  driver: <Smartphone className={ICON} />, desk: <ConciergeBell className={ICON} />, creator: <Clapperboard className={ICON} />, agency: <Users className={ICON} />,
};
const CAT_ICON: Record<Category, ReactNode> = { stays: <BedDouble className={ICON} />, spa: <Flower2 className={ICON} />, dining: <UtensilsCrossed className={ICON} /> };

export type Partner = { _id: Id<"marketingAffiliates">; name: string; partnerType?: string; status: string };
export type RowsContext = {
  partners: Partner[];
  pending: { offer: FriendOffer | null; type: PartnerType | null; override: Override | null };
  add: { offer: () => void; type: () => void; override: () => void };
};
export type Section = { id: string; title: string; short: string; description: string; rows: SettingRow[] };

/** Fills a share message for the preview: Mali invites a friend to the resort. */
function fillMessage(template: string, s: P) {
  const offer = s.invites.offers[0];
  return template.replaceAll("{name}", "Mali").replaceAll("{resort}", "the resort").replaceAll("{offer}", offer ? offerLine(offer) : "").replaceAll("{link}", "…/i/MALI7K");
}

function Initial({ name }: { name: string }) {
  return <span aria-hidden className="grid size-7 place-items-center rounded-full bg-muted text-[11px] font-bold text-muted-foreground">{[...name][0]?.toUpperCase()}</span>;
}

function offerRow(offer: FriendOffer, isNew: boolean): SettingRow {
  const same = (o: FriendOffer) => o.category === offer.category;
  return row<FriendOffer>({
    id: `offer:${offer.category}`, title: `Friend offer · ${CATEGORY_LABEL[offer.category]}`, icon: CAT_ICON[offer.category],
    keys: [`invites.offers.${offer.category}`], isNew,
    get: (s) => (isNew ? offer : s.invites.offers.find(same) ?? offer),
    put: (s, v) => inv(s, { offers: upsert(s.invites.offers, v, same) }),
    remove: (s) => inv(s, { offers: s.invites.offers.filter((o) => !same(o)) }),
    effect: (v) => `Friends get ${offerLine(v)}`,
    edit: (v, set) => (
      <div className="flex flex-wrap gap-x-6 gap-y-3">
        <Field label="Friend gets">
          <AmountEditor value={v.benefit} label={`${CATEGORY_LABEL[v.category]} offer`} onChange={(benefit) => set({ ...v, benefit })}
            fixed={{ min: 10_000, max: 500_000, step: 10_000, start: 50_000 }} percent={{ max: 5000, start: 1000 }} />
        </Field>
        <Field label="Only when">
          <div className="flex flex-wrap items-center gap-2">
            <ToggleGroup
              variant="segmented" tone="subtle" sizing="fit" aria-label="Minimum" value={v.minimum.kind}
              onValueChange={(kind) => set({ ...v, minimum: kind === "nights" ? { kind, nights: 2 } : kind === "spend" ? { kind, amount: 100_000 } : { kind } })}
            >
              {v.category === "stays" ? <ToggleGroupItem value="nights">Nights</ToggleGroupItem> : null}
              <ToggleGroupItem value="spend">Spend</ToggleGroupItem>
              <ToggleGroupItem value="none">Always</ToggleGroupItem>
            </ToggleGroup>
            {v.minimum.kind === "nights" ? <Num value={v.minimum.nights} min={1} max={14} format={(n) => `${n}+ nights`} onChange={(nights) => set({ ...v, minimum: { kind: "nights", nights } })} label="minimum nights" /> : null}
            {v.minimum.kind === "spend" ? <Num value={v.minimum.amount} min={50_000} max={5_000_000} step={50_000} format={baht} onChange={(amount) => set({ ...v, minimum: { kind: "spend", amount } })} label="minimum spend" /> : null}
          </div>
          {v.minimum.kind === "nights" ? <span className="text-xs text-muted-foreground">Below the site’s own minimum stay this has no effect.</span> : null}
        </Field>
      </div>
    ),
  });
}

function typeRow(type: PartnerType, used: number, isNew: boolean): SettingRow {
  const same = (t: PartnerType) => t.id === type.id;
  return row<PartnerType>({
    id: `type:${type.id}`, title: type.name || "New partner type", icon: TYPE_ICON[type.id] ?? <Users className={ICON} />,
    keys: [`partners.types.${type.id}`], isNew,
    get: (s) => (isNew ? type : s.partners.types.find(same) ?? type),
    put: (s, v) => par(s, { types: upsert(s.partners.types, v, same) }),
    remove: used ? undefined : (s) => par(s, { types: s.partners.types.filter((t) => !same(t)) }),
    effect: (v) => [ratesLine(v.rates), v.note].filter(Boolean).join(" · "),
    meta: () => (used ? <span className="text-xs text-muted-foreground">{plural(used, "partner")}</span> : <StatusBadge tone="muted" label="Unused" />),
    edit: (v, set) => (
      <div className="grid gap-3">
        <div className="flex flex-wrap gap-3">
          <Field label="Name" className="min-w-0 flex-1 basis-44"><Input aria-label="Type name" maxLength={40} value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} /></Field>
          <Field label="How they send guests" className="min-w-0 flex-1 basis-44"><Input aria-label="How they send guests" maxLength={60} value={v.note} onChange={(e) => set({ ...v, note: e.target.value })} /></Field>
        </div>
        <ul className="m-0 grid list-none gap-2 p-0">
          {CATEGORIES.map((category) => (
            <li key={category} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span className="flex w-20 items-center gap-1.5 text-sm font-medium">{CAT_ICON[category]}{CATEGORY_LABEL[category]}</span>
              <RateEditor rate={v.rates[category]} label={`${v.name || "type"} ${CATEGORY_LABEL[category].toLowerCase()} rate`} onChange={(rate) => set({ ...v, rates: { ...v.rates, [category]: rate } })} />
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          Paid on completed bookings and visits only. A fixed ฿ is per booking or visit.{used ? " A type with partners can't be removed." : ""}
        </p>
      </div>
    ),
  });
}

function overrideRow(override: Override, s: P, partners: Partner[], isNew: boolean): SettingRow {
  const partner = partners.find((p) => p._id === override.affiliateId);
  const name = partner?.name ?? "A partner";
  const type = s.partners.types.find((t) => t.id === partner?.partnerType);
  return row<Override>({
    id: isNew ? "override:new" : `override:${override.affiliateId}.${override.category}`, title: isNew ? "New own rate" : name,
    icon: <Initial name={isNew ? "+" : name} />, keys: [`partners.overrides.${override.affiliateId}.${override.category}`], isNew,
    get: (x) => (isNew ? override : x.partners.overrides.find((o) => sameOverride(o, override)) ?? override),
    put: (x, v) => par(x, { overrides: upsert(x.partners.overrides, v, (o) => sameOverride(o, v)) }),
    remove: (x) => par(x, { overrides: x.partners.overrides.filter((o) => !sameOverride(o, override)) }),
    removeLabel: "Use the type's rate",
    effect: (v) => {
      const typeRate = type?.rates[v.category];
      return `${CATEGORY_LABEL[v.category]} ${rateText(v.rate, true)} · ${type ? `${type.name} get ${typeRate ? rateText(typeRate, true) : "—"}` : "no type set"}`;
    },
    meta: () => <StatusBadge tone="accent" label="Own rate" />,
    edit: (v, set) => (
      <div className="grid gap-3">
        {isNew ? (
          <div className="flex flex-wrap gap-3">
            <Field label="Partner" className="min-w-0 flex-1 basis-56">
              <SelectField
                aria-label="Partner" value={v.affiliateId}
                onValueChange={(affiliateId) => set({ ...v, affiliateId: affiliateId as Id<"marketingAffiliates"> })}
                options={partners.filter((p) => p.status !== "archived").map((p) => ({ value: p._id, label: p.name }))}
              />
            </Field>
            <Field label="On">
              <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label="Category" value={v.category} onValueChange={(category) => set({ ...v, category })}>
                {CATEGORIES.map((category) => <ToggleGroupItem key={category} value={category}>{CATEGORY_LABEL[category]}</ToggleGroupItem>)}
              </ToggleGroup>
            </Field>
          </div>
        ) : null}
        <RateEditor rate={v.rate} label={`${name} ${CATEGORY_LABEL[v.category].toLowerCase()} rate`} onChange={(rate) => set({ ...v, rate })} />
        <p className="text-xs text-muted-foreground">A partner’s own rate wins over their type’s, for new bookings.</p>
      </div>
    ),
  });
}

const addRow = (id: string, title: string, effect: string, action: () => void): SettingRow =>
  ({ id, title, icon: <Plus className={ICON} />, keys: [], kind: "money", action, get: () => null, put: (s: P) => s, effect: () => effect }) as SettingRow;

export function settingSections(s: P, ctx: RowsContext): Section[] {
  const { pending } = ctx;
  const offers = s.invites.offers.map((offer) => offerRow(offer, false));
  if (pending.offer) offers.push(offerRow(pending.offer, true));
  const freeCategory = CATEGORIES.find((c) => !s.invites.offers.some((o) => o.category === c));
  const used = (typeId: string) => ctx.partners.filter((p) => p.partnerType === typeId && p.status !== "archived").length;
  const types = s.partners.types.map((type) => typeRow(type, used(type.id), false));
  if (pending.type) types.push(typeRow(pending.type, 0, true));
  const overrides = s.partners.overrides.map((o) => overrideRow(o, s, ctx.partners, false));
  if (pending.override) overrides.push(overrideRow(pending.override, s, ctx.partners, true));

  return [
    {
      id: "invites", title: "Guest invites", short: "Invites",
      description: "What a friend gets, what the inviter gets, and how it's shared.",
      rows: [
        row<boolean>({
          id: "on", title: "Guest invites", icon: <Gift className={ICON} />, keys: ["invites.on"], toggle: true,
          get: (x) => x.invites.on, put: (x, on) => inv(x, { on }),
          effect: (v) => (v ? "Guests can invite friends from My account" : "Off: invite links stop working; credit already earned stays"),
        }),
        row<Pick<P["invites"], "who" | "tier">>({
          id: "who", title: "Who can invite", icon: <UserCheck className={ICON} />, keys: ["invites.who", "invites.tier"],
          get: (x) => ({ who: x.invites.who, tier: x.invites.tier }), put: (x, v) => inv(x, v),
          effect: (v) => (v.who === "stayed" ? "Any guest with a completed stay" : v.who === "members" ? "Members only" : `Guests at ${capital(v.tier)} or above`),
          edit: (v, set) => (
            <div className="flex flex-wrap items-center gap-2">
              <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label="Who can invite" value={v.who} onValueChange={(who) => set({ ...v, who })}>
                <ToggleGroupItem value="stayed">Completed a stay</ToggleGroupItem>
                <ToggleGroupItem value="members">Members</ToggleGroupItem>
                <ToggleGroupItem value="tier">From a tier</ToggleGroupItem>
              </ToggleGroup>
              {v.who === "tier" ? (
                <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label="Lowest tier" value={v.tier} onValueChange={(tier) => set({ ...v, tier })}>
                  <ToggleGroupItem value="silver">Silver</ToggleGroupItem>
                  <ToggleGroupItem value="gold">Gold</ToggleGroupItem>
                  <ToggleGroupItem value="platinum">Platinum</ToggleGroupItem>
                </ToggleGroup>
              ) : null}
            </div>
          ),
        }),
        ...offers,
        ...(freeCategory && !pending.offer ? [addRow("add-offer", "Add a friend offer", `${CATEGORY_LABEL[freeCategory]} has no offer`, ctx.add.offer)] : []),
        row<number>({
          id: "bookWithin", title: "Friend books within", icon: <CalendarClock className={ICON} />, keys: ["invites.bookWithinDays"], pause: true,
          get: (x) => x.invites.bookWithinDays, put: (x, bookWithinDays) => inv(x, { bookWithinDays }),
          effect: (v) => `${plural(v, "day")} of opening the invite link`,
          edit: (v, set) => (
            <div className="grid gap-1.5">
              <Num value={v} min={1} max={90} format={(d) => plural(d, "day")} onChange={set} label="booking window" />
              <span className="text-xs text-muted-foreground">Checked in the friend’s browser; a new guest and one use per guest are the real guards.</span>
            </div>
          ),
        }),
        row<boolean>({
          id: "newGuest", title: "Who counts as new", icon: <Fingerprint className={ICON} />, keys: ["invites.newGuestStrict"], toggle: true,
          get: (x) => x.invites.newGuestStrict, put: (x, newGuestStrict) => inv(x, { newGuestStrict }),
          effect: (v) => (v ? "No earlier booking and no guest record" : "No earlier booking; a guest record from a walk-in is fine"),
        }),
        row<Pick<P["invites"], "reward" | "releaseDays">>({
          id: "reward", title: "Inviter's reward", icon: <Wallet className={ICON} />, keys: ["invites.reward", "invites.releaseDays"],
          get: (x) => ({ reward: x.invites.reward, releaseDays: x.invites.releaseDays }), put: (x, v) => inv(x, v),
          effect: (v) => `${capital(rewardLine(v.reward))}, ${plural(v.releaseDays, "day")} after the friend's stay or treatment`,
          edit: (v, set) => (
            <div className="flex flex-wrap gap-x-6 gap-y-3">
              <Field label="Inviter gets, as resort credit">
                <AmountEditor value={v.reward} label="reward" onChange={(reward) => set({ ...v, reward })}
                  fixed={{ min: 0, max: 500_000, step: 10_000, start: 50_000 }} percent={{ max: 3000, start: 1000 }} />
              </Field>
              <Field label="Released after the stay or treatment">
                <Num value={v.releaseDays} max={60} format={(d) => plural(d, "day")} onChange={(releaseDays) => set({ ...v, releaseDays })} label="release days" />
              </Field>
            </div>
          ),
        }),
        row<Pick<P["invites"], "validMonths" | "usableAt">>({
          id: "credit", title: "Credit valid and usable at", icon: <Coins className={ICON} />, keys: ["invites.validMonths", "invites.usableAt"],
          get: (x) => ({ validMonths: x.invites.validMonths, usableAt: x.invites.usableAt }), put: (x, v) => inv(x, v),
          effect: (v) => `${plural(v.validMonths, "month")} · ${usableText(v.usableAt)} · never cash`,
          edit: (v, set) => (
            <div className="flex flex-wrap gap-x-6 gap-y-3">
              <Field label="Valid for"><Num value={v.validMonths} min={1} max={36} format={(m) => plural(m, "month")} onChange={(validMonths) => set({ ...v, validMonths })} label="validity" /></Field>
              <Field label={<span className="inline-flex items-center gap-1">Usable at<InfoTip label="About where credit is used">Credit is issued at the default branch. Spa-only or dining-only credit isn’t enforced at checkout yet; guests see your choice in their terms.</InfoTip></span>}>
                <Chips
                  label="Usable at" value={v.usableAt} onChange={(usableAt) => set({ ...v, usableAt })}
                  options={CATEGORIES.map((c) => ({ id: c, label: CATEGORY_LABEL[c], unavailable: c === "stays" ? "Checkout can't take credit on a stay yet." : undefined }))}
                />
              </Field>
            </div>
          ),
        }),
        row<number>({
          id: "cap", title: "Yearly cap", icon: <Timer className={ICON} />, keys: ["invites.capPerYear"],
          get: (x) => x.invites.capPerYear, put: (x, capPerYear) => inv(x, { capPerYear }),
          effect: (v) => `Up to ${plural(v, "reward")} per guest a year`,
          edit: (v, set) => <Num value={v} min={1} max={50} format={(n) => `${n} a year`} onChange={set} label="yearly cap" />,
        }),
        row<P["invites"]["milestones"]>({
          id: "milestones", title: "Milestone bonuses", icon: <Trophy className={ICON} />, keys: ["invites.milestones"],
          get: (x) => x.invites.milestones, put: (x, milestones) => inv(x, { milestones }),
          effect: (v) => (v.length ? v.map((m) => `${m.friends} friends → +${baht(m.bonus)}`).join(" · ") : "None"),
          edit: (v, set) => (
            <div className="grid gap-2">
              <ul className="m-0 grid list-none gap-2 p-0">
                {v.map((m, index) => (
                  <li key={index} className="flex flex-wrap items-center gap-2 text-sm">
                    At <Num value={m.friends} min={2} max={50} format={(n) => `${n} friends`} onChange={(friends) => set(v.map((x, i) => (i === index ? { ...x, friends } : x)))} label="friends for this bonus" />
                    add <Num value={m.bonus} min={10_000} max={1_000_000} step={10_000} format={baht} onChange={(bonus) => set(v.map((x, i) => (i === index ? { ...x, bonus } : x)))} label="bonus" />
                    <Button type="button" size="icon" variant="ghost" className="size-9" aria-label={`Remove the ${m.friends}-friend bonus`} onClick={() => set(v.filter((_, i) => i !== index))}><Trash2 className="size-4" /></Button>
                  </li>
                ))}
              </ul>
              {v.length < 5 ? (
                <Button type="button" size="sm" variant="outline" className="justify-self-start"
                  onClick={() => set([...v, { friends: Math.min(50, Math.max(2, ...v.map((m) => m.friends + 2), 2)), bonus: 100_000 }])}>
                  <Plus className="size-4" />Add a milestone
                </Button>
              ) : null}
            </div>
          ),
        }),
        row<P["invites"]["channels"]>({
          id: "channels", title: "Share buttons", icon: <Share2 className={ICON} />, keys: ["invites.channels"],
          get: (x) => x.invites.channels, put: (x, channels) => inv(x, { channels }),
          effect: (v) => listText(v.map((c) => CHANNEL[c])),
          edit: (v, set) => (
            <Chips label="Share buttons" value={v} onChange={set} options={[
              { id: "line", label: "LINE", icon: <ContactAppBrandIcon app="line" className="size-4" /> },
              { id: "whatsapp", label: "WhatsApp", icon: <ContactAppBrandIcon app="whatsapp" className="size-4" iconClassName="size-3" /> },
              { id: "messenger", label: "Messenger", icon: <ContactAppBrandIcon app="facebook" className="size-4" iconClassName="size-3" /> },
              { id: "copy", label: "Copy link", icon: <Link2 className="size-3.5" /> },
              { id: "qr", label: "QR code", icon: <QrCode className="size-3.5" /> },
            ]} />
          ),
        }),
        row<P["invites"]["message"]>({
          id: "message", title: "Share message", icon: <MessageSquareText className={ICON} />, keys: ["invites.message"], onBlur: true,
          get: (x) => x.invites.message, put: (x, message) => inv(x, { message }),
          effect: (v, x) => `“${fillMessage(v.en, x)}”`,
          edit: (v, set, x) => <MessageEditor value={v} onChange={set} preview={(text) => fillMessage(text, x)} />,
        }),
      ],
    },
    {
      id: "partners", title: "Partners and commission", short: "Partners",
      description: "Rates per partner type and category. A partner's own rate wins over their type's.",
      rows: [
        ...types,
        ...(s.partners.types.length < 12 && !pending.type ? [addRow("add-type", "Add a partner type", "Boat operators, wedding planners, …", ctx.add.type)] : []),
        row<P["partners"]["basis"]>({
          id: "basis", title: "Commission is counted on", icon: <Scale className={ICON} />, keys: ["partners.basis"],
          get: (x) => x.partners.basis, put: (x, basis) => par(x, { basis }),
          effect: (v) => (v === "net" ? "What the guest paid, less the VAT it includes" : "The full bill, VAT included"),
          edit: (v, set) => (
            <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label="Commission basis" value={v} onValueChange={set}>
              <ToggleGroupItem value="net">Net, before VAT</ToggleGroupItem>
              <ToggleGroupItem value="gross">Gross</ToggleGroupItem>
            </ToggleGroup>
          ),
        }),
        row<number>({
          id: "minBooking", title: "Minimum booking value", icon: <Receipt className={ICON} />, keys: ["partners.minBooking"],
          get: (x) => x.partners.minBooking, put: (x, minBooking) => par(x, { minBooking }),
          effect: (v) => (v ? `Bookings under ${baht(v)} earn nothing` : "None: every completed booking earns"),
          edit: (v, set) => <Num value={v} max={2_000_000} step={50_000} format={(n) => (n ? baht(n) : "None")} onChange={set} label="minimum booking value" />,
        }),
        ...overrides,
        ...(!pending.override && ctx.partners.some((p) => p.status !== "archived") ? [addRow("add-override", "Give a partner their own rate", "Wins over their type's rate", ctx.add.override)] : []),
      ],
    },
    {
      id: "attribution", title: "Attribution and review", short: "Attribution",
      description: "Who gets credit for a booking, and what waits for a person.",
      rows: [
        row<number>({
          id: "clickDays", title: "Click window", icon: <Link2 className={ICON} />, keys: ["attribution.clickDays"],
          get: (x) => x.attribution.clickDays, put: (x, clickDays) => att(x, { clickDays }),
          effect: (v) => `A partner's link counts for ${plural(v, "day")} after a click`,
          edit: (v, set) => <Num value={v} min={1} max={Math.min(90, RAW_MARKETING_RETENTION_DAYS)} format={(d) => plural(d, "day")} onChange={set} label="click window" />,
        }),
        row<P["attribution"]["order"]>({
          id: "order", title: "Who wins when two claim a booking", icon: <ListOrdered className={ICON} />, keys: ["attribution.order"],
          get: (x) => x.attribution.order, put: (x, order) => att(x, { order }),
          effect: (v) => `${capital(orderLine(v))} · one gets the booking`,
          edit: (v, set) => <OrderEditor value={v} onChange={set} />,
        }),
        row<P["attribution"]["conflicts"]>({
          id: "conflicts", title: "When two claim one booking", icon: <Route className={ICON} />, keys: ["attribution.conflicts"],
          get: (x) => x.attribution.conflicts, put: (x, conflicts) => att(x, { conflicts }),
          effect: (v) => (v === "prepick" ? "Pre-picked by the order above; staff can change it in Review" : "Always sent to Review; nothing is paid until someone picks"),
          edit: (v, set) => (
            <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label="Conflicts" value={v} onValueChange={set}>
              <ToggleGroupItem value="prepick">Pre-pick, staff can change</ToggleGroupItem>
              <ToggleGroupItem value="review">Always review</ToggleGroupItem>
            </ToggleGroup>
          ),
        }),
        row<P["attribution"]["selfChecks"]>({
          id: "selfChecks", title: "Self-invite checks", icon: <ShieldCheck className={ICON} />, keys: ["attribution.selfChecks"],
          get: (x) => x.attribution.selfChecks, put: (x, selfChecks) => att(x, { selfChecks }),
          effect: (v) => {
            const on = (["email", "phone", "card"] as const).filter((k) => v[k]);
            return on.length ? `Same ${listText([...on], "or")} as the inviter → Review` : "Off: self-invites aren't checked";
          },
          edit: (v, set) => (
            <Chips
              label="Flag when the friend has the inviter's" minOne={false} value={(["email", "phone", "card"] as const).filter((k) => v[k])}
              onChange={(on) => set({ email: on.includes("email"), phone: on.includes("phone"), card: on.includes("card") })}
              options={(["email", "phone", "card"] as const).map((k) => ({ id: k, label: `Same ${k}`, unavailable: k === "card" ? "Payments don't record a card fingerprint yet." : undefined }))}
            />
          ),
        }),
        row<number>({
          id: "device", title: "Busy device", icon: <Smartphone className={ICON} />, keys: ["attribution.deviceLimit"], pause: true,
          get: (x) => x.attribution.deviceLimit, put: (x, deviceLimit) => att(x, { deviceLimit }),
          effect: (v) => `Flag more than ${plural(v, "booking")} a week from one device`,
          edit: (v, set) => (
            <div className="grid gap-1.5">
              <Num value={v} min={1} max={20} format={(n) => `${n} a week`} onChange={set} label="bookings a week" />
              <span className="text-xs text-muted-foreground">Counts only guests who allowed analytics.</span>
            </div>
          ),
        }),
        row<number>({
          id: "approveAbove", title: "Approve by hand above", icon: <HandCoins className={ICON} />, keys: ["attribution.approveAbove"],
          get: (x) => x.attribution.approveAbove, put: (x, approveAbove) => att(x, { approveAbove }),
          effect: (v) => `Commission or credit over ${baht(v)} on one booking waits for you`,
          edit: (v, set) => <Num value={v} min={50_000} max={5_000_000} step={50_000} format={baht} onChange={set} label="approval threshold" />,
        }),
      ],
    },
    {
      id: "payouts", title: "Payouts and tax", short: "Payouts",
      description: "When commission is approved and paid, and what is withheld.",
      rows: [
        row<number>({
          id: "hold", title: "Hold", icon: <Timer className={ICON} />, keys: ["payouts.holdDays"],
          get: (x) => x.payouts.holdDays, put: (x, holdDays) => pay(x, { holdDays }),
          effect: (v) => `Commission is approved ${plural(v, "day")} after the stay or treatment`,
          edit: (v, set) => <Num value={v} max={60} format={(d) => plural(d, "day")} onChange={set} label="hold" />,
        }),
        row<Pick<P["payouts"], "schedule" | "payday">>({
          id: "payday", title: "Payday", icon: <CalendarClock className={ICON} />, keys: ["payouts.schedule", "payouts.payday"],
          get: (x) => ({ schedule: x.payouts.schedule, payday: x.payouts.payday }), put: (x, v) => pay(x, v),
          effect: (v) => capital(paydayText(v)),
          edit: (v, set) => (
            <div className="flex flex-wrap items-center gap-2">
              <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label="Payout schedule" value={v.schedule} onValueChange={(schedule) => set({ ...v, schedule })}>
                <ToggleGroupItem value="monthly">Monthly</ToggleGroupItem>
                <ToggleGroupItem value="biweekly">Every two weeks</ToggleGroupItem>
              </ToggleGroup>
              {v.schedule === "monthly"
                ? <Num value={v.payday} min={1} max={28} format={(d) => `on the ${ordinal(d)}`} onChange={(payday) => set({ ...v, payday })} label="payday" />
                : <span className="text-xs text-muted-foreground">on Fridays</span>}
            </div>
          ),
        }),
        row<Pick<P["payouts"], "minPayout" | "carryOver">>({
          id: "minPayout", title: "Minimum payout", icon: <Coins className={ICON} />, keys: ["payouts.minPayout", "payouts.carryOver"],
          get: (x) => ({ minPayout: x.payouts.minPayout, carryOver: x.payouts.carryOver }), put: (x, v) => pay(x, v),
          effect: (v) => `${baht(v.minPayout)}; less ${v.carryOver ? "carries over to the next payday" : "waits until it reaches it"}`,
          edit: (v, set) => (
            <div className="flex flex-wrap items-center gap-2">
              <Num value={v.minPayout} max={1_000_000} step={10_000} format={baht} onChange={(minPayout) => set({ ...v, minPayout })} label="minimum payout" />
              <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label="Under the minimum" value={v.carryOver ? "carry" : "wait"} onValueChange={(x) => set({ ...v, carryOver: x === "carry" })}>
                <ToggleGroupItem value="carry">Carry over</ToggleGroupItem>
                <ToggleGroupItem value="wait">Wait</ToggleGroupItem>
              </ToggleGroup>
            </div>
          ),
        }),
        row<P["payouts"]["methods"]>({
          id: "methods", title: "Payout methods", icon: <Landmark className={ICON} />, keys: ["payouts.methods"],
          get: (x) => x.payouts.methods, put: (x, methods) => pay(x, { methods }),
          effect: (v) => `${listText(v.map((m) => METHOD[m]), "or")}; you transfer, then mark paid`,
          edit: (v, set) => <Chips label="Payout methods" value={v} onChange={set} options={(Object.keys(METHOD) as (keyof typeof METHOD)[]).map((m) => ({ id: m, label: METHOD[m] }))} />,
        }),
        row<P["payouts"]["withholding"]>({
          id: "withholding", title: "Withholding tax", icon: <AlertTriangle className="size-4 text-amber-700 dark:text-amber-400" />, keys: ["payouts.withholding"],
          tone: () => "warning",
          get: (x) => x.payouts.withholding, put: (x, withholding) => pay(x, { withholding }),
          effect: (v) => (
            <>
              {v.map((w) => `${PAYEE[w.payee]} ${w.bps === null ? "progressive" : percentText(w.bps)}`).join(" · ")}
              <span className="block font-medium text-amber-800 dark:text-amber-300">Your accountant confirms these before the first payout.</span>
            </>
          ),
          edit: (v, set) => (
            <div className="grid gap-2">
              <ul className="m-0 grid list-none gap-2 p-0">
                {v.map((w) => (
                  <li key={w.payee} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-sm sm:grid-cols-[minmax(0,10rem)_auto_minmax(0,1fr)]">
                    <span className="font-medium">{PAYEE[w.payee]}</span>
                    {w.bps === null
                      ? <span className="text-xs text-muted-foreground">Progressive, by the payee’s year</span>
                      : <Num value={w.bps} max={3000} step={50} format={percentText} onChange={(bps) => set(v.map((x) => (x.payee === w.payee ? { ...x, bps } : x)))} label={`${PAYEE[w.payee]} withholding`} />}
                    <span className="text-xs text-muted-foreground max-sm:col-span-2">{w.form}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">Rates follow the payee type a partner picks in their portal. A Thai individual’s commission is 40(2) income, taxed at progressive rates; finance enters it on each statement.</p>
            </div>
          ),
        }),
        row<boolean>({
          id: "issue50", title: "50 ทวิ certificates", icon: <FileText className={ICON} />, keys: ["payouts.issue50"], toggle: true,
          get: (x) => x.payouts.issue50, put: (x, issue50) => pay(x, { issue50 }),
          effect: (v) => (v ? "Made with every payout that withholds tax, in the partner's portal" : "Off: you issue them yourself"),
        }),
        row<Pick<P["payouts"], "resortTaxId" | "resortBranch">>({
          id: "taxId", title: "Resort's tax ID on certificates", icon: <KeyRound className={ICON} />, keys: ["payouts.resortTaxId", "payouts.resortBranch"], onBlur: true,
          tone: (v) => (v.resortTaxId ? undefined : "warning"),
          get: (x) => ({ resortTaxId: x.payouts.resortTaxId, resortBranch: x.payouts.resortBranch }), put: (x, v) => pay(x, v),
          effect: (v) => {
            const digits = thaiIdDigits(v.resortTaxId);
            return digits ? `${maskThaiId(digits)} · ${v.resortBranch || "branch not set"}` : "Not set: payouts wait until it's filled in";
          },
          edit: (v, set) => {
            const head = v.resortBranch === HEAD_OFFICE || v.resortBranch === "";
            return (
              <div className="flex flex-wrap gap-3">
                <Field label="Tax ID" className="min-w-0 flex-1 basis-44">
                  <Input aria-label="Tax ID" inputMode="numeric" maxLength={17} value={v.resortTaxId} onChange={(e) => set({ ...v, resortTaxId: e.target.value })} />
                </Field>
                <Field label="Branch" className="min-w-0 flex-1 basis-44">
                  <div className="flex flex-wrap items-center gap-2">
                    <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label="Branch" value={head ? "head" : "branch"}
                      onValueChange={(x) => set({ ...v, resortBranch: x === "head" ? HEAD_OFFICE : "00001" })}>
                      <ToggleGroupItem value="head">Head office</ToggleGroupItem>
                      <ToggleGroupItem value="branch">Branch</ToggleGroupItem>
                    </ToggleGroup>
                    {!head ? <Input aria-label="Branch number" inputMode="numeric" maxLength={5} className="w-24" value={v.resortBranch} onChange={(e) => set({ ...v, resortBranch: e.target.value })} /> : null}
                  </div>
                </Field>
              </div>
            );
          },
        }),
      ],
    },
    {
      id: "portal", title: "Partner portal and privacy", short: "Portal",
      description: "What partners see and use. Guests are masked unless you say otherwise.",
      rows: [
        row<P["portal"]["signIn"]>({
          id: "signIn", title: "Partner sign-in", icon: <KeyRound className={ICON} />, keys: ["portal.signIn"],
          get: (x) => x.portal.signIn, put: (x, signIn) => por(x, { signIn }),
          effect: (v) => `${listText(v.map((m) => SIGN_IN[m]), "or")}; no passwords`,
          edit: (v, set) => (
            <div className="grid gap-1.5">
              <Chips label="Sign-in" value={v} onChange={set} options={[
                { id: "line", label: "LINE", icon: <ContactAppBrandIcon app="line" className="size-4" /> },
                { id: "sms", label: SIGN_IN.sms },
                { id: "email", label: SIGN_IN.email },
              ]} />
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                Changes the buttons on the join page only.
                <InfoTip label="About partner sign-in">Each method also needs its sign-in turned on in Clerk: LINE needs the LINE connection, SMS needs phone sign-in.</InfoTip>
              </span>
            </div>
          ),
        }),
        row<P["portal"]["guestName"]>({
          id: "guestName", title: "Guest names", icon: <Eye className={ICON} />, keys: ["portal.guestName"],
          get: (x) => x.portal.guestName, put: (x, guestName) => por(x, { guestName }),
          effect: (v) => (v === "masked" ? "Partners see a first letter only (ค***)" : "Partners see a first name, never a surname"),
          edit: (v, set) => (
            <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label="Guest names" value={v} onValueChange={set}>
              <ToggleGroupItem value="masked">First letter</ToggleGroupItem>
              <ToggleGroupItem value="first">First name</ToggleGroupItem>
            </ToggleGroup>
          ),
        }),
        row<boolean>({
          id: "showDates", title: "Booking dates", icon: <CalendarClock className={ICON} />, keys: ["portal.showDates"], toggle: true,
          get: (x) => x.portal.showDates, put: (x, showDates) => por(x, { showDates }),
          effect: (v) => (v ? "Partners see when each guest booked" : "Hidden from partners"),
        }),
        row<boolean>({
          id: "showAmounts", title: "What guests spent", icon: <Receipt className={ICON} />, keys: ["portal.showAmounts"], toggle: true,
          get: (x) => x.portal.showAmounts, put: (x, showAmounts) => por(x, { showAmounts }),
          effect: (v) => (v ? "Partners see each booking's amount" : "Hidden: partners see only their commission"),
        }),
        row<P["portal"]["destinations"]>({
          id: "destinations", title: "Link destinations", icon: <DoorOpen className={ICON} />, keys: ["portal.destinations"],
          get: (x) => x.portal.destinations, put: (x, destinations) => por(x, { destinations }),
          effect: (v) => `Partners can link to ${listText(v.map((c) => CATEGORY_LABEL[c].toLowerCase()))}`,
          edit: (v, set) => <Chips label="Link destinations" value={v} onChange={set} options={CATEGORIES.map((c) => ({ id: c, label: CATEGORY_LABEL[c] }))} />,
        }),
        row<P["portal"]["languages"]>({
          id: "languages", title: "Languages", icon: <Languages className={ICON} />, keys: ["portal.languages"],
          get: (x) => x.portal.languages, put: (x, languages) => por(x, { languages }),
          effect: (v) => `Links and the portal in ${listText(v.map((l) => LANGUAGE[l]))}`,
          edit: (v, set) => <Chips label="Languages" value={v} onChange={set} options={(Object.keys(LANGUAGE) as (keyof typeof LANGUAGE)[]).map((l) => ({ id: l, label: LANGUAGE[l] }))} />,
        }),
        row<boolean>({
          id: "mediaKit", title: "Media kit", icon: <Images className={ICON} />, keys: ["portal.mediaKit"], toggle: true,
          get: (x) => x.portal.mediaKit, put: (x, mediaKit) => por(x, { mediaKit }),
          effect: (v) => (v ? "Partners download the photos you've cleared" : "Off: partners use their own photos"),
        }),
        row<P["portal"]["joining"]>({
          id: "joining", title: "Joining", icon: <Users className={ICON} />, keys: ["portal.joining"],
          get: (x) => x.portal.joining, put: (x, joining) => por(x, { joining }),
          effect: (v) => (v === "invite" ? "Invite only: you send each partner a sign-up link" : "Anyone can apply on a public form; you approve each one"),
          edit: () => (
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="info" label="Invite only" />
              <Unavailable label="Public apply form">There is no public apply form yet. Partners join by an invite link from Invite partner.</Unavailable>
            </div>
          ),
        }),
      ],
    },
  ];
}

/** A new item's starting values. */
export function newOffer(category: Category): FriendOffer {
  return { id: `o-${category}`, category, benefit: { kind: "fixed", amount: 30_000 }, minimum: { kind: "spend", amount: 100_000 } };
}
export function newType(): PartnerType {
  const off: Rate = { kind: "off" };
  return { id: `t${Date.now().toString(36)}`, name: "", note: "", rates: { stays: off, spa: { kind: "percent", bps: 1000 }, dining: off } };
}
export function newOverride(partners: Partner[], s: P): Override | null {
  const partner = partners.find((p) => p.status !== "archived");
  if (!partner) return null;
  const type = s.partners.types.find((t) => t.id === partner.partnerType);
  return { affiliateId: partner._id, category: "stays", rate: type?.rates.stays.kind === "off" || !type ? { kind: "percent", bps: 1000 } : type.rates.stays };
}
