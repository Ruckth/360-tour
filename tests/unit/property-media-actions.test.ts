// @vitest-environment node
/// <reference types="vite/client" />

import { createHash, createHmac } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { convexTest } from 'convex-test';
import { makeFunctionReference } from 'convex/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Id } from '../../convex/_generated/dataModel';
import { MAX_UPLOAD_BYTES } from '../../convex/shared/imageUploads';
import { PRODUCTION_MEDIA_HOST, STAGING_MEDIA_HOST } from '../../convex/shared/imageUrls';
import { asTestOwner } from '../../convex/testing/staff.test-support';
import { createHarness } from '../../convex/testing/harness';
import {
  assertSignedPutUrl,
  deriveMediaKeys,
} from '../../convex/catalog/propertyMediaActions';

const createTest = () => createHarness(convexTest);

const TEST_ACCESS_KEY = 'local-r2-key';
const TEST_SECRET_KEY = 'local-r2-secret';
const STAGING_BUCKET = 'staging-media';
const PUBLIC_BUCKET = 'public-media';
const STAGING_BASE_URL = `https://${STAGING_MEDIA_HOST}`;
const PROD_BASE_URL = `https://${PRODUCTION_MEDIA_HOST}`;

const startAction = makeFunctionReference<
  'action',
  {
    propertyId: Id<'properties'>;
    kind: 'photo' | 'panorama';
    contentType: string;
    size: number;
  },
  { receiptId: Id<'propertyMediaUploads'>; uploadUrl: string } | null
>('catalog/propertyMediaActions:start');

const finishAction = makeFunctionReference<
  'action',
  { receiptId: Id<'propertyMediaUploads'> },
  string
>('catalog/propertyMediaActions:finish');

// The smallest whole pictures, 16 × 8 pixels.
const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0, 16, ...ascii('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0,
  0xff, 0xc0, 0, 11, 8, 0, 8, 0, 16, 1, 1, 0x11, 0, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 1, 2, 3, 0xff, 0xd9,
]);
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0, 0, 0, 13, ...ascii('IHDR'), 0, 0, 0, 16, 0, 0, 0, 8, 8, 2, 0, 0, 0, 1, 2, 3, 4, 0, 0, 0, 0, ...ascii('IEND'), 0xae, 0x42, 0x60, 0x82,
]);
const WEBP_BYTES = new Uint8Array([...ascii('RIFF'), 18, 0, 0, 0, ...ascii('WEBPVP8L'), 5, 0, 0, 0, 0x2f, 15, 0xc0, 1, 0, 0]);
/** The same JPEG as a camera writes it: with an Exif block that points to a place. */
const PLACED_JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe1, 0, 34, ...ascii('Exif\0\0II'), 42, 0, 8, 0, 0, 0, 1, 0, 0x25, 0x88, 4, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0,
  ...JPEG_BYTES.slice(2),
]);

interface StoredObject {
  body: Buffer;
  contentType: string;
  cacheControl?: string;
  etag: string;
  metadata: Record<string, string>;
}

interface RecordedRequest {
  method: string;
  path: string;
  query: string;
  headers: http.IncomingHttpHeaders;
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function verifyPresignedSigV4(
  req: http.IncomingMessage,
  url: URL,
  secretKey: string,
): { ok: boolean; reason?: string } {
  const algorithm = url.searchParams.get('X-Amz-Algorithm');
  const credential = url.searchParams.get('X-Amz-Credential');
  const amzDate = url.searchParams.get('X-Amz-Date');
  const signedHeadersParam = url.searchParams.get('X-Amz-SignedHeaders');
  const providedSignature = url.searchParams.get('X-Amz-Signature');
  if (!algorithm || !credential || !amzDate || !signedHeadersParam || !providedSignature) {
    return { ok: false, reason: 'missing sigv4 query params' };
  }
  const credParts = credential.split('/');
  if (credParts.length !== 5) return { ok: false, reason: 'invalid credential scope' };
  const [, dateStamp, region, service, terminator] = credParts;
  const scope = `${dateStamp}/${region}/${service}/${terminator}`;

  const canonicalQuery = [...url.searchParams.entries()]
    .filter(([k]) => k !== 'X-Amz-Signature')
    .sort(([aKey, aVal], [bKey, bVal]) => (aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey)))
    .map(([k, val]) => `${encodeRfc3986(k)}=${encodeRfc3986(val)}`)
    .join('&');

  const signedHeaders = signedHeadersParam.split(';').filter(Boolean);
  const canonicalHeaders = signedHeaders
    .map((header) => {
      const raw = req.headers[header];
      const value = Array.isArray(raw) ? raw.join(',') : (raw ?? '');
      return `${header}:${value.trim().replace(/\s+/g, ' ')}\n`;
    })
    .join('');

  const payloadHash = url.searchParams.get('X-Amz-Content-Sha256') ?? 'UNSIGNED-PAYLOAD';
  const canonicalRequest = [
    req.method ?? 'GET',
    url.pathname,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders.join(';'),
    payloadHash,
  ].join('\n');

  const stringToSign = [algorithm, amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, terminator);
  const expectedSignature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  if (expectedSignature !== providedSignature) {
    return { ok: false, reason: 'signature mismatch' };
  }
  return { ok: true };
}

class FakeR2Server {
  readonly objects = new Map<string, StoredObject>();
  readonly requests: RecordedRequest[] = [];
  onGetObject?: (key: string, current: StoredObject) => void;
  failCopyWithStatus?: number;
  private server: http.Server;
  private etagCounter = 0;
  endpoint = '';

  constructor() {
    this.server = http.createServer((req, res) => {
      this.handle(req, res);
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    const { port } = this.server.address() as AddressInfo;
    this.endpoint = `http://127.0.0.1:${port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve, reject) =>
      this.server.close((err) => (err ? reject(err) : resolve())),
    );
  }

  reset(): void {
    this.objects.clear();
    this.requests.length = 0;
    this.onGetObject = undefined;
    this.failCopyWithStatus = undefined;
    this.etagCounter = 0;
  }

  putDirect(
    bucket: string,
    key: string,
    body: Uint8Array,
    contentType: string,
    options?: { etag?: string; metadata?: Record<string, string>; cacheControl?: string },
  ): StoredObject {
    const etag = options?.etag ?? `"etag-${++this.etagCounter}"`;
    const stored: StoredObject = {
      body: Buffer.from(body),
      contentType,
      etag,
      cacheControl: options?.cacheControl,
      metadata: { ...(options?.metadata ?? {}) },
    };
    this.objects.set(`${bucket}/${key}`, stored);
    return stored;
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url ?? '/', this.endpoint);
      this.requests.push({
        method: req.method ?? 'GET',
        path: url.pathname,
        query: url.search,
        headers: { ...req.headers },
      });

      const objectPath = decodeURIComponent(url.pathname.slice(1));

      // Presigned PUT upload
      if (req.method === 'PUT' && !req.headers['x-amz-copy-source']) {
        if (url.searchParams.has('X-Amz-Signature')) {
          const check = verifyPresignedSigV4(req, url, TEST_SECRET_KEY);
          if (!check.ok) {
            res.writeHead(403, { 'content-type': 'application/xml' });
            res.end(`<Error><Code>SignatureDoesNotMatch</Code><Message>${check.reason}</Message></Error>`);
            return;
          }
        }
        if (req.headers['if-none-match'] === '*' && this.objects.has(objectPath)) {
          res.writeHead(412, { 'content-type': 'application/xml' });
          res.end('<Error><Code>PreconditionFailed</Code></Error>');
          return;
        }
        const etag = `"etag-${++this.etagCounter}"`;
        this.objects.set(objectPath, {
          body,
          contentType: String(req.headers['content-type'] ?? 'application/octet-stream'),
          etag,
          metadata: {},
        });
        res.writeHead(200, { etag });
        res.end();
        return;
      }

      // CopyObject
      if (req.method === 'PUT' && req.headers['x-amz-copy-source']) {
        if (this.failCopyWithStatus) {
          res.writeHead(this.failCopyWithStatus, { 'content-type': 'application/xml' });
          res.end(`<Error><Code>InjectedFailure</Code></Error>`);
          return;
        }
        const rawSource = String(req.headers['x-amz-copy-source']).replace(/^\/+/, '');
        const sourcePath = decodeURIComponent(rawSource);
        const source = this.objects.get(sourcePath);
        if (!source) {
          res.writeHead(404, { 'content-type': 'application/xml' });
          res.end('<Error><Code>NoSuchKey</Code></Error>');
          return;
        }
        const ifMatch = req.headers['x-amz-copy-source-if-match'];
        if (ifMatch && ifMatch !== source.etag) {
          res.writeHead(412, { 'content-type': 'application/xml' });
          res.end('<Error><Code>PreconditionFailed</Code></Error>');
          return;
        }
        const replaceMeta = req.headers['x-amz-metadata-directive'] === 'REPLACE';
        const metadata: Record<string, string> = replaceMeta ? {} : { ...source.metadata };
        for (const [header, value] of Object.entries(req.headers)) {
          if (header.startsWith('x-amz-meta-') && typeof value === 'string') {
            metadata[header.slice('x-amz-meta-'.length)] = value;
          }
        }
        const destEtag = `"copy-${++this.etagCounter}"`;
        this.objects.set(objectPath, {
          body: Buffer.from(source.body),
          contentType: replaceMeta
            ? String(req.headers['content-type'] ?? source.contentType)
            : source.contentType,
          cacheControl: replaceMeta
            ? typeof req.headers['cache-control'] === 'string'
              ? req.headers['cache-control']
              : undefined
            : source.cacheControl,
          etag: destEtag,
          metadata,
        });
        res.writeHead(200, { 'content-type': 'application/xml' });
        res.end(
          `<?xml version="1.0" encoding="UTF-8"?><CopyObjectResult><ETag>${destEtag}</ETag></CopyObjectResult>`,
        );
        return;
      }

      // HeadObject
      if (req.method === 'HEAD') {
        const stored = this.objects.get(objectPath);
        if (!stored) {
          res.writeHead(404);
          res.end();
          return;
        }
        const headers: Record<string, string> = {
          etag: stored.etag,
          'content-type': stored.contentType,
          'content-length': String(stored.body.byteLength),
        };
        if (stored.cacheControl) headers['cache-control'] = stored.cacheControl;
        for (const [k, val] of Object.entries(stored.metadata)) {
          headers[`x-amz-meta-${k}`] = val;
        }
        res.writeHead(200, headers);
        res.end();
        return;
      }

      // GetObject (if-match)
      if (req.method === 'GET') {
        const stored = this.objects.get(objectPath);
        if (!stored) {
          res.writeHead(404, { 'content-type': 'application/xml' });
          res.end('<Error><Code>NoSuchKey</Code></Error>');
          return;
        }
        this.onGetObject?.(objectPath, stored);
        const current = this.objects.get(objectPath);
        if (!current) {
          res.writeHead(404, { 'content-type': 'application/xml' });
          res.end('<Error><Code>NoSuchKey</Code></Error>');
          return;
        }
        const ifMatch = req.headers['if-match'];
        if (ifMatch && ifMatch !== current.etag) {
          res.writeHead(412, { 'content-type': 'application/xml' });
          res.end('<Error><Code>PreconditionFailed</Code></Error>');
          return;
        }
        res.writeHead(200, {
          etag: current.etag,
          'content-type': current.contentType,
          'content-length': String(current.body.byteLength),
        });
        res.end(current.body);
        return;
      }

      res.writeHead(405);
      res.end();
    });
  }
}

const r2 = new FakeR2Server();

beforeAll(async () => {
  await r2.start();
});

afterAll(async () => {
  await r2.stop();
});

function stubR2Env(overrides: Record<string, string | undefined> = {}) {
  const defaults: Record<string, string | undefined> = {
    R2_PROPERTY_UPLOADS: '1',
    R2_ENDPOINT: r2.endpoint,
    R2_STAGING_BUCKET: STAGING_BUCKET,
    R2_PUBLIC_BUCKET: PUBLIC_BUCKET,
    R2_PUBLIC_BASE_URL: STAGING_BASE_URL,
    R2_ACCESS_KEY_ID: TEST_ACCESS_KEY,
    R2_SECRET_ACCESS_KEY: TEST_SECRET_KEY,
    ...overrides,
  };
  for (const [key, value] of Object.entries(defaults)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      vi.stubEnv(key, value);
    }
  }
}

async function seedProperty(t: ReturnType<typeof convexTest>): Promise<Id<'properties'>> {
  return await t.run(async (ctx) =>
    ctx.db.insert('properties', {
      slug: 'pool-villa',
      name: 'Pool Villa',
      tagline: 'Private pool',
      description: 'Relaxing villa',
      pricePerNight: 5000,
      currency: 'THB',
      maxGuests: 4,
      bedrooms: 2,
      bathrooms: 2,
      area: 120,
      images: [],
      amenities: [],
      tourRoomIds: [],
      directDiscountPercent: 0,
      status: 'draft',
    }),
  );
}

beforeEach(() => {
  r2.reset();
  stubR2Env();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('property media pure helpers', () => {
  it('derives deterministic staging and public keys with canonical extensions', () => {
    const propId = 'prop_123' as Id<'properties'>;
    const recId = 'rec_456' as Id<'propertyMediaUploads'>;

    expect(deriveMediaKeys({ _id: recId, propertyId: propId, kind: 'photo', contentType: 'image/jpeg' })).toEqual({
      stagingKey: 'staging/properties/prop_123/photo/rec_456.jpg',
      publicKey: 'properties/prop_123/photo/rec_456.jpg',
    });
    expect(deriveMediaKeys({ _id: recId, propertyId: propId, kind: 'photo', contentType: 'image/png' })).toEqual({
      stagingKey: 'staging/properties/prop_123/photo/rec_456.png',
      publicKey: 'properties/prop_123/photo/rec_456.png',
    });
    expect(deriveMediaKeys({ _id: recId, propertyId: propId, kind: 'panorama', contentType: 'image/webp' })).toEqual({
      stagingKey: 'staging/properties/prop_123/panorama/rec_456.webp',
      publicKey: 'properties/prop_123/panorama/rec_456.webp',
    });
    expect(() =>
      deriveMediaKeys({ _id: recId, propertyId: propId, kind: 'photo', contentType: 'image/gif' }),
    ).toThrow('Images must be JPEG, PNG or WebP');
  });

  it('rejects presigned URLs with missing signed headers or AWS default checksum parameters', () => {
    const valid =
      'https://acct.r2.cloudflarestorage.com/b/k?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost%3Bif-none-match';
    expect(() => assertSignedPutUrl(valid)).not.toThrow();

    expect(() =>
      assertSignedPutUrl(`${valid}&x-amz-checksum-crc32=AAAAAA%3D%3D&x-amz-sdk-checksum-algorithm=CRC32`),
    ).toThrow('unsupported query parameters');

    expect(() =>
      assertSignedPutUrl(`${valid}&content-type=image%2Fjpeg`),
    ).toThrow('unsupported query parameters');

    expect(() =>
      assertSignedPutUrl(
        'https://acct.r2.cloudflarestorage.com/b/k?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-SignedHeaders=content-type%3Bhost',
      ),
    ).toThrow('did not bind the required HTTP headers');
  });
});

describe('propertyMediaActions start and finish', () => {
  it('enforces admin authorization and returns null only when R2_PROPERTY_UPLOADS is not "1"', async () => {
    const t = createTest();
    const propertyId = await seedProperty(t);
    const admin = await asTestOwner(t, {
      email: 'owner@example.com',
      emailVerified: true,
      tokenIdentifier: 'https://test.clerk.dev|owner-1',
    });
    const stranger = t.withIdentity({
      email: 'guest@example.com',
      emailVerified: true,
      tokenIdentifier: 'https://test.clerk.dev|guest-1',
    });

    await expect(
      t.action(startAction, { propertyId, kind: 'photo', contentType: 'image/jpeg', size: JPEG_BYTES.length }),
    ).rejects.toThrow('Not authenticated');
    await expect(
      stranger.action(startAction, { propertyId, kind: 'photo', contentType: 'image/jpeg', size: JPEG_BYTES.length }),
    ).rejects.toThrow('Not authorized');

    for (const disabledValue of [undefined, '', '0', 'true']) {
      stubR2Env({ R2_PROPERTY_UPLOADS: disabledValue });
      const result = await admin.action(startAction, {
        propertyId,
        kind: 'photo',
        contentType: 'image/jpeg',
        size: JPEG_BYTES.length,
      });
      expect(result).toBeNull();
    }
  });

  it('signs exact HTTP headers without AWS default checksums and publishes JPEG, PNG, and WebP end to end', async () => {
    const t = createTest();
    const propertyId = await seedProperty(t);
    const admin = await asTestOwner(t, {
      email: 'owner@example.com',
      emailVerified: true,
      tokenIdentifier: 'https://test.clerk.dev|owner-1',
    });

    const cases = [
      { kind: 'photo' as const, contentType: 'image/jpeg', bytes: JPEG_BYTES, ext: 'jpg', baseUrl: STAGING_BASE_URL },
      { kind: 'photo' as const, contentType: 'image/png', bytes: PNG_BYTES, ext: 'png', baseUrl: PROD_BASE_URL },
      { kind: 'panorama' as const, contentType: 'image/webp', bytes: WEBP_BYTES, ext: 'webp', baseUrl: PROD_BASE_URL },
    ];

    for (const item of cases) {
      r2.reset();
      stubR2Env({ R2_PUBLIC_BASE_URL: item.baseUrl });

      const started = await admin.action(startAction, {
        propertyId,
        kind: item.kind,
        contentType: item.contentType,
        size: item.bytes.byteLength,
      });
      expect(started).not.toBeNull();
      const { receiptId, uploadUrl } = started!;

      // Verify signed URL headers and absence of AWS default checksum query params
      const parsed = new URL(uploadUrl);
      expect(parsed.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host;if-none-match');
      expect(Number(parsed.searchParams.get('X-Amz-Expires'))).toBeGreaterThan(0);
      expect(Number(parsed.searchParams.get('X-Amz-Expires'))).toBeLessThanOrEqual(300);
      for (const key of parsed.searchParams.keys()) {
        expect(key.toLowerCase()).not.toMatch(/^x-amz-checksum-|x-amz-sdk-checksum-algorithm|content-type|content-length|if-none-match/);
      }

      // Mismatched size, mismatched content-type, or missing If-None-Match fail SigV4 check
      const wrongSize = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': item.contentType, 'If-None-Match': '*' },
        body: new Uint8Array([...item.bytes, 0x00]),
      });
      expect(wrongSize.status).toBe(403);

      const wrongType = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'text/plain', 'If-None-Match': '*' },
        body: item.bytes,
      });
      expect(wrongType.status).toBe(403);

      const missingCondition = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': item.contentType },
        body: item.bytes,
      });
      expect(missingCondition.status).toBe(403);

      // Exact browser PUT succeeds
      const putRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': item.contentType, 'If-None-Match': '*' },
        body: item.bytes,
      });
      expect(putRes.status).toBe(200);

      // Create-only retry on already-uploaded staging key returns 412
      const duplicatePut = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': item.contentType, 'If-None-Match': '*' },
        body: item.bytes,
      });
      expect(duplicatePut.status).toBe(412);

      // Finish validates and publishes to public bucket
      const finalUrl = await admin.action(finishAction, { receiptId });
      const expectedPublicKey = `properties/${propertyId}/${item.kind}/${receiptId}.${item.ext}`;
      expect(finalUrl).toBe(`${item.baseUrl}/${expectedPublicKey}`);

      // Verify destination object metadata, cache control, content type, and bytes
      const published = r2.objects.get(`${PUBLIC_BUCKET}/${expectedPublicKey}`);
      expect(published).toBeDefined();
      expect(published?.contentType).toBe(item.contentType);
      expect(published?.cacheControl).toBe('public, max-age=31536000, immutable');
      expect(published?.metadata['receipt-id']).toBe(receiptId);
      expect(published?.metadata['property-id']).toBe(propertyId);
      expect(published?.metadata['media-kind']).toBe(item.kind);
      expect(published?.metadata['source-etag']).toBeTruthy();
      expect(new Uint8Array(published!.body)).toEqual(item.bytes);

      // Verify CopyObject used MetadataDirective=REPLACE, CopySourceIfMatch, and zero checksum headers
      const copyReq = r2.requests.find((r) => r.method === 'PUT' && r.headers['x-amz-copy-source']);
      expect(copyReq?.headers['x-amz-metadata-directive']).toBe('REPLACE');
      expect(copyReq?.headers['x-amz-copy-source-if-match']).toBeTruthy();
      expect(Object.keys(copyReq?.headers ?? {}).filter((h) => h.includes('checksum'))).toEqual([]);

      // Verify GetObject read the whole staged picture once, with If-Match
      const getReq = r2.requests.find((r) => r.method === 'GET');
      expect(r2.requests.filter((r) => r.method === 'GET')).toHaveLength(1);
      expect(getReq?.headers.range).toBeUndefined();
      expect(getReq?.headers['if-match']).toBeTruthy();

      // Retry after completion returns identical URL without hitting R2 again
      const reqCountBeforeRetry = r2.requests.length;
      const retriedUrl = await admin.action(finishAction, { receiptId });
      expect(retriedUrl).toBe(finalUrl);
      expect(r2.requests.length).toBe(reqCountBeforeRetry);
    }
  });

  it('accepts exact 8 MiB photo and 12 MiB panorama limits and rejects 1 byte over', async () => {
    const t = createTest();
    const propertyId = await seedProperty(t);
    const admin = await asTestOwner(t, {
      email: 'owner@example.com',
      emailVerified: true,
      tokenIdentifier: 'https://test.clerk.dev|owner-1',
    });

    await expect(
      admin.action(startAction, { propertyId, kind: 'photo', contentType: 'image/jpeg', size: 0 }),
    ).rejects.toThrow('Select a nonempty image');
    await expect(
      admin.action(startAction, { propertyId, kind: 'photo', contentType: 'image/jpeg', size: MAX_UPLOAD_BYTES.photo + 1 }),
    ).rejects.toThrow('8 MB or smaller');
    await expect(
      admin.action(startAction, { propertyId, kind: 'panorama', contentType: 'image/webp', size: MAX_UPLOAD_BYTES.panorama + 1 }),
    ).rejects.toThrow('12 MB or smaller');

    const exactPhoto = await admin.action(startAction, {
      propertyId,
      kind: 'photo',
      contentType: 'image/jpeg',
      size: MAX_UPLOAD_BYTES.photo,
    });
    expect(exactPhoto?.receiptId).toBeTruthy();

    const exactPanorama = await admin.action(startAction, {
      propertyId,
      kind: 'panorama',
      contentType: 'image/webp',
      size: MAX_UPLOAD_BYTES.panorama,
    });
    expect(exactPanorama?.receiptId).toBeTruthy();
  });

  it('rejects spoofed bytes, size mismatch, missing staged object, and ETag mutation without publishing', async () => {
    const t = createTest();
    const propertyId = await seedProperty(t);
    const admin = await asTestOwner(t, {
      email: 'owner@example.com',
      emailVerified: true,
      tokenIdentifier: 'https://test.clerk.dev|owner-1',
    });

    // 1. Missing staged object
    const missing = (await admin.action(startAction, {
      propertyId,
      kind: 'photo',
      contentType: 'image/jpeg',
      size: JPEG_BYTES.length,
    }))!;
    await expect(admin.action(finishAction, { receiptId: missing.receiptId })).rejects.toThrow(
      'Uploaded image not found. Please retry.',
    );

    // 2. Spoofed bytes (PNG uploaded for declared JPEG)
    const spoofed = (await admin.action(startAction, {
      propertyId,
      kind: 'photo',
      contentType: 'image/jpeg',
      size: PNG_BYTES.length,
    }))!;
    const spoofedPut = await fetch(spoofed.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg', 'If-None-Match': '*' },
      body: PNG_BYTES,
    });
    expect(spoofedPut.status).toBe(200);
    await expect(admin.action(finishAction, { receiptId: spoofed.receiptId })).rejects.toThrow(
      'do not match an accepted JPEG, PNG or WebP image',
    );
    const spoofedKeys = deriveMediaKeys({
      _id: spoofed.receiptId,
      propertyId,
      kind: 'photo',
      contentType: 'image/jpeg',
    });
    expect(r2.objects.has(`${PUBLIC_BUCKET}/${spoofedKeys.publicKey}`)).toBe(false);

    // 3. Size discrepancy on staging object
    const wrongSize = (await admin.action(startAction, {
      propertyId,
      kind: 'photo',
      contentType: 'image/jpeg',
      size: JPEG_BYTES.length,
    }))!;
    const wrongSizeKeys = deriveMediaKeys({
      _id: wrongSize.receiptId,
      propertyId,
      kind: 'photo',
      contentType: 'image/jpeg',
    });
    r2.putDirect(STAGING_BUCKET, wrongSizeKeys.stagingKey, new Uint8Array([...JPEG_BYTES, 0x01]), 'image/jpeg');
    await expect(admin.action(finishAction, { receiptId: wrongSize.receiptId })).rejects.toThrow(
      'Uploaded image size does not match',
    );
    expect(r2.objects.has(`${PUBLIC_BUCKET}/${wrongSizeKeys.publicKey}`)).toBe(false);

    // 4. Staged object mutates between HeadObject and GetObject (If-Match -> 412)
    const mutated = (await admin.action(startAction, {
      propertyId,
      kind: 'photo',
      contentType: 'image/jpeg',
      size: JPEG_BYTES.length,
    }))!;
    const mutatedKeys = deriveMediaKeys({
      _id: mutated.receiptId,
      propertyId,
      kind: 'photo',
      contentType: 'image/jpeg',
    });
    r2.putDirect(STAGING_BUCKET, mutatedKeys.stagingKey, JPEG_BYTES, 'image/jpeg', { etag: '"etag-a"' });
    r2.onGetObject = (objectPath) => {
      if (objectPath === `${STAGING_BUCKET}/${mutatedKeys.stagingKey}`) {
        r2.putDirect(STAGING_BUCKET, mutatedKeys.stagingKey, JPEG_BYTES, 'image/jpeg', { etag: '"etag-b"' });
      }
    };
    await expect(admin.action(finishAction, { receiptId: mutated.receiptId })).rejects.toThrow(
      'Upload changed during verification',
    );
    expect(r2.objects.has(`${PUBLIC_BUCKET}/${mutatedKeys.publicKey}`)).toBe(false);
  });

  it.each(['photo', 'panorama'] as const)('publishes no %s that still says where it was taken', async (kind) => {
    const t = createTest();
    const propertyId = await seedProperty(t);
    const admin = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'https://test.clerk.dev|owner-1' });
    const { receiptId, uploadUrl } = (await admin.action(startAction, { propertyId, kind, contentType: 'image/jpeg', size: PLACED_JPEG_BYTES.length }))!;
    await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg', 'If-None-Match': '*' }, body: PLACED_JPEG_BYTES });
    await expect(admin.action(finishAction, { receiptId })).rejects.toThrow('where or when it was taken');
    expect([...r2.objects.keys()].filter((key) => key.startsWith(PUBLIC_BUCKET))).toEqual([]);
  });

  it('rejects expired unpinned receipts and enforces receipt ownership', async () => {
    const t = createTest();
    const propertyId = await seedProperty(t);
    const owner1 = await asTestOwner(t, {
      email: 'owner1@example.com',
      emailVerified: true,
      tokenIdentifier: 'https://test.clerk.dev|owner-1',
    });
    const owner2 = await asTestOwner(t, {
      email: 'owner2@example.com',
      emailVerified: true,
      tokenIdentifier: 'https://test.clerk.dev|owner-2',
    });

    const now = Date.UTC(2026, 11, 4, 12, 0, 0);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);

    const started = (await owner1.action(startAction, {
      propertyId,
      kind: 'photo',
      contentType: 'image/jpeg',
      size: JPEG_BYTES.length,
    }))!;
    await fetch(started.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg', 'If-None-Match': '*' },
      body: JPEG_BYTES,
    });

    // Different admin cannot finish owner1's receipt
    await expect(owner2.action(finishAction, { receiptId: started.receiptId })).rejects.toThrow(
      'Upload unavailable for this property',
    );

    // Advance past 5-minute expiry while unpinned
    clock.mockReturnValue(now + 5 * 60_000 + 1);
    const requestsBefore = r2.requests.length;
    await expect(owner1.action(finishAction, { receiptId: started.receiptId })).rejects.toThrow(
      'Upload expired. Select the image again.',
    );
    expect(r2.requests.length).toBe(requestsBefore);
  });

  it('reconciles pinned receipts through destination metadata even after private staging expiry and rollback switch-off', async () => {
    const t = createTest();
    const propertyId = await seedProperty(t);
    const admin = await asTestOwner(t, {
      email: 'owner@example.com',
      emailVerified: true,
      tokenIdentifier: 'https://test.clerk.dev|owner-1',
    });

    const now = Date.UTC(2026, 11, 4, 12, 0, 0);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);

    const started = (await admin.action(startAction, {
      propertyId,
      kind: 'panorama',
      contentType: 'image/webp',
      size: WEBP_BYTES.length,
    }))!;
    const keys = deriveMediaKeys({
      _id: started.receiptId,
      propertyId,
      kind: 'panorama',
      contentType: 'image/webp',
    });
    const pinnedEtag = '"pinned-etag-1"';

    // Simulate: receipt was pinned and copied to public bucket, but DB `complete` never ran.
    // Then 2 days passed (receipt expired AND private staging object was deleted by lifecycle),
    // AND operators switched R2_PROPERTY_UPLOADS off to roll back new uploads.
    await t.run(async (ctx) => {
      await ctx.db.patch(started.receiptId, { etag: pinnedEtag });
    });
    r2.putDirect(PUBLIC_BUCKET, keys.publicKey, WEBP_BYTES, 'image/webp', {
      cacheControl: 'public, max-age=31536000, immutable',
      metadata: {
        'receipt-id': started.receiptId,
        'property-id': propertyId,
        'media-kind': 'panorama',
        'source-etag': 'pinned-etag-1',
      },
    });
    // Note: staging object does NOT exist, receipt is 2 days past expiry, and new R2 uploads are disabled.
    clock.mockReturnValue(now + 2 * 86_400_000);
    stubR2Env({ R2_PROPERTY_UPLOADS: '0' });

    const url = await admin.action(finishAction, { receiptId: started.receiptId });
    expect(url).toBe(`${STAGING_BASE_URL}/${keys.publicKey}`);

    // Verify receipt was persisted as completed
    const receipt = await t.run(async (ctx) => ctx.db.get(started.receiptId));
    expect(receipt?.url).toBe(url);
  });

  it('rejects pinned reconciliation when destination metadata mismatches and resumes copy when interrupted before copy', async () => {
    const t = createTest();
    const propertyId = await seedProperty(t);
    const admin = await asTestOwner(t, {
      email: 'owner@example.com',
      emailVerified: true,
      tokenIdentifier: 'https://test.clerk.dev|owner-1',
    });

    // Case 1: Destination exists with mismatched source-etag
    const mismatched = (await admin.action(startAction, {
      propertyId,
      kind: 'photo',
      contentType: 'image/png',
      size: PNG_BYTES.length,
    }))!;
    const mismatchedKeys = deriveMediaKeys({
      _id: mismatched.receiptId,
      propertyId,
      kind: 'photo',
      contentType: 'image/png',
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(mismatched.receiptId, { etag: '"expected-etag"' });
    });
    r2.putDirect(PUBLIC_BUCKET, mismatchedKeys.publicKey, PNG_BYTES, 'image/png', {
      metadata: {
        'receipt-id': mismatched.receiptId,
        'property-id': propertyId,
        'media-kind': 'photo',
        'source-etag': 'different-etag',
      },
    });
    await expect(admin.action(finishAction, { receiptId: mismatched.receiptId })).rejects.toThrow(
      'Published image does not match this upload',
    );

    // Case 2: Interrupted after pin (copy failed transiently), then retry succeeds
    const interrupted = (await admin.action(startAction, {
      propertyId,
      kind: 'photo',
      contentType: 'image/png',
      size: PNG_BYTES.length,
    }))!;
    await fetch(interrupted.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png', 'If-None-Match': '*' },
      body: PNG_BYTES,
    });
    r2.failCopyWithStatus = 500;
    await expect(admin.action(finishAction, { receiptId: interrupted.receiptId })).rejects.toThrow(
      'Could not publish uploaded image. Please retry.',
    );
    r2.failCopyWithStatus = undefined;

    // Receipt should be pinned with no url yet
    const afterFirst = await t.run(async (ctx) => ctx.db.get(interrupted.receiptId));
    expect(afterFirst?.etag).toBeTruthy();
    expect(afterFirst?.url).toBeUndefined();

    // Retry finishes cleanly and returns the stable URL
    const resumedUrl = await admin.action(finishAction, { receiptId: interrupted.receiptId });
    const interruptedKeys = deriveMediaKeys({
      _id: interrupted.receiptId,
      propertyId,
      kind: 'photo',
      contentType: 'image/png',
    });
    expect(resumedUrl).toBe(`${STAGING_BASE_URL}/${interruptedKeys.publicKey}`);

    // Case 3: Pinned receipt whose staging object expired (404) and destination never landed
    const now = Date.UTC(2026, 11, 4, 12, 0, 0);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const expiredPinned = (await admin.action(startAction, {
      propertyId,
      kind: 'photo',
      contentType: 'image/png',
      size: PNG_BYTES.length,
    }))!;
    await t.run(async (ctx) => {
      await ctx.db.patch(expiredPinned.receiptId, { etag: '"gone-etag"' });
    });
    clock.mockReturnValue(now + 2 * 86_400_000);
    await expect(admin.action(finishAction, { receiptId: expiredPinned.receiptId })).rejects.toThrow(
      'Upload expired. Select the image again.',
    );

    // Case 4: Pinned receipt whose staging object changed before copy (CopySourceIfMatch -> 412)
    clock.mockReturnValue(now);
    const changedBeforeCopy = (await admin.action(startAction, {
      propertyId,
      kind: 'photo',
      contentType: 'image/png',
      size: PNG_BYTES.length,
    }))!;
    const changedKeys = deriveMediaKeys({
      _id: changedBeforeCopy.receiptId,
      propertyId,
      kind: 'photo',
      contentType: 'image/png',
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(changedBeforeCopy.receiptId, { etag: '"pinned-v1"' });
    });
    r2.putDirect(STAGING_BUCKET, changedKeys.stagingKey, PNG_BYTES, 'image/png', { etag: '"mutated-v2"' });
    await expect(admin.action(finishAction, { receiptId: changedBeforeCopy.receiptId })).rejects.toThrow(
      'Upload changed during verification',
    );
    expect(r2.objects.has(`${PUBLIC_BUCKET}/${changedKeys.publicKey}`)).toBe(false);
  });

  it('handles concurrent finish calls for the same receipt with one identical URL and validates R2 config without leaking secrets', async () => {
    const t = createTest();
    const propertyId = await seedProperty(t);
    const admin = await asTestOwner(t, {
      email: 'owner@example.com',
      emailVerified: true,
      tokenIdentifier: 'https://test.clerk.dev|owner-1',
    });

    const started = (await admin.action(startAction, {
      propertyId,
      kind: 'photo',
      contentType: 'image/jpeg',
      size: JPEG_BYTES.length,
    }))!;
    await fetch(started.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg', 'If-None-Match': '*' },
      body: JPEG_BYTES,
    });

    const [urlA, urlB] = await Promise.all([
      admin.action(finishAction, { receiptId: started.receiptId }),
      admin.action(finishAction, { receiptId: started.receiptId }),
    ]);
    expect(urlA).toBe(urlB);

    // Config validation: reject untrusted public base URL and identical buckets without leaking secrets
    stubR2Env({ R2_PUBLIC_BASE_URL: 'https://untrusted.example.com' });
    await expect(
      admin.action(startAction, { propertyId, kind: 'photo', contentType: 'image/jpeg', size: JPEG_BYTES.length }),
    ).rejects.toThrow('R2_PUBLIC_BASE_URL must be an allowed HTTPS media origin');

    stubR2Env({ R2_STAGING_BUCKET: 'same-bucket', R2_PUBLIC_BUCKET: 'same-bucket' });
    try {
      await admin.action(startAction, {
        propertyId,
        kind: 'photo',
        contentType: 'image/jpeg',
        size: JPEG_BYTES.length,
      });
      expect.unreachable('expected distinct-bucket error');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toContain('distinct');
      expect(message).not.toContain(TEST_ACCESS_KEY);
      expect(message).not.toContain(TEST_SECRET_KEY);
    }
  });
});
