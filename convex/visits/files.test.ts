// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { CustomerPermission } from '../shared/customerPermissions';
import { addDays } from '../shared/dates';
import { inspectFile } from '../shared/pictureBytes';
import { FILE_USES, requireAttachedFile } from './private/fileRules';
import schema from '../schema';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';

const modules = import.meta.glob('../**/*.ts');
const visitModules = Object.fromEntries(Object.entries(modules).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));
type World = Awaited<ReturnType<typeof visitWorld>>;
type Client = World['owner'];
type Purpose = { kind: 'photo' | 'scan' | 'lab' | 'document' | 'signature'; area: string; sensitivity: 'plain' | 'care' | 'health'; angle?: 'back'; visit?: string; booking?: string; name?: string };

// Invented bytes: the smallest whole pictures the checker accepts, never a photo of anyone.
const segment = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
const text = (value: string) => [...value].map(char => char.charCodeAt(0));
const SOF = segment(0xc0, [8, 0, 16, 0, 16, 1, 1, 0x11, 0]);
const SCAN = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 1, 2, 0xff, 0, 3];
const jpegOf = (...extra: number[][]) => new Uint8Array([0xff, 0xd8, ...extra.flat(), ...SOF, ...SCAN, 0xff, 0xd9]);
const JPEG = jpegOf();
/** A TIFF block whose first directory holds one tag. */
const tiff = (tag: number) => [...text('II'), 42, 0, 8, 0, 0, 0, 1, 0, tag & 255, tag >> 8, 4, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const exif = (tag: number) => segment(0xe1, [...text('Exif\0\0'), ...tiff(tag)]);
const PDF = new Uint8Array(text('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n'));

const digest = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))), byte => byte.toString(16).padStart(2, '0')).join('');

describe('inspectFile', () => {
  it('knows a whole picture or PDF from its bytes', () => {
    expect(inspectFile(JPEG)).toEqual({ ok: true, type: 'image/jpeg' });
    expect(inspectFile(jpegOf(exif(0x0112)))).toEqual({ ok: true, type: 'image/jpeg' });
    expect(inspectFile(PDF)).toEqual({ ok: true, type: 'application/pdf' });
    expect(inspectFile(new Uint8Array(text('<html><script>x</script></html>')))).toEqual({ ok: false, problem: 'type' });
    expect(inspectFile(JPEG.subarray(0, JPEG.length - 2))).toEqual({ ok: false, problem: 'damaged' });
    expect(inspectFile(jpegOf(segment(0xc0, [8, 0x40, 0, 0x40, 0, 1, 1, 0x11, 0])))).toEqual({ ok: false, problem: 'size' });
  });

  it('refuses a picture that could still say where it was taken', () => {
    const location = { ok: false, problem: 'location' };
    expect(inspectFile(jpegOf(exif(0x8825)))).toEqual(location);
    expect(inspectFile(jpegOf(segment(0xe1, text('http://ns.adobe.com/xap/1.0/\0<x/>'))))).toEqual(location);
    expect(inspectFile(jpegOf(segment(0xed, text('Photoshop 3.0'))))).toEqual(location);
    expect(inspectFile(jpegOf(segment(0xe2, text('MPF\0'))))).toEqual(location);
    // A second picture glued on after the end, as some phones do.
    expect(inspectFile(new Uint8Array([...JPEG, ...jpegOf(exif(0x8825))]))).toEqual(location);
  });
});

async function setup() {
  const world = await visitWorld(visitModules);
  const appointment = await world.appointment({ customerId: world.customerId });
  return { ...world, visit: `a_${appointment}` };
}

const ticketFor = (client: Client, customerId: Id<'customers'>, purpose: Partial<Purpose> = {}) =>
  client.mutation(api.visits.files.beginUpload, { customerId, takenAt: NOON, purpose: { kind: 'photo', area: 'massage', sensitivity: 'plain', ...purpose } });

const send = (client: Pick<Client, 'fetch'>, ticket: string, file: Uint8Array = JPEG, thumb: Uint8Array = new Uint8Array()) =>
  client.fetch('/customer-file', { method: 'POST', headers: { 'x-upload-ticket': ticket, 'x-file-size': String(file.length) }, body: new Uint8Array([...file, ...thumb]) });

async function add(client: Client, customerId: Id<'customers'>, purpose: Partial<Purpose> = {}, file = JPEG) {
  const { ticket } = await ticketFor(client, customerId, purpose);
  const response = await send(client, ticket, file, file === PDF ? new Uint8Array() : JPEG);
  expect(response.status).toBe(200);
  return (await response.json() as { fileId: Id<'customerFiles'> }).fileId;
}

const view = (client: Pick<Client, 'fetch'>, id: string, size = 'full') => client.fetch(`/customer-file?id=${id}&size=${size}`, { method: 'GET' });
const stored = (world: World) => world.t.run(ctx => ctx.db.system.query('_storage').collect());
const PAGE = { numItems: 50, cursor: null };
const list = (client: Client, customerId: Id<'customers'>, more: { bin?: boolean; search?: string; area?: string; kind?: Purpose['kind'] } = {}) =>
  client.query(api.visits.files.list, { customerId, bin: false, order: 'newest' as const, paginationOpts: PAGE, ...more });
const openPhotos = (client: Client, customerId: Id<'customers'>) => client.mutation(api.visits.files.open, { customerId });

/** The one answer every refused view gets. */
async function expectNothing(response: Response) {
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'unavailable' });
  expect(response.headers.get('cache-control')).toBe('private, no-store');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  for (const name of ['CUSTOMER_VISIT_ENABLED', 'HEALTH_RECORDS_ENABLED']) vi.stubEnv(name, 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe('viewing a file', () => {
  it('sends the bytes, privately, to someone who may see it, and records that they opened it', async () => {
    const world = await setup();
    const id = await add(world.owner, world.customerId);
    const response = await view(world.owner, id);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(JPEG);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-type': 'image/jpeg', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin',
    });
    await view(world.owner, id, 'thumb');
    await view(world.owner, id);
    const reads = await world.t.run(ctx => ctx.db.query('careReads').collect());
    expect(reads).toMatchObject([{ viewer: 'owner@example.com', what: 'photos', times: 2 }]);
  });

  it('answers nothing to a copied address without a sign-in', async () => {
    const world = await setup();
    const id = await add(world.owner, world.customerId);
    await expectNothing(await view(world.t, id));
    await expectNothing(await view(world.t, id, 'thumb'));
  });

  it('answers nothing to another person', async () => {
    const world = await setup();
    const id = await add(world.owner, world.customerId);
    for (const [name, access] of [['plain', undefined], ['none', []], ['adds', ['photoAdd', 'forms', 'openAll']], ['cares', ['care', 'openAll']]] as [string, CustomerPermission[] | undefined][]) {
      await expectNothing(await view(await world.person(name, access), id));
    }
    // Sees photos, but this customer has no visit for them today.
    const away = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Away Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    await world.appointment({ customerId: away, date: addDays(TODAY, 1) });
    const other = await add(world.owner, away);
    await expectNothing(await view(await world.person('sees', ['photoSee']), other));
  });

  it('answers the same for a file that does not exist', async () => {
    const world = await setup();
    const id = await add(world.owner, world.customerId);
    await world.t.run(ctx => ctx.db.delete(id));
    await expectNothing(await view(world.owner, id));
    await expectNothing(await view(world.owner, 'not-an-id'));
  });

  it('stops at once when the switch is removed from the person', async () => {
    const world = await setup();
    const id = await add(world.owner, world.customerId);
    const nurse = await world.person('nurse', ['photoSee']);
    expect((await view(nurse, id)).status).toBe(200);
    await world.t.run(async ctx => {
      const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'nurse@example.com')).unique())!;
      await ctx.db.patch(grant._id, { customerAccess: ['care'] });
    });
    await expectNothing(await view(nurse, id));
  });

  it('answers nothing while the page is switched off', async () => {
    const world = await setup();
    const id = await add(world.owner, world.customerId);
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    await expectNothing(await view(world.owner, id));
  });

  it('answers nothing for a file in the bin, to anyone', async () => {
    const world = await setup();
    const id = await add(world.owner, world.customerId);
    await world.owner.mutation(api.visits.files.remove, { fileId: id, expectedRevision: 1 });
    await expectNothing(await view(world.owner, id));
    await expectNothing(await view(world.owner, id, 'thumb'));
  });

  it('closes health papers when consent is withdrawn, or health records are off', async () => {
    const world = await setup();
    const consent = (state: 'agreed' | 'withdrawn', at: number) => world.t.run(ctx => ctx.db.insert('healthConsents', {
      customerId: world.customerId, state, wordingVersion: '1', language: 'en', how: 'signed', by: 'x', at, operationKey: `${state}-${at}`,
    }));
    await expect(ticketFor(world.owner, world.customerId, { kind: 'lab' })).rejects.toThrow('not agreed');
    await consent('agreed', 1);
    const id = await add(world.owner, world.customerId, { kind: 'lab', name: 'Lab paper' }, PDF);
    expect((await view(world.owner, id)).status).toBe(200);
    await openPhotos(world.owner, world.customerId);
    // Left out until health files were opened today.
    expect((await list(world.owner, world.customerId)).page).toMatchObject([{ id }]);
    await world.t.run(async ctx => { for (const row of await ctx.db.query('careReads').collect()) await ctx.db.delete(row._id); });
    await openPhotos(world.owner, world.customerId);
    expect((await list(world.owner, world.customerId)).page).toEqual([]);
    await world.owner.mutation(api.visits.health.open, { customerId: world.customerId });
    expect((await list(world.owner, world.customerId)).page).toHaveLength(1);

    vi.stubEnv('HEALTH_RECORDS_ENABLED', '');
    await expectNothing(await view(world.owner, id));
    expect((await list(world.owner, world.customerId)).page).toEqual([]);
    vi.stubEnv('HEALTH_RECORDS_ENABLED', 'true');

    await consent('withdrawn', 2);
    await expectNothing(await view(world.owner, id));
    expect((await list(world.owner, world.customerId)).page).toEqual([]);
  });

  it('keeps a PDF without a thumbnail from being asked for as a picture', async () => {
    const world = await setup();
    const id = await add(world.owner, world.customerId, { kind: 'document' }, PDF);
    await expectNothing(await view(world.owner, id, 'thumb'));
    expect((await view(world.owner, id)).headers.get('content-type')).toBe('application/pdf');
  });
});

describe('uploading', () => {
  it('needs the switch of the kind: taking photos does not open them, seeing does not add them', async () => {
    const world = await setup();
    const taker = await world.person('taker', ['photoAdd']);
    const viewer = await world.person('viewer', ['photoSee']);
    const id = await add(taker, world.customerId);
    await expectNothing(await view(taker, id));
    await expect(ticketFor(viewer, world.customerId)).rejects.toThrow('Not authorized');
    for (const kind of ['signature', 'document', 'scan', 'lab'] as const) await expect(ticketFor(taker, world.customerId, { kind })).rejects.toThrow('Not authorized');
    await expect(ticketFor(world.t as unknown as Client, world.customerId)).rejects.toThrow();
  });

  it('takes a ticket only from the person it was made for, once', async () => {
    const world = await setup();
    const nurse = await world.person('nurse', ['photoAdd']);
    const second = await world.person('second', ['photoAdd']);
    const { ticket } = await ticketFor(nurse, world.customerId);
    await expectNothing(await send(second, ticket));
    await expectNothing(await send(world.t, ticket));
    await expectNothing(await send(nurse, 'made-up'));
    const first = await (await send(nurse, ticket)).json();
    // Sent again after a lost answer: the same file, nothing new kept.
    expect(await (await send(nurse, ticket)).json()).toEqual(first);
    expect(await stored(world)).toHaveLength(1);
    expect(await world.t.run(ctx => ctx.db.query('customerFiles').collect())).toHaveLength(1);
  });

  it('refuses an old ticket, and one whose person lost the switch', async () => {
    const world = await setup();
    const nurse = await world.person('nurse', ['photoAdd']);
    const old = await ticketFor(nurse, world.customerId);
    vi.setSystemTime(NOON + 11 * 60_000);
    await expectNothing(await send(nurse, old.ticket));
    const fresh = await ticketFor(nurse, world.customerId);
    await world.t.run(async ctx => {
      const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'nurse@example.com')).unique())!;
      await ctx.db.patch(grant._id, { customerAccess: [] });
    });
    await expectNothing(await send(nurse, fresh.ticket));
    expect(await stored(world)).toEqual([]);
  });

  it.each([
    ['a picture with location data', jpegOf(exif(0x8825)), 'photo', 'location'],
    ['a PDF as a photo', PDF, 'photo', 'type'],
    ['a web page', new Uint8Array(text('<html></html>')), 'document', 'type'],
    ['half a picture', JPEG.subarray(0, 20), 'photo', 'damaged'],
  ] as const)('refuses %s and keeps nothing', async (_name, bytes, kind, problem) => {
    const world = await setup();
    const { ticket } = await ticketFor(world.owner, world.customerId, { kind });
    const response = await send(world.owner, ticket, bytes);
    expect([response.status, await response.json()]).toEqual([422, { error: problem }]);
    expect(await stored(world)).toEqual([]);
    // The ticket is spent.
    await expectNothing(await send(world.owner, ticket));
  });

  it('refuses a thumbnail with location data and a file over the limit', async () => {
    const world = await setup();
    const one = await ticketFor(world.owner, world.customerId);
    expect((await send(world.owner, one.ticket, JPEG, jpegOf(exif(0x8825)))).status).toBe(422);
    const two = await ticketFor(world.owner, world.customerId);
    expect(two.maxBytes).toBe(4_000_000);
    expect((await send(world.owner, two.ticket, new Uint8Array(4_000_001))).status).toBe(413);
    expect(await stored(world)).toEqual([]);
  });

  it('takes a visit only of the same customer', async () => {
    const world = await setup();
    const other = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Another Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    const theirs = `a_${await world.appointment({ customerId: other })}`;
    const nobody = `a_${await world.appointment()}`;
    for (const visit of [theirs, nobody, 'a_nothing']) await expect(ticketFor(world.owner, world.customerId, { visit })).rejects.toThrow('not this customer');
    await add(world.owner, world.customerId, { visit: world.visit, booking: await world.shown(world.visit) });
  });
});

describe('the list', () => {
  it('holds no storage id or address, and only what the person may see', async () => {
    const world = await setup();
    await add(world.owner, world.customerId, { angle: 'back' });
    await add(world.owner, world.customerId, { kind: 'document', name: 'Waiver', area: 'spa' }, PDF);
    await expect(list(world.owner, world.customerId)).rejects.toThrow('photos first');
    await openPhotos(world.owner, world.customerId);
    const all = await list(world.owner, world.customerId);
    expect(all.page.map(file => file.kind).sort()).toEqual(['document', 'photo']);
    const sent = JSON.stringify(all);
    for (const row of await stored(world)) expect(sent).not.toContain(row._id);
    expect(sent).not.toMatch(/storage|https?:|owner@/i);
    expect((await list(world.owner, world.customerId, { area: 'spa' })).page).toMatchObject([{ name: 'Waiver', canShare: true }]);
    expect((await list(world.owner, world.customerId, { kind: 'photo' })).page).toMatchObject([{ angle: 'back', canShare: false, hasThumb: true }]);
    expect((await list(world.owner, world.customerId, { search: 'waiv' })).page).toMatchObject([{ name: 'Waiver' }]);

    const forms = await world.person('forms', ['forms']);
    expect((await list(forms, world.customerId)).page.map(file => file.kind)).toEqual(['document']);
    const care = await world.person('care', ['care']);
    expect((await list(care, world.customerId)).page).toEqual([]);
    await expect(list(care, world.customerId, { bin: true })).rejects.toThrow('Not authorized');
  });

  it('is what opening answers with, when asked for the newest files at once', async () => {
    const world = await setup();
    await world.t.run(ctx => ctx.db.insert('healthConsents', { customerId: world.customerId, state: 'agreed', wordingVersion: '1', language: 'en', how: 'signed', by: 'x', at: 1, operationKey: 'agreed' }));
    await add(world.owner, world.customerId, { angle: 'back' });
    await add(world.owner, world.customerId, { kind: 'document', name: 'Waiver', area: 'spa' }, PDF);
    await add(world.owner, world.customerId, { kind: 'lab', name: 'Lab paper' }, PDF);
    const read = async () => (await world.t.run(ctx => ctx.db.query('careReads').collect())).map(row => `${row.viewer} ${row.what}`).sort();
    const first = (client: Client, more: { kind?: 'photo'; area?: string; limit?: number; health?: boolean } = {}) => {
      const { health, ...look } = more;
      return client.mutation(api.visits.files.open, { customerId: world.customerId, first: { limit: 50, ...look }, ...(health ? { health } : {}) });
    };
    // Health papers only once they are opened too, by someone who may.
    expect((await first(world.owner)).map(file => file.kind).sort()).toEqual(['document', 'photo']);
    expect(await read()).toEqual(['owner@example.com photos']);
    expect((await first(world.owner, { health: true })).map(file => file.kind).sort()).toEqual(['document', 'lab', 'photo']);
    expect(await read()).toEqual(['owner@example.com health', 'owner@example.com photos']);
    for (const look of [{}, { area: 'spa' }, { kind: 'photo' as const }]) {
      expect(await first(world.owner, { ...look, health: true })).toEqual((await list(world.owner, world.customerId, look)).page);
    }
    expect(await first(world.owner, { limit: 1 })).toHaveLength(1);
    await expect(first(world.owner, { limit: 101 })).rejects.toThrow('Page size');
    expect(await openPhotos(world.owner, world.customerId)).toEqual([]);

    // Asking for health without the right to it, or while it is off, opens the photos alone and records nothing more.
    const photos = await world.person('photos', ['photoSee']);
    expect((await first(photos, { health: true })).map(file => file.kind)).toEqual(['photo']);
    vi.stubEnv('HEALTH_RECORDS_ENABLED', '');
    const both = await world.person('both', ['photoSee', 'healthSee']);
    expect((await first(both, { health: true })).map(file => file.kind)).toEqual(['photo']);
    expect((await read()).filter(row => !row.startsWith('owner'))).toEqual(['both@example.com photos', 'photos@example.com photos']);
    // Without the right to photos nothing opens at all.
    await expect(first(await world.person('forms', ['forms']))).rejects.toThrow('Not authorized');
  });

  it('counts merged profiles as one person', async () => {
    const world = await setup();
    const alias = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Alias', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    await world.appointment({ customerId: alias });
    const id = await add(world.owner, alias);
    await world.t.run(ctx => ctx.db.patch(alias, { mergedInto: world.customerId }));
    await openPhotos(world.owner, world.customerId);
    expect((await list(world.owner, world.customerId)).page).toMatchObject([{ id }]);
    expect((await view(world.owner, id)).status).toBe(200);
  });
});

describe('the bin, drawings and corrections', () => {
  it('removes with Undo, never a signature, and purges after 30 days with the stored files', async () => {
    const world = await setup();
    const id = await add(world.owner, world.customerId);
    const signature = await add(world.owner, world.customerId, { kind: 'signature' });
    await openPhotos(world.owner, world.customerId);
    await expect(world.owner.mutation(api.visits.files.remove, { fileId: signature, expectedRevision: 1 })).rejects.toThrow('isn\'t open');
    expect(await world.owner.mutation(api.visits.files.remove, { fileId: id, expectedRevision: 1 })).toEqual({ revision: 2 });
    expect((await list(world.owner, world.customerId)).page.map(file => file.id)).toEqual([signature]);
    expect((await list(world.owner, world.customerId, { bin: true })).page.map(file => file.id)).toEqual([id]);
    await world.owner.mutation(api.visits.files.restore, { fileId: id, expectedRevision: 2 });
    expect((await view(world.owner, id)).status).toBe(200);
    await world.owner.mutation(api.visits.files.remove, { fileId: id, expectedRevision: 3 });

    vi.setSystemTime(NOON + 29 * 86_400_000);
    expect(await world.t.mutation(internal.visits.fileCleanup.purgeBin, {})).toBe(0);
    vi.setSystemTime(NOON + 31 * 86_400_000);
    expect(await world.t.mutation(internal.visits.fileCleanup.purgeBin, {})).toBe(1);
    expect(await world.t.run(ctx => ctx.db.get(id))).toBeNull();
    // The signature's two files stay.
    expect(await stored(world)).toHaveLength(2);
  });

  it('cleans up old tickets and any bytes left on them', async () => {
    const world = await setup();
    await add(world.owner, world.customerId);
    const { ticket } = await ticketFor(world.owner, world.customerId);
    const orphan = await world.t.run(ctx => ctx.storage.store(new Blob(['x'])));
    await world.owner.mutation(internal.visits.fileTransfer.holdUpload, { ticket, storageIds: [orphan] });
    expect(await world.t.mutation(internal.visits.fileCleanup.purgeUploads, {})).toBe(0);
    vi.setSystemTime(NOON + 2 * 3_600_000);
    expect(await world.t.mutation(internal.visits.fileCleanup.purgeUploads, {})).toBe(2);
    // The attached photo and its thumbnail stay.
    expect(await stored(world)).toHaveLength(2);
  });

  it('draws on a copy: the photo as taken stays, and the lines can be removed', async () => {
    const world = await setup();
    const id = await add(world.owner, world.customerId);
    const marks = [{ tool: 'pen' as const, color: '#e5372b', points: [{ x: 0.1, y: 0.1 }, { x: 0.5, y: 0.5 }] }];
    const { fileId: copy } = await world.owner.mutation(api.visits.files.mark, { fileId: id, expectedRevision: 1, marks });
    expect(copy).not.toBe(id);
    await expect(world.owner.mutation(api.visits.files.mark, { fileId: copy, expectedRevision: 2, marks: [] })).rejects.toThrow('Someone else');
    await expect(world.owner.mutation(api.visits.files.mark, { fileId: copy, expectedRevision: 1, marks: [{ ...marks[0], color: 'url(x)' }] })).rejects.toThrow();
    expect(new Uint8Array(await (await view(world.owner, copy)).arrayBuffer())).toEqual(JPEG);
    await openPhotos(world.owner, world.customerId);
    const drawn = async () => Object.fromEntries((await list(world.owner, world.customerId)).page.map(file => [file.id, file.marks]));
    expect(await drawn()).toEqual({ [id]: [], [copy]: marks });
    expect(await world.owner.mutation(api.visits.files.mark, { fileId: copy, expectedRevision: 1, marks: [] })).toEqual({ fileId: copy, revision: 2 });
    expect(await drawn()).toEqual({ [id]: [], [copy]: [] });
    // Purging the original keeps the bytes the copy shows.
    await world.owner.mutation(api.visits.files.remove, { fileId: id, expectedRevision: 1 });
    vi.setSystemTime(NOON + 31 * 86_400_000);
    await world.t.mutation(internal.visits.fileCleanup.purgeBin, {});
    expect(await stored(world)).toHaveLength(2);
    const blind = await world.person('blind', ['photoAdd']);
    await expect(blind.mutation(api.visits.files.mark, { fileId: copy, expectedRevision: 2, marks: [] })).rejects.toThrow('isn\'t open');
  });

  it('moves a file to the right customer only when both are open, and keeps no content in history', async () => {
    const world = await setup();
    const id = await add(world.owner, world.customerId, { visit: world.visit, booking: await world.shown(world.visit), name: 'Private name' });
    const away = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Away Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    const nurse = await world.person('nurse', ['photoSee', 'photoAdd']);
    await expect(nurse.mutation(api.visits.files.correct, { fileId: id, expectedRevision: 1, customerId: away, reason: 'Wrong person' })).rejects.toThrow('isn\'t open');
    await world.appointment({ customerId: away });
    await nurse.mutation(api.visits.files.correct, { fileId: id, expectedRevision: 1, customerId: away, angle: 'back', takenAt: NOON - 86_400_000, reason: 'secret words' });
    const row = await world.t.run(ctx => ctx.db.get(id));
    expect(row).toMatchObject({ customerId: away, angle: 'back', takenAt: NOON - 86_400_000, revision: 2 });
    expect(row).not.toHaveProperty('visitId');
    const history = await world.t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'customerFile').eq('entityId', id)).collect());
    expect(history).toMatchObject([{ kind: 'corrected', reason: 'date, angle, customer', actor: 'nurse@example.com' }]);
    expect(JSON.stringify(history)).not.toMatch(/secret|Private name/);
  });
});

// What the first audit found.
const consentFor = (world: World, state: 'agreed' | 'withdrawn' = 'agreed', customerId = world.customerId) => world.t.run(ctx => ctx.db.insert('healthConsents', {
  customerId, state, wordingVersion: '1', language: 'en', how: 'signed', by: 'x', at: 1, operationKey: `${state}-${customerId}`,
}));
const rowOf = (world: World, id: Id<'customerFiles'>) => world.t.run(ctx => ctx.db.get(id));
const otherCustomer = async (world: World) => {
  const id = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Away Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
  await world.appointment({ customerId: id });
  return id;
};
const result = (world: World, fileId: Id<'customerFiles'>, consentId: Id<'healthConsents'>, more: { replaces?: Id<'healthResults'> } = {}) => world.t.run(ctx => ctx.db.insert('healthResults', {
  customerId: world.customerId, kind: 'lab', date: TODAY, values: [], source: 'typed', ...(more.replaces ? {} : { fileId }), consentId, operationKey: `r-${fileId}-${more.replaces ?? ''}`, by: 'x', at: 1, ...more,
}));

const USES = {
  'healthResults.fileId': ['lab', 'a health result', (world: World, id: Id<'customerFiles'>, consentId: Id<'healthConsents'>) => result(world, id, consentId)],
  'visitFormAnswers.signatureFileId': ['signature', 'a signed form', (world: World, id: Id<'customerFiles'>) => world.t.run(ctx => ctx.db.insert('visitFormAnswers', {
    customerId: world.customerId, formKey: 'x', version: 1, date: TODAY, complete: true, language: 'en', signatureFileId: id, operationKey: 'a', by: 'x', at: 1,
  }))],
  'healthConsents.signatureFileId': ['signature', 'a consent', (world: World, id: Id<'customerFiles'>) => world.t.run(ctx => ctx.db.insert('healthConsents', {
    customerId: world.customerId, state: 'agreed', wordingVersion: '1', language: 'en', how: 'signed', signatureFileId: id, by: 'x', at: 2, operationKey: 'signed',
  }))],
} as const;

describe('a file a record uses (audit 1)', () => {
  it('has every table that holds a file id on the list', () => {
    const found: string[] = [];
    type Node = { type: string; tableName?: string; value?: unknown; values?: { fieldType: Node } };
    const walk = (node: Node | undefined, path: string, table: string) => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'id' && node.tableName === 'customerFiles') found.push(`${table}.${path}`);
      else if (node.type === 'object') for (const [key, field] of Object.entries(node.value as Record<string, { fieldType: Node }>)) walk(field.fieldType, path ? `${path}.${key}` : key, table);
      else if (node.type === 'array') walk(node.value as Node, path, table);
      else if (node.type === 'union') for (const part of node.value as Node[]) walk(part, path, table);
      else if (node.type === 'record') walk(node.values!.fieldType, path, table);
    };
    for (const [table, definition] of Object.entries(schema.tables)) walk((definition as unknown as { validator: { json: Node } }).validator.json, '', table);
    // A ticket only remembers which file it made.
    expect([...new Set(found)].sort()).toEqual([...Object.keys(FILE_USES), 'customerFileTickets.fileId'].sort());
    expect(Object.keys(USES).sort()).toEqual(Object.keys(FILE_USES).sort());
  });

  it.each(Object.entries(USES))('%s: can\'t be deleted, purged, retyped or moved', async (_name, [kind, where, use]) => {
    const world = await setup();
    const consent = await consentFor(world);
    const id = await add(world.owner, world.customerId, { kind });
    await use(world, id, consent);
    const away = await otherCustomer(world);
    await consentFor(world, 'agreed', away);
    const fileId = id, expectedRevision = 1;
    if (kind !== 'signature') {
      await expect(world.owner.mutation(api.visits.files.remove, { fileId, expectedRevision })).rejects.toThrow(`used by ${where}`);
      await expect(world.owner.mutation(api.visits.files.correct, { fileId, expectedRevision, customerId: away, reason: 'x' })).rejects.toThrow(`used by ${where}`);
      await expect(world.owner.mutation(api.visits.files.correct, { fileId, expectedRevision, kind: 'document', reason: 'x' })).rejects.toThrow(`used by ${where}`);
      await world.owner.mutation(api.visits.files.correct, { fileId, expectedRevision, takenAt: NOON - 1, reason: 'x' });
    }
    // Even one that reached the bin some other way is kept, and put back.
    await world.t.run(ctx => ctx.db.patch(id, { deletedAt: NOON - 31 * 86_400_000 }));
    await world.t.mutation(internal.visits.fileCleanup.purgeBin, {});
    expect(await rowOf(world, id)).toMatchObject({ customerId: world.customerId });
    expect((await rowOf(world, id))!.deletedAt).toBeUndefined();
    expect(await stored(world)).toHaveLength(2);
  });

  it('is free again once the result that used it was corrected', async () => {
    const world = await setup();
    const consent = await consentFor(world);
    const id = await add(world.owner, world.customerId, { kind: 'lab' });
    const first = await result(world, id, consent);
    await result(world, id, consent, { replaces: first });
    expect(await world.owner.mutation(api.visits.files.remove, { fileId: id, expectedRevision: 1 })).toEqual({ revision: 2 });
  });
});

describe('changing a file needs the right to add it (audit 2)', () => {
  it('is refused without the add switch of that kind, and allowed with it', async () => {
    const world = await setup();
    await consentFor(world);
    const lab = await add(world.owner, world.customerId, { kind: 'lab' });
    const paper = await add(world.owner, world.customerId, { kind: 'document' });
    const marks = [{ tool: 'pen' as const, color: '#e5372b', points: [{ x: 0.1, y: 0.1 }] }];
    const looks = await world.person('looks', ['photoAdd', 'healthSee', 'photoSee']);
    for (const fileId of [lab, paper]) {
      await expect(looks.mutation(api.visits.files.mark, { fileId, expectedRevision: 1, marks })).rejects.toThrow('isn\'t open');
      await expect(looks.mutation(api.visits.files.correct, { fileId, expectedRevision: 1, takenAt: NOON - 1, reason: 'x' })).rejects.toThrow('isn\'t open');
    }
    const nurse = await world.person('nurse', ['healthAdd', 'healthSee']);
    await nurse.mutation(api.visits.files.correct, { fileId: lab, expectedRevision: 1, takenAt: NOON - 1, reason: 'x' });
    // The new type needs its own switch too.
    await expect(nurse.mutation(api.visits.files.correct, { fileId: lab, expectedRevision: 2, kind: 'document', reason: 'x' })).rejects.toThrow('isn\'t open');
  });
});

describe('the type of a file (audit 5)', () => {
  it('can be put right, with the checks and the consent of both types', async () => {
    const world = await setup();
    const id = await add(world.owner, world.customerId, { angle: 'back' });
    const fix = (revision: number, kind: 'photo' | 'lab' | 'document') => world.owner.mutation(api.visits.files.correct, { fileId: id, expectedRevision: revision, kind, reason: 'x' });
    await expect(fix(1, 'lab')).rejects.toThrow('not agreed');
    const consent = await consentFor(world);
    await fix(1, 'lab');
    expect(await rowOf(world, id)).toMatchObject({ kind: 'lab', sensitivity: 'health', consentId: consent });
    expect(await rowOf(world, id)).not.toHaveProperty('angle');
    await fix(2, 'photo');
    expect(await rowOf(world, id)).toMatchObject({ kind: 'photo', sensitivity: 'plain' });
    const pdf = await add(world.owner, world.customerId, { kind: 'document' }, PDF);
    await expect(world.owner.mutation(api.visits.files.correct, { fileId: pdf, expectedRevision: 1, kind: 'photo', reason: 'x' })).rejects.toThrow();
  });
});

describe('sending under the right name (audit 3)', () => {
  it('makes no ticket for a photo someone else took', async () => {
    const world = await setup();
    const purpose = { kind: 'photo' as const, area: 'massage', sensitivity: 'plain' as const };
    await expect(world.owner.mutation(api.visits.files.beginUpload, { customerId: world.customerId, takenAt: NOON, takenBy: 'nurse@example.com', purpose })).rejects.toThrow('Someone else is signed in');
    await world.owner.mutation(api.visits.files.beginUpload, { customerId: world.customerId, takenAt: NOON, takenBy: 'Owner@example.com', purpose });
  });
});

describe('bytes left behind (audit 9)', () => {
  it('finds what an upload stored and never noted, and nothing else', async () => {
    const world = await setup();
    await add(world.owner, world.customerId);
    const { ticket } = await ticketFor(world.owner, world.customerId);
    const other = jpegOf(segment(0xe0, text('JFIF\0')));
    // As the action leaves it when it dies right after storing.
    await world.owner.mutation(internal.visits.fileTransfer.startUpload, { ticket, sha256: await digest(other), hashes: [await digest(other)] });
    await world.t.run(async ctx => { await ctx.storage.store(new Blob([other])); await ctx.storage.store(new Blob(['not ours'])); });
    vi.setSystemTime(NOON + 2 * 3_600_000);
    await world.t.mutation(internal.visits.fileCleanup.purgeUploads, {});
    expect((await stored(world)).map(row => row.size).sort()).toEqual([8, JPEG.length, JPEG.length].sort());
  });
});

describe('what an upload keeps (audit nits)', () => {
  it('leaves out JPEG comments and unknown PNG chunks, and refuses a PDF with scripts or attachments', () => {
    expect(inspectFile(jpegOf(segment(0xfe, text('a place name'))))).toEqual({ ok: true, type: 'image/jpeg', clean: JPEG });
    const chunk = (type: string, body: number[]) => [0, 0, 0, body.length, ...text(type), ...body, 0, 0, 0, 0];
    const png = (...extra: number[][]) => new Uint8Array([0x89, ...text('PNG\r\n\x1a\n'), ...chunk('IHDR', [0, 0, 0, 8, 0, 0, 0, 8, 8, 2, 0, 0, 0]), ...extra.flat(), ...chunk('IDAT', [1]), ...chunk('IEND', [])]);
    expect(inspectFile(png(chunk('prVt', text('a place'))))).toEqual({ ok: true, type: 'image/png', clean: png() });
    for (const name of ['/JavaScript', '/J#53', '/EmbeddedFile', '/Launch']) {
      expect(inspectFile(new Uint8Array(text(`%PDF-1.4\n1 0 obj<<${name} 2 0 R>>endobj\n%%EOF`)))).toEqual({ ok: false, problem: 'active' });
    }
    expect(inspectFile(new Uint8Array(text('%PDF-1.4\n1 0 obj<<>>stream\n/JS \nendstream\nendobj\n%%EOF')))).toEqual({ ok: true, type: 'application/pdf' });
  });

  it('answers nothing when a used ticket comes with other bytes, and takes only a JPEG thumbnail', async () => {
    const world = await setup();
    const { ticket } = await ticketFor(world.owner, world.customerId);
    expect((await send(world.owner, ticket)).status).toBe(200);
    await expectNothing(await send(world.owner, ticket, jpegOf(segment(0xe0, text('JFIF\0')))));
    const png = new Uint8Array([0x89, ...text('PNG\r\n\x1a\n'), 0, 0, 0, 13, ...text('IHDR'), 0, 0, 0, 8, 0, 0, 0, 8, 8, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...text('IEND'), 0, 0, 0, 0]);
    const second = await ticketFor(world.owner, world.customerId);
    const refused = await send(world.owner, second.ticket, JPEG, png);
    expect([refused.status, await refused.json()]).toEqual([422, { error: 'type' }]);
  });

  it('gives a new form only a fresh, unused signature', async () => {
    const world = await setup();
    const id = await add(world.owner, world.customerId, { kind: 'signature' });
    const attach = () => world.t.run(ctx => requireAttachedFile(ctx, [world.customerId], id, ['signature'], { purpose: 'new-signature' }));
    await attach();
    vi.setSystemTime(NOON + 2 * 3_600_000);
    await expect(attach()).rejects.toThrow('isn\'t open');
    vi.setSystemTime(NOON);
    await USES['healthConsents.signatureFileId'][2](world, id);
    await expect(attach()).rejects.toThrow('isn\'t open');
  });
});

describe('who and whom (audit 8 and missing from the preview)', () => {
  it('finds other customers only for someone who may open any, and says who opened photos', async () => {
    const world = await setup();
    const id = await add(world.owner, world.customerId);
    const away = await otherCustomer(world);
    const found = await world.owner.query(api.visits.files.moveTargets, { customerId: world.customerId, query: 'Away' });
    expect(found).toEqual([{ id: away, name: 'Away Example', hint: expect.any(String) }]);
    const nurse = await world.person('nurse', ['photoSee', 'photoAdd']);
    await expect(nurse.query(api.visits.files.moveTargets, { customerId: world.customerId, query: 'Away' })).rejects.toThrow('Not authorized');
    await expect(nurse.query(api.visits.files.openedBy, { fileId: id })).rejects.toThrow('Not authorized');
    await view(nurse, id);
    expect(await world.owner.query(api.visits.files.openedBy, { fileId: id })).toEqual([{ name: expect.any(String), at: NOON }]);
  });
});
