'use node';

import {
  CopyObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { adminAction } from '../auth/model';
import { uploadProblem } from '../shared/imageUploads';
import { allowedImageUrl, propertyMediaHost } from '../shared/imageUrls';

const PRESIGN_MAX_SECONDS = 300;
const MAGIC_BYTE_LIMIT = 32;
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const REQUIRED_SIGNED_HEADERS = ['content-length', 'content-type', 'host', 'if-none-match'] as const;
const FORBIDDEN_SIGNED_QUERY_PARAMS = new Set([
  'content-length',
  'content-type',
  'if-none-match',
  'x-amz-sdk-checksum-algorithm',
]);

const MEDIA_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
} as const;

type SupportedImageType = keyof typeof MEDIA_EXTENSIONS;
type MediaReceipt = Doc<'propertyMediaUploads'>;
type ReceiptKeyInput = Pick<MediaReceipt, '_id' | 'propertyId' | 'kind' | 'contentType'>;

interface R2Config {
  endpoint: string;
  stagingBucket: string;
  publicBucket: string;
  publicBaseUrl: string;
  accessKeyId: string;
  secretAccessKey: string;
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required R2 configuration: ${name}`);
  return value;
}

function readR2Config(): R2Config {
  const endpoint = requiredEnv('R2_ENDPOINT');
  const stagingBucket = requiredEnv('R2_STAGING_BUCKET');
  const publicBucket = requiredEnv('R2_PUBLIC_BUCKET');
  const publicBaseUrl = requiredEnv('R2_PUBLIC_BASE_URL');
  const accessKeyId = requiredEnv('R2_ACCESS_KEY_ID');
  const secretAccessKey = requiredEnv('R2_SECRET_ACCESS_KEY');

  let parsedEndpoint: URL;
  try {
    parsedEndpoint = new URL(endpoint);
  } catch {
    throw new Error('R2_ENDPOINT must be a valid URL');
  }
  const loopbackHttp =
    parsedEndpoint.protocol === 'http:' &&
    (parsedEndpoint.hostname === '127.0.0.1' || parsedEndpoint.hostname === 'localhost');
  if (
    (parsedEndpoint.protocol !== 'https:' && !loopbackHttp) ||
    parsedEndpoint.username ||
    parsedEndpoint.password ||
    parsedEndpoint.search ||
    parsedEndpoint.hash
  ) {
    throw new Error('R2_ENDPOINT must be an HTTPS origin without credentials or query parameters');
  }

  if (stagingBucket === publicBucket) {
    throw new Error('R2 staging and public buckets must be distinct');
  }

  let parsedPublicBase: URL;
  try {
    parsedPublicBase = new URL(publicBaseUrl);
  } catch {
    throw new Error('R2_PUBLIC_BASE_URL must be an allowed HTTPS media origin');
  }
  const expectedHost = propertyMediaHost(publicBaseUrl);
  if (
    parsedPublicBase.origin !== publicBaseUrl ||
    parsedPublicBase.protocol !== 'https:' ||
    parsedPublicBase.hostname !== expectedHost ||
    !allowedImageUrl(`${publicBaseUrl}/probe.jpg`, expectedHost)
  ) {
    throw new Error('R2_PUBLIC_BASE_URL must be an allowed HTTPS media origin');
  }

  return {
    endpoint: endpoint.replace(/\/+$/, ''),
    stagingBucket,
    publicBucket,
    publicBaseUrl,
    accessKeyId,
    secretAccessKey,
  };
}

function createR2Client(config: R2Config): S3Client {
  return new S3Client({
    region: 'auto',
    endpoint: config.endpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

function safeKeySegment(value: string, label: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

function extensionForContentType(contentType: string): (typeof MEDIA_EXTENSIONS)[SupportedImageType] {
  if (Object.prototype.hasOwnProperty.call(MEDIA_EXTENSIONS, contentType)) {
    return MEDIA_EXTENSIONS[contentType as SupportedImageType];
  }
  throw new Error('Images must be JPEG, PNG or WebP');
}

export function deriveMediaKeys(receipt: ReceiptKeyInput): { stagingKey: string; publicKey: string } {
  const propertyId = safeKeySegment(receipt.propertyId, 'property ID');
  const receiptId = safeKeySegment(receipt._id, 'receipt ID');
  const ext = extensionForContentType(receipt.contentType);
  const relative = `properties/${propertyId}/${receipt.kind}/${receiptId}.${ext}`;
  return {
    stagingKey: `staging/${relative}`,
    publicKey: relative,
  };
}

function publicMediaUrl(publicBaseUrl: string, publicKey: string): string {
  const url = `${publicBaseUrl}/${publicKey}`;
  if (!allowedImageUrl(url, propertyMediaHost(publicBaseUrl))) {
    throw new Error('Published media URL is not allowed');
  }
  return url;
}

export function detectImageContentType(bytes: Uint8Array): SupportedImageType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 16 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50 &&
    bytes[12] === 0x56 &&
    bytes[13] === 0x50 &&
    bytes[14] === 0x38 &&
    (bytes[15] === 0x20 || bytes[15] === 0x4c || bytes[15] === 0x58)
  ) {
    return 'image/webp';
  }
  return null;
}

export function assertSignedPutUrl(uploadUrl: string): void {
  const parsed = new URL(uploadUrl);
  if (parsed.searchParams.get('X-Amz-Algorithm') !== 'AWS4-HMAC-SHA256') {
    throw new Error('Upload signing produced an invalid signature algorithm');
  }
  const signedHeaders = (parsed.searchParams.get('X-Amz-SignedHeaders') ?? '')
    .split(';')
    .filter(Boolean);
  if (
    signedHeaders.length !== REQUIRED_SIGNED_HEADERS.length ||
    REQUIRED_SIGNED_HEADERS.some((header, index) => signedHeaders[index] !== header)
  ) {
    throw new Error('Upload signing did not bind the required HTTP headers');
  }
  for (const key of parsed.searchParams.keys()) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_SIGNED_QUERY_PARAMS.has(lower) || lower.startsWith('x-amz-checksum-')) {
      throw new Error('Upload signing included unsupported query parameters');
    }
  }
}

function normalizeContentType(raw: string | undefined): string {
  return raw?.trim().toLowerCase() ?? '';
}

function normalizeEtag(raw: string | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.startsWith('W/') || trimmed.startsWith('w/')) {
    throw new Error('Upload verification failed: missing object version');
  }
  const unquoted =
    trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2
      ? trimmed.slice(1, -1)
      : trimmed;
  if (!unquoted || /["\r\n]/.test(unquoted)) {
    throw new Error('Upload verification failed: invalid object version');
  }
  return `"${unquoted}"`;
}

function unquoteEtag(etag: string): string {
  const normalized = normalizeEtag(etag);
  return normalized.slice(1, -1);
}

function lowercaseMetadata(metadata: Record<string, string> | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!metadata) return result;
  for (const [key, value] of Object.entries(metadata)) {
    result[key.toLowerCase()] = value;
  }
  return result;
}

function destinationMatchesReceipt(
  head: { ContentLength?: number; ContentType?: string; Metadata?: Record<string, string> },
  receipt: Pick<MediaReceipt, '_id' | 'propertyId' | 'kind' | 'contentType' | 'size'>,
  pinnedEtag: string,
): boolean {
  const meta = lowercaseMetadata(head.Metadata);
  return (
    head.ContentLength === receipt.size &&
    normalizeContentType(head.ContentType) === receipt.contentType &&
    meta['receipt-id'] === receipt._id &&
    meta['property-id'] === receipt.propertyId &&
    meta['media-kind'] === receipt.kind &&
    meta['source-etag'] === unquoteEtag(pinnedEtag)
  );
}

function s3HttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const meta = (error as { $metadata?: { httpStatusCode?: unknown } }).$metadata;
  return typeof meta?.httpStatusCode === 'number' ? meta.httpStatusCode : undefined;
}

function s3ErrorName(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const record = error as { name?: unknown; Code?: unknown };
  if (typeof record.Code === 'string') return record.Code;
  if (typeof record.name === 'string') return record.name;
  return undefined;
}

function isNotFoundError(error: unknown): boolean {
  const status = s3HttpStatus(error);
  const name = s3ErrorName(error);
  return status === 404 || name === 'NotFound' || name === 'NoSuchKey';
}

function isPreconditionFailedError(error: unknown): boolean {
  const status = s3HttpStatus(error);
  const name = s3ErrorName(error);
  return status === 412 || name === 'PreconditionFailed';
}

function isInvalidRangeError(error: unknown): boolean {
  const status = s3HttpStatus(error);
  const name = s3ErrorName(error);
  return status === 416 || name === 'InvalidRange';
}

async function headObjectOrNull(client: S3Client, bucket: string, key: string) {
  try {
    return await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw new Error('Could not verify uploaded image. Please retry.');
  }
}

function formatCopySource(bucket: string, key: string): string {
  const encodedKey = key.split('/').map(encodeURIComponent).join('/');
  return `${encodeURIComponent(bucket)}/${encodedKey}`;
}

async function readBoundedPrefix(body: unknown, maxBytes: number): Promise<Uint8Array> {
  if (!body) return new Uint8Array(0);
  if (body instanceof Uint8Array) return body.subarray(0, maxBytes);

  if (typeof body === 'object' && Symbol.asyncIterator in body) {
    const out = new Uint8Array(maxBytes);
    let offset = 0;
    const iterable = body as AsyncIterable<Uint8Array | string> & { destroy?: () => void };
    try {
      for await (const rawChunk of iterable) {
        const chunk =
          typeof rawChunk === 'string'
            ? new TextEncoder().encode(rawChunk)
            : rawChunk instanceof Uint8Array
              ? rawChunk
              : new Uint8Array(rawChunk);
        const take = Math.min(chunk.byteLength, maxBytes - offset);
        if (take > 0) {
          out.set(chunk.subarray(0, take), offset);
          offset += take;
        }
        if (offset >= maxBytes) break;
      }
    } finally {
      iterable.destroy?.();
    }
    return out.subarray(0, offset);
  }

  if (
    typeof body === 'object' &&
    'transformToByteArray' in body &&
    typeof (body as { transformToByteArray?: unknown }).transformToByteArray === 'function'
  ) {
    const bytes = await (body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray();
    return bytes.subarray(0, maxBytes);
  }

  return new Uint8Array(0);
}

function parseContentRangeTotal(contentRange: string | undefined): number | null {
  if (!contentRange) return null;
  const match = /\/(\d+)$/.exec(contentRange.trim());
  if (!match) return null;
  const total = Number(match[1]);
  return Number.isSafeInteger(total) ? total : null;
}

async function copyValidatedObject(
  client: S3Client,
  config: R2Config,
  stagingKey: string,
  publicKey: string,
  etag: string,
  receipt: Pick<MediaReceipt, '_id' | 'propertyId' | 'kind' | 'contentType'>,
): Promise<void> {
  await client.send(
    new CopyObjectCommand({
      Bucket: config.publicBucket,
      Key: publicKey,
      CopySource: formatCopySource(config.stagingBucket, stagingKey),
      CopySourceIfMatch: etag,
      MetadataDirective: 'REPLACE',
      ContentType: receipt.contentType,
      CacheControl: IMMUTABLE_CACHE_CONTROL,
      Metadata: {
        'receipt-id': receipt._id,
        'property-id': receipt.propertyId,
        'media-kind': receipt.kind,
        'source-etag': unquoteEtag(etag),
      },
    }),
  );
}

async function requireOwnerToken(ctx: {
  auth: { getUserIdentity: () => Promise<{ tokenIdentifier: string } | null> };
}): Promise<string> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity?.tokenIdentifier) throw new Error('Not authenticated');
  return identity.tokenIdentifier;
}

export const start = adminAction({
  args: {
    propertyId: v.id('properties'),
    kind: v.union(v.literal('photo'), v.literal('panorama')),
    contentType: v.string(),
    size: v.number(),
  },
  returns: v.union(
    v.null(),
    v.object({
      receiptId: v.id('propertyMediaUploads'),
      uploadUrl: v.string(),
    }),
  ),
  handler: async (
    ctx,
    args,
  ): Promise<{ receiptId: Id<'propertyMediaUploads'>; uploadUrl: string } | null> => {
    if (process.env.R2_PROPERTY_UPLOADS !== '1') return null;

    if (!Number.isSafeInteger(args.size) || args.size <= 0) {
      throw new Error('Select a nonempty image');
    }
    const problem = uploadProblem(args.kind, args.contentType, args.size);
    if (problem) throw new Error(problem);

    const config = readR2Config();
    const owner = await requireOwnerToken(ctx);
    const receipt: MediaReceipt = await ctx.runMutation(internal.catalog.propertyMedia.issue, {
      propertyId: args.propertyId,
      kind: args.kind,
      contentType: args.contentType,
      size: args.size,
      owner,
    });

    const remainingMs = receipt.expiresAt - Date.now();
    if (remainingMs <= 0) {
      throw new Error('Upload expired. Select the image again.');
    }
    const expiresIn = Math.max(1, Math.min(PRESIGN_MAX_SECONDS, Math.floor(remainingMs / 1000)));
    const { stagingKey } = deriveMediaKeys(receipt);

    const client = createR2Client(config);
    try {
      const command = new PutObjectCommand({
        Bucket: config.stagingBucket,
        Key: stagingKey,
        ContentType: receipt.contentType,
        ContentLength: receipt.size,
        IfNoneMatch: '*',
      });
      const uploadUrl = await getSignedUrl(client, command, {
        expiresIn,
        signableHeaders: new Set(['content-type', 'content-length', 'if-none-match']),
        unhoistableHeaders: new Set(['content-type', 'content-length', 'if-none-match']),
      });
      assertSignedPutUrl(uploadUrl);
      return { receiptId: receipt._id, uploadUrl };
    } finally {
      client.destroy();
    }
  },
});

export const finish = adminAction({
  args: {
    receiptId: v.id('propertyMediaUploads'),
  },
  returns: v.string(),
  handler: async (ctx, args): Promise<string> => {
    const owner = await requireOwnerToken(ctx);
    const receipt: MediaReceipt = await ctx.runQuery(internal.catalog.propertyMedia.read, {
      receiptId: args.receiptId,
      owner,
    });

    if (receipt.url) return receipt.url;

    if (!Number.isSafeInteger(receipt.size) || receipt.size <= 0) {
      throw new Error('Select a nonempty image');
    }
    const receiptProblem = uploadProblem(receipt.kind, receipt.contentType, receipt.size);
    if (receiptProblem) throw new Error(receiptProblem);

    const config = readR2Config();
    const { stagingKey, publicKey } = deriveMediaKeys(receipt);
    const publicUrl = publicMediaUrl(config.publicBaseUrl, publicKey);

    const client = createR2Client(config);
    try {
      let etag: string;

      if (receipt.etag) {
        etag = normalizeEtag(receipt.etag);
        const existingDestination = await headObjectOrNull(client, config.publicBucket, publicKey);
        if (existingDestination) {
          if (!destinationMatchesReceipt(existingDestination, receipt, etag)) {
            throw new Error('Published image does not match this upload');
          }
          const completedUrl: string = await ctx.runMutation(
            internal.catalog.propertyMedia.complete,
            { receiptId: receipt._id, owner, etag, url: publicUrl },
          );
          return completedUrl;
        }
      } else {
        if (receipt.expiresAt <= Date.now()) {
          throw new Error('Upload expired. Select the image again.');
        }

        const stagedHead = await headObjectOrNull(client, config.stagingBucket, stagingKey);
        if (!stagedHead) {
          throw new Error('Uploaded image not found. Please retry.');
        }

        if (
          typeof stagedHead.ContentLength !== 'number' ||
          !Number.isSafeInteger(stagedHead.ContentLength) ||
          stagedHead.ContentLength <= 0
        ) {
          throw new Error('Select a nonempty image');
        }
        if (stagedHead.ContentLength !== receipt.size) {
          throw new Error('Uploaded image size does not match');
        }
        const actualProblem = uploadProblem(
          receipt.kind,
          receipt.contentType,
          stagedHead.ContentLength,
        );
        if (actualProblem) throw new Error(actualProblem);

        if (normalizeContentType(stagedHead.ContentType) !== receipt.contentType) {
          throw new Error('Uploaded image type does not match');
        }

        etag = normalizeEtag(stagedHead.ETag);

        let rangeResponse;
        try {
          rangeResponse = await client.send(
            new GetObjectCommand({
              Bucket: config.stagingBucket,
              Key: stagingKey,
              IfMatch: etag,
              Range: `bytes=0-${MAGIC_BYTE_LIMIT - 1}`,
            }),
          );
        } catch (error) {
          if (isPreconditionFailedError(error)) {
            throw new Error('Upload changed during verification');
          }
          if (isNotFoundError(error)) {
            throw new Error('Uploaded image not found. Please retry.');
          }
          if (isInvalidRangeError(error)) {
            throw new Error('Select a nonempty image');
          }
          throw new Error('Could not verify uploaded image. Please retry.');
        }

        if (rangeResponse.ETag && normalizeEtag(rangeResponse.ETag) !== etag) {
          throw new Error('Upload changed during verification');
        }
        const rangeTotal = parseContentRangeTotal(rangeResponse.ContentRange);
        if (rangeTotal !== null && rangeTotal !== receipt.size) {
          throw new Error('Uploaded image size does not match');
        }

        const prefix = await readBoundedPrefix(rangeResponse.Body, MAGIC_BYTE_LIMIT);
        const detected = detectImageContentType(prefix);
        if (!detected || detected !== receipt.contentType) {
          throw new Error('Uploaded file bytes do not match an accepted JPEG, PNG or WebP image');
        }

        if (receipt.expiresAt <= Date.now()) {
          throw new Error('Upload expired. Select the image again.');
        }

        await ctx.runMutation(internal.catalog.propertyMedia.pin, {
          receiptId: receipt._id,
          owner,
          etag,
        });
      }

      try {
        await copyValidatedObject(client, config, stagingKey, publicKey, etag, receipt);
      } catch (error) {
        if (isNotFoundError(error) || isPreconditionFailedError(error)) {
          const reconciled = await headObjectOrNull(client, config.publicBucket, publicKey);
          if (reconciled) {
            if (!destinationMatchesReceipt(reconciled, receipt, etag)) {
              throw new Error('Published image does not match this upload');
            }
            const completedUrl: string = await ctx.runMutation(
              internal.catalog.propertyMedia.complete,
              { receiptId: receipt._id, owner, etag, url: publicUrl },
            );
            return completedUrl;
          }
          if (isPreconditionFailedError(error)) {
            throw new Error('Upload changed during verification');
          }
          throw new Error(
            receipt.expiresAt <= Date.now()
              ? 'Upload expired. Select the image again.'
              : 'Uploaded image not found. Please retry.',
          );
        }
        throw new Error('Could not publish uploaded image. Please retry.');
      }

      const completedUrl: string = await ctx.runMutation(internal.catalog.propertyMedia.complete, {
        receiptId: receipt._id,
        owner,
        etag,
        url: publicUrl,
      });
      return completedUrl;
    } finally {
      client.destroy();
    }
  },
});
