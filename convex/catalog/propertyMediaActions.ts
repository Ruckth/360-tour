'use node';

import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { adminAction, internalAction } from '../auth/model';
import { uploadProblem } from '../shared/imageUploads';
import { allowedImageUrl, propertyMediaHost } from '../shared/imageUrls';
import { refuse } from '../shared/refuse';
import { readEnv, type EnvName } from '../lib/env';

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

function requiredEnv(name: EnvName): string {
  const value = readEnv(name)?.trim();
  if (!value) throw new Error(`Missing required R2 configuration: ${name}`); // invariant-only: configuration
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
    throw new Error('R2_ENDPOINT must be a valid URL'); // invariant-only: configuration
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
    throw new Error('R2_ENDPOINT must be an HTTPS origin without credentials or query parameters'); // invariant-only: configuration
  }

  if (stagingBucket === publicBucket) {
    throw new Error('R2 staging and public buckets must be distinct'); // invariant-only: configuration
  }

  let parsedPublicBase: URL;
  try {
    parsedPublicBase = new URL(publicBaseUrl);
  } catch {
    throw new Error('R2_PUBLIC_BASE_URL must be an allowed HTTPS media origin'); // invariant-only: configuration
  }
  const expectedHost = propertyMediaHost(publicBaseUrl);
  if (
    parsedPublicBase.origin !== publicBaseUrl ||
    parsedPublicBase.protocol !== 'https:' ||
    parsedPublicBase.hostname !== expectedHost ||
    !allowedImageUrl(`${publicBaseUrl}/probe.jpg`, expectedHost)
  ) {
    throw new Error('R2_PUBLIC_BASE_URL must be an allowed HTTPS media origin'); // invariant-only: configuration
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
    throw new Error(`Invalid ${label}`); // invariant-only: configuration
  }
  return value;
}

function extensionForContentType(contentType: string): (typeof MEDIA_EXTENSIONS)[SupportedImageType] {
  if (Object.prototype.hasOwnProperty.call(MEDIA_EXTENSIONS, contentType)) {
    return MEDIA_EXTENSIONS[contentType as SupportedImageType];
  }
  refuse('refused', 'Images must be JPEG, PNG or WebP');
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
    throw new Error('Published media URL is not allowed'); // invariant-only: configuration
  }
  return url;
}

export function detectImageContentType(bytes: Uint8Array): SupportedImageType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  const header = String.fromCharCode(...bytes.subarray(0, 16));
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP' &&
      ['VP8 ', 'VP8L', 'VP8X'].includes(header.slice(12, 16))) return 'image/webp';
  return null;
}

export function assertSignedPutUrl(uploadUrl: string): void {
  const parsed = new URL(uploadUrl);
  if (parsed.searchParams.get('X-Amz-Algorithm') !== 'AWS4-HMAC-SHA256') {
    throw new Error('Upload signing produced an invalid signature algorithm'); // invariant-only: configuration
  }
  const signedHeaders = (parsed.searchParams.get('X-Amz-SignedHeaders') ?? '')
    .split(';')
    .filter(Boolean);
  if (
    signedHeaders.length !== REQUIRED_SIGNED_HEADERS.length ||
    REQUIRED_SIGNED_HEADERS.some((header, index) => signedHeaders[index] !== header)
  ) {
    throw new Error('Upload signing did not bind the required HTTP headers'); // invariant-only: configuration
  }
  for (const key of parsed.searchParams.keys()) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_SIGNED_QUERY_PARAMS.has(lower) || lower.startsWith('x-amz-checksum-')) {
      throw new Error('Upload signing included unsupported query parameters'); // invariant-only: configuration
    }
  }
}

function normalizeContentType(raw: string | undefined): string {
  return raw?.trim().toLowerCase() ?? '';
}

function normalizeEtag(raw: string | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.startsWith('W/') || trimmed.startsWith('w/')) {
    throw new Error('Upload verification failed: missing object version'); // invariant-only: provider data
  }
  const unquoted =
    trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2
      ? trimmed.slice(1, -1)
      : trimmed;
  if (!unquoted || /["\r\n]/.test(unquoted)) {
    throw new Error('Upload verification failed: invalid object version'); // invariant-only: provider data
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
    throw new Error('Could not verify uploaded image. Please retry.'); // invariant-only: transient: the client retries plain errors once
  }
}

function formatCopySource(bucket: string, key: string): string {
  const encodedKey = key.split('/').map(encodeURIComponent).join('/');
  return `${encodeURIComponent(bucket)}/${encodedKey}`;
}

async function verifyStagedImage(client: S3Client, bucket: string, stagingKey: string, receipt: MediaReceipt) {
  const stagedHead = await headObjectOrNull(client, bucket, stagingKey);
  if (!stagedHead) {
    throw new Error('Uploaded image not found. Please retry.'); // invariant-only: transient: the client retries plain errors once
  }

  if (
    typeof stagedHead.ContentLength !== 'number' ||
    !Number.isSafeInteger(stagedHead.ContentLength) ||
    stagedHead.ContentLength <= 0
  ) {
    refuse('refused', 'Select a nonempty image');
  }
  if (stagedHead.ContentLength !== receipt.size) {
    throw new ConvexError('Uploaded image size does not match');
  }
  const actualProblem = uploadProblem(
    receipt.kind,
    receipt.contentType,
    stagedHead.ContentLength,
  );
  if (actualProblem) refuse('refused', actualProblem);

  if (normalizeContentType(stagedHead.ContentType) !== receipt.contentType) {
    throw new ConvexError('Uploaded image type does not match');
  }

  const etag = normalizeEtag(stagedHead.ETag);

  let rangeResponse;
  try {
    rangeResponse = await client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: stagingKey,
        IfMatch: etag,
        Range: `bytes=0-${MAGIC_BYTE_LIMIT - 1}`,
      }),
    );
  } catch (error) {
    if (isPreconditionFailedError(error)) {
      throw new Error('Upload changed during verification'); // invariant-only: transient: the client retries plain errors once
    }
    if (isNotFoundError(error)) {
      throw new Error('Uploaded image not found. Please retry.'); // invariant-only: transient: the client retries plain errors once
    }
    if (isInvalidRangeError(error)) {
      refuse('refused', 'Select a nonempty image');
    }
    throw new Error('Could not verify uploaded image. Please retry.'); // invariant-only: transient: the client retries plain errors once
  }

  if (rangeResponse.ETag && normalizeEtag(rangeResponse.ETag) !== etag) {
    throw new Error('Upload changed during verification'); // invariant-only: transient: the client retries plain errors once
  }
  const prefixLength = Math.min(receipt.size, MAGIC_BYTE_LIMIT);
  if (rangeResponse.ContentLength !== prefixLength ||
      rangeResponse.ContentRange !== `bytes 0-${prefixLength - 1}/${receipt.size}` || !rangeResponse.Body) {
    throw new ConvexError('Uploaded image size does not match');
  }
  const prefix = await rangeResponse.Body.transformToByteArray();
  const detected = detectImageContentType(prefix);
  if (!detected || detected !== receipt.contentType) {
    throw new ConvexError('Uploaded file bytes do not match an accepted JPEG, PNG or WebP image');
  }
  return etag;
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
    if (readEnv('R2_PROPERTY_UPLOADS') !== '1') return null;

    if (!Number.isSafeInteger(args.size) || args.size <= 0) {
      refuse('refused', 'Select a nonempty image');
    }
    const problem = uploadProblem(args.kind, args.contentType, args.size);
    if (problem) refuse('refused', problem);

    const config = readR2Config();
    const owner = ctx.operationsAccess.tokenIdentifier;
    const receipt: MediaReceipt = await ctx.runMutation(internal.catalog.propertyMedia.issue, {
      propertyId: args.propertyId,
      kind: args.kind,
      contentType: args.contentType,
      size: args.size,
      owner,
    });

    const remainingMs = receipt.expiresAt - Date.now();
    if (remainingMs <= 0) {
      throw new ConvexError({ code: 'UPLOAD_EXPIRED', message: 'Upload expired. Select the image again.' });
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
    const owner = ctx.operationsAccess.tokenIdentifier;
    const receipt: MediaReceipt = await ctx.runQuery(internal.catalog.propertyMedia.read, {
      receiptId: args.receiptId,
      owner,
    });

    if (receipt.url) return receipt.url;

    if (!Number.isSafeInteger(receipt.size) || receipt.size <= 0) {
      refuse('refused', 'Select a nonempty image');
    }
    const receiptProblem = uploadProblem(receipt.kind, receipt.contentType, receipt.size);
    if (receiptProblem) refuse('refused', receiptProblem);

    const config = readR2Config();
    const { stagingKey, publicKey } = deriveMediaKeys(receipt);
    const publicUrl = publicMediaUrl(config.publicBaseUrl, publicKey);

    const client = createR2Client(config);
    try {
      let etag = receipt.etag;
      async function alreadyPublished(version: string) {
        const destination = await headObjectOrNull(client, config.publicBucket, publicKey);
        if (!destination) return false;
        if (!destinationMatchesReceipt(destination, receipt, version)) throw new Error('Published image does not match this upload'); // invariant-only: transient: the client retries plain errors once
        return true;
      }
      let published = false;
      if (etag) {
        published = await alreadyPublished(etag);
      } else {
        if (receipt.expiresAt <= Date.now()) {
          throw new ConvexError({ code: 'UPLOAD_EXPIRED', message: 'Upload expired. Select the image again.' });
        }

        etag = await verifyStagedImage(client, config.stagingBucket, stagingKey, receipt);

        if (receipt.expiresAt <= Date.now()) {
          throw new ConvexError({ code: 'UPLOAD_EXPIRED', message: 'Upload expired. Select the image again.' });
        }

        await ctx.runMutation(internal.catalog.propertyMedia.pin, {
          receiptId: receipt._id,
          owner,
          etag,
        });
      }

      if (!published) {
        try {
          await copyValidatedObject(client, config, stagingKey, publicKey, etag, receipt);
        } catch (error) {
          if (!isNotFoundError(error) && !isPreconditionFailedError(error)) {
            throw new Error('Could not publish uploaded image. Please retry.'); // invariant-only: transient: the client retries plain errors once
          }
          if (!await alreadyPublished(etag)) {
            if (isNotFoundError(error) && receipt.expiresAt <= Date.now()) {
              throw new ConvexError({ code: 'UPLOAD_EXPIRED', message: 'Upload expired. Select the image again.' });
            }
            throw new Error(isPreconditionFailedError(error) ? 'Upload changed during verification' : 'Uploaded image not found. Please retry.'); // invariant-only: transient: the client retries plain errors once
          }
        }
      }

      return await ctx.runMutation(internal.catalog.propertyMedia.complete, {
        receiptId: receipt._id,
        owner,
        etag,
        url: publicUrl,
      });
    } finally {
      client.destroy();
    }
  },
});

/** Deletes lighter copies of 360 pictures from the media store. Anything else at the given addresses stays. */
export const removeCopies = internalAction({
  args: { urls: v.array(v.string()) },
  returns: v.null(),
  handler: async (_ctx, { urls }) => {
    const config = readR2Config();
    const copy = new RegExp('^properties/[A-Za-z0-9_-]+/panorama/[A-Za-z0-9_-]+\\.(jpg|webp)$');
    const keys = urls.flatMap((url) => {
      const key = url.startsWith(`${config.publicBaseUrl}/`) ? url.slice(config.publicBaseUrl.length + 1) : '';
      return copy.test(key) ? [key] : [];
    });
    const client = createR2Client(config);
    try {
      for (const key of keys) await client.send(new DeleteObjectCommand({ Bucket: config.publicBucket, Key: key }));
    } finally {
      client.destroy();
    }
    return null;
  },
});
