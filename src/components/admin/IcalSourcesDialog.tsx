import { useAction, useMutation, useQuery } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { api } from 'convex/_generated/api';
import type { Id } from 'convex/_generated/dataModel';
import { nextLinkKey, SITES, type Site } from 'convex/shared/siteStays';
import { useId, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Disclosure } from '@/components/ui/disclosure';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { useConfirm } from '@/components/admin/ConfirmDialog';
import { StatusBadge } from '@/components/admin/StatusBadge';
import { sourceLabel } from '@/components/admin/labels';
import { errorText } from '@/shared/format/errors';
import { staffDate, staffDateTime } from '@/shared/format/dates';
import { resortMidnight } from 'convex/shared/time';
import { useMayBook } from './may-book';
import { useWork } from './SiteStayDetails';

type Property = { _id: Id<'properties'>; name: string };
type Source = FunctionReturnType<typeof api.bookings.calendar.ical.listSources>[number];
type SyncResult = FunctionReturnType<typeof api.bookings.calendar.ical.syncSource>;

const nightsText = (count: number) => `${count} ${count === 1 ? 'night' : 'nights'}`;
/** What a read did, in one line. */
const readText = (result: Extract<SyncResult, { ok: true }>) =>
  `${nightsText(result.blockedNights)} closed here.${result.conflicts ? ` ${nightsText(result.conflicts)} overlap another stay: see Today.` : ''}`;

/** `villa`: the one a link asks for; the first otherwise. */
export function IcalSourcesDialog({ open, onClose, properties, villa }: { open: boolean; onClose: () => void; properties: Property[]; villa?: string | null }) {
  const [propertyId, setPropertyId] = useState<Id<'properties'> | ''>('');
  const selected = propertyId || (properties.find(property => property._id === villa) ?? properties[0])?._id;

  return <Dialog open={open} onOpenChange={value => { if (!value) { setPropertyId(''); onClose(); } }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader><DialogTitle>Calendar links</DialogTitle><DialogDescription>A night sold on one site closes on all of them.</DialogDescription></DialogHeader>
      <div className="grid gap-4 text-sm">
        <div className="grid gap-2">
          <Label>Villa</Label>
          <Select value={selected ?? ''} onValueChange={value => setPropertyId(value as Id<'properties'>)}>
            <SelectTrigger className="rounded-lg" aria-label="Villa"><SelectValue /></SelectTrigger>
            <SelectContent>
              {properties.map(property => <SelectItem key={property._id} value={property._id}>{property.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {open && selected ? <IcalSourcesPanel key={selected} propertyId={selected} /> : null}
      </div>
    </DialogContent>
  </Dialog>;
}

/** Our link for one site, or the first one when `key` is empty. */
function linkFor(token: string, key: string) {
  const site = process.env.NEXT_PUBLIC_CONVEX_SITE_URL || process.env.NEXT_PUBLIC_CONVEX_URL?.replace(/\.convex\.cloud$/, '.convex.site');
  return `${site ?? ''}/ical/export?token=${encodeURIComponent(token)}${key ? `&for=${key}` : ''}`;
}

/** One villa's calendars: each site with what we read from it and the link of ours it reads. Also in the villa editor. */
export function IcalSourcesPanel({ propertyId }: { propertyId: Id<'properties'> }) {
  const sources = useQuery(api.bookings.calendar.ical.listSources, { propertyId });
  const token = useQuery(api.bookings.calendar.ical.getExportToken, { propertyId });
  const reads = useQuery(api.bookings.calendar.ical.linkReads, { propertyId });
  const rotateToken = useMutation(api.bookings.calendar.ical.rotateExportToken);
  const confirm = useConfirm();
  const { busy, error, run } = useWork('Could not change the links.');
  const [adding, setAdding] = useState<Site | null>(null);
  const [added, setAdded] = useState('');
  if (sources === undefined || token === undefined) {
    return <div role="status" aria-label="Loading calendars" className="grid gap-2">{[0, 1].map(i => <Skeleton key={i} className="h-24 w-full" />)}</div>;
  }
  const readAt = (key: string) => reads?.find(read => read.key === key)?.readAt;
  const firstRead = readAt('');
  const used = sources.flatMap(source => source.linkKey ?? []);
  const makeToken = async () => token ?? await rotateToken({ propertyId });

  return <div className="grid gap-4 text-sm">
    {sources.length ? <ul className="grid divide-y divide-border border-y border-border">
      {sources.map(source => <SourceRow key={source._id} source={source} readAt={source.linkKey ? readAt(source.linkKey) : undefined} makeLink={async () => linkFor(await makeToken(), source.linkKey!)}
        link={token && source.linkKey ? linkFor(token, source.linkKey) : ''} onConnectAgain={() => { setAdded(''); setAdding(source.platform as Site); }} />)}
    </ul> : null}
    {added ? <p role="status" className="font-medium">{added}</p> : null}
    {adding ? <AddSite key={adding} propertyId={propertyId} first={adding} sources={sources} used={used} token={token} makeToken={makeToken}
      onClose={text => { setAdding(null); setAdded(text); }} />
      : <Button type="button" variant={sources.length ? 'ghost' : 'default'} className="min-h-11 justify-self-start sm:min-h-9" onClick={() => { setAdded(''); setAdding(SITES.find(site => !sources.some(source => source.platform === site)) ?? SITES[0]); }}>Add a site</Button>}
    {token ? <div className="grid divide-y divide-border border-t border-border">
      {firstRead ? <Disclosure label="Old link, still in use" contentClassName="grid gap-2 pb-3">
        <p>Last read {staffDateTime(firstRead)}. It tells sites about our own stays only, not what other sites sold. Give each site its own link instead.</p>
        <CopyLink label="Copy old link" link={linkFor(token, '')} />
      </Disclosure> : null}
      <Disclosure label="Change all links" contentClassName="grid gap-2 pb-3">
        <p>Only if a link got into the wrong hands. Every site stops hearing from us until you paste its new link there.</p>
        <Button type="button" variant="ghost" size="sm" className="min-h-11 justify-self-start text-destructive hover:bg-destructive/10 hover:text-destructive sm:min-h-9" disabled={busy} onClick={async () => {
          if (await confirm({ title: 'Change all our links?', description: 'Until you paste the new ones, other sites can sell nights that are taken here.', confirmLabel: 'Change links', destructive: true })) await run(() => rotateToken({ propertyId }));
        }}>Change all links</Button>
        {error ? <p role="alert" className="text-destructive">{error}</p> : null}
      </Disclosure>
    </div> : null}
  </div>;
}

/** Copies one of our links; when the browser doesn't let us, the link is shown to copy by hand. */
function CopyLink({ label, link, makeLink }: { label: string; link: string; makeLink?: () => Promise<string> }) {
  const [state, setState] = useState<'' | 'copied' | 'failed'>('');
  const [error, setError] = useState('');
  return <div className="grid gap-2">
    <div className="flex flex-wrap items-center gap-x-3">
      <Button type="button" variant="ghost" size="sm" className="min-h-11 underline underline-offset-4 sm:min-h-9" onClick={async () => {
        setError('');
        let text = link;
        try { if (!text && makeLink) text = await makeLink(); } catch (err) { setError(errorText(err, 'Could not make the link.')); return; }
        try { await navigator.clipboard.writeText(text); setState('copied'); } catch { setState('failed'); }
      }}>{label}</Button>
      {state === 'copied' ? <span role="status" className="font-medium">Copied</span> : null}
    </div>
    {state === 'failed' && link ? <Input readOnly aria-label={label} value={link} autoFocus onFocus={event => event.currentTarget.select()} /> : null}
    {error ? <p role="alert" className="text-destructive">{error}</p> : null}
  </div>;
}

function SiteSelect({ value, onChange, id }: { value: Site; onChange: (value: Site) => void; id: string }) {
  return <Select value={value} onValueChange={next => onChange(next as Site)}>
    <SelectTrigger id={id} className="rounded-lg" aria-label="Site"><SelectValue /></SelectTrigger>
    <SelectContent>{SITES.map(key => <SelectItem key={key} value={key}>{sourceLabel(key)}</SelectItem>)}</SelectContent>
  </Select>;
}

/** Two steps, as the other site asks for them: our link goes there, its link comes here. Then it is read at once. */
function AddSite({ propertyId, first, sources, used, token, makeToken, onClose }: {
  propertyId: Id<'properties'>; first: Site; sources: Source[]; used: string[]; token: string | null; makeToken: () => Promise<string>; onClose: (text: string) => void;
}) {
  const id = useId();
  const addSource = useMutation(api.bookings.calendar.ical.addSource);
  const syncSource = useAction(api.bookings.calendar.ical.syncSource);
  const { busy, error, run } = useWork('Could not connect the calendar.');
  const [site, setSite] = useState<Site>(first);
  const [icalUrl, setIcalUrl] = useState('');
  const name = sourceLabel(site);
  // A removed calendar of this site comes back in its own place, with the link the site already has.
  const linkKey = sources.find(source => source.removedAt && source.platform === site)?.linkKey ?? nextLinkKey(site, used);

  function add(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const sourceId = await addSource({ propertyId, platform: site, icalUrl, linkKey });
      let text = `${name} is connected. We read it within 30 minutes.`;
      try {
        const result = await syncSource({ sourceId });
        text = result.ok ? `${name} is connected. ${readText(result)}` : `${name} is saved, but: ${result.error}`;
      } catch { /* It is connected; the half-hourly read comes next. */ }
      onClose(text);
    });
  }

  return <form className="grid gap-4 border-t border-border pt-4" onSubmit={add}>
    <div className="grid gap-2"><Label htmlFor={`${id}-site`}>Site</Label><SiteSelect id={`${id}-site`} value={site} onChange={setSite} /></div>
    <div className="grid gap-2">
      <p className="font-semibold">1. Paste our link on {name}</p>
      <CopyLink key={linkKey} label={`Copy our link for ${name}`} link={token ? linkFor(token, linkKey) : ''} makeLink={async () => linkFor(await makeToken(), linkKey)} />
      <p className="text-xs text-muted-foreground">If {name} is linked to another site directly, take that link out: we pass everything on.</p>
    </div>
    <div className="grid gap-2">
      <Label htmlFor={`${id}-url`} className="font-semibold">2. Paste {name}’s calendar link here</Label>
      <Input id={`${id}-url`} required inputMode="url" autoComplete="off" placeholder="https://" value={icalUrl} onChange={event => setIcalUrl(event.target.value)} />
    </div>
    {error ? <p role="alert" className="text-destructive">{error}</p> : null}
    <div className="flex gap-2">
      <Button type="submit" disabled={busy || !icalUrl.trim()}>{busy ? <Spinner className="text-current" /> : null}Connect</Button>
      <Button type="button" variant="ghost" className="min-h-11 sm:min-h-9" disabled={busy} onClick={() => onClose('')}>Cancel</Button>
    </div>
  </form>;
}

const WHY = { repeats: 'repeats, so only its first dates are closed', no_date: 'has no date we can read', bad_dates: 'ends before it starts' } as const;

function SourceRow({ source, readAt, link, makeLink, onConnectAgain }: { source: Source; readAt: number | undefined; link: string; makeLink: () => Promise<string>; onConnectAgain: () => void }) {
  const id = useId();
  const updateSource = useMutation(api.bookings.calendar.ical.updateSource);
  const removeSource = useMutation(api.bookings.calendar.ical.removeSource);
  const openRemoved = useMutation(api.bookings.calendar.siteStays.openRemoved);
  const syncSource = useAction(api.bookings.calendar.ical.syncSource);
  const confirm = useConfirm();
  const { busy, error, run } = useWork('Something went wrong.');
  const [editing, setEditing] = useState(false);
  const [site, setSite] = useState(source.platform as Site);
  const [icalUrl, setIcalUrl] = useState(source.icalUrl);
  const [message, setMessage] = useState('');
  const name = sourceLabel(source.platform);
  const mayBook = useMayBook();

  async function read() {
    const result = await syncSource({ sourceId: source._id });
    // A read that failed is already on the row.
    setMessage(result.ok ? `Read. ${readText(result)}` : '');
  }

  if (source.removedAt) {
    const nights = 'closedNights' in source ? source.closedNights : 0;
    return <li className="grid gap-2 rounded-lg border border-amber-500/40 bg-amber-50/70 p-3 dark:bg-amber-400/5">
      <p><strong>{name}</strong> is removed. {nightsText(nights)} {nights === 1 ? 'is' : 'are'} still closed, in case guests booked there.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9" disabled={busy} onClick={onConnectAgain}>Connect again</Button>
        {mayBook ? <Button size="sm" variant="ghost" className="min-h-11 text-destructive hover:bg-destructive/10 hover:text-destructive sm:min-h-9" disabled={busy} onClick={async () => {
          if (await confirm({ title: `Open ${nightsText(nights)}?`, description: `Check on ${name} first that nobody booked them.`, confirmLabel: 'Open the nights', destructive: true })) await run(() => openRemoved({ sourceId: source._id }));
        }}>Open the nights</Button> : null}
      </div>
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
    </li>;
  }

  if (editing) {
    return <li><form className="grid gap-2 py-3" onSubmit={event => {
      event.preventDefault();
      setMessage('');
      void run(async () => {
        await updateSource({ sourceId: source._id, platform: site, icalUrl });
        setEditing(false);
        if (icalUrl !== source.icalUrl) await read();
      });
    }}>
      <Label htmlFor={`${id}-site`}>Site</Label>
      <SiteSelect id={`${id}-site`} value={site} onChange={setSite} />
      <Label htmlFor={`${id}-url`}>Its calendar link</Label>
      <Input id={`${id}-url`} required inputMode="url" value={icalUrl} onChange={event => setIcalUrl(event.target.value)} />
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy}>{busy ? <Spinner className="text-current" /> : null}Save</Button>
        <Button type="button" size="sm" variant="ghost" className="min-h-11 sm:min-h-9" onClick={() => { setEditing(false); setSite(source.platform as Site); setIcalUrl(source.icalUrl); }}>Cancel</Button>
      </div>
    </form></li>;
  }

  return <li className="grid gap-3 py-3">
    <div className="grid gap-1">
      <span className="flex flex-wrap items-center gap-2">
        <strong className="text-base">{name}</strong>
        <StatusBadge tone={source.lastSyncError ? 'warning' : source.lastSyncedAt ? 'success' : 'muted'} label={source.lastSyncError ? 'Can’t be read' : source.lastSyncedAt ? 'Connected' : 'Not read yet'} />
      </span>
      <p className="text-muted-foreground">{source.lastSyncedAt ? `We read it ${staffDateTime(source.lastSyncedAt)}.` : 'We read it every 30 minutes.'}{link ? readAt ? ` ${name} read us ${staffDateTime(readAt)}.` : ` ${name} has not read our link yet.` : ''}</p>
      {source.lastSyncError ? <p className="text-destructive">{source.lastSyncError}</p> : null}
      {source.skipped?.map((event, index) => <p key={index} className="text-destructive [overflow-wrap:anywhere]">
        Look on {name}: {event.title ? `“${event.title}”` : 'an entry'}{event.date ? ` (${staffDate(resortMidnight(event.date))})` : ''} {WHY[event.why]}.
      </p>)}
      {message ? <p role="status" className="font-medium">{message}</p> : null}
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
    </div>
    {source.linkKey ? <CopyLink label={`Copy our link for ${name}`} link={link} makeLink={makeLink} /> : null}
    <div className="flex flex-wrap gap-1">
      <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9" disabled={busy} onClick={() => { setMessage(''); void run(read); }}>{busy ? <Spinner className="text-current" /> : null}Read now</Button>
      <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9" disabled={busy} onClick={() => { setMessage(''); setEditing(true); }}>Change</Button>
      <Button size="sm" variant="ghost" className="min-h-11 text-destructive hover:bg-destructive/10 hover:text-destructive sm:min-h-9" disabled={busy} onClick={async () => {
        if (await confirm({ title: `Remove ${name}?`, description: 'We stop reading its calendar. Nights already closed stay closed until you open them.', confirmLabel: 'Remove', destructive: true })) await run(() => removeSource({ sourceId: source._id }));
      }}>Remove</Button>
    </div>
  </li>;
}
