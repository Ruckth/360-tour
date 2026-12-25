/** Who may open or add one file, checked against stored data. Every view, list and write of files uses these. */
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { customerFeatureOn, type CustomerActor } from '../../auth/model';
import { addFileNeeds, fileSensitivity, seeFileNeeds, type FileKindName, type FileSensitivity } from '../../shared/customerFiles';
import { refuse } from '../../shared/refuse';
import { healthConsent } from './gate';

/** One answer for "no such file", "not yours", "binned" and "withdrawn", so a refusal tells nothing. */
export function refuseFile(): never {
  refuse('file_unavailable', 'This file isn\'t open to you.');
}

/** The consent that counts for health files now, or null (also while health records are switched off). */
export async function fileConsent(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]): Promise<Doc<'healthConsents'> | null> {
  return customerFeatureOn('health') ? healthConsent(ctx, customerIds) : null;
}

export const isHealthFile = (file: { kind: FileKindName; sensitivity: FileSensitivity }) => fileSensitivity(file.kind, file.sensitivity) === 'health';

/** The switches for this file, and the customer's agreement for a health one. Says nothing about the bin. */
export function canSeeFile(actor: CustomerActor, file: { kind: FileKindName; sensitivity: FileSensitivity }, consented: boolean): boolean {
  return seeFileNeeds(file.kind, file.sensitivity).every(key => actor.permissions.includes(key)) && (!isHealthFile(file) || consented);
}

export function canAddFile(actor: CustomerActor, file: { kind: FileKindName; sensitivity: FileSensitivity }, consented: boolean): boolean {
  return addFileNeeds(file.kind, file.sensitivity).every(key => actor.permissions.includes(key)) && (!isHealthFile(file) || consented);
}

/**
 * Every table and field that holds a file's id, and how a person reads it. A new one belongs here: a test
 * walks the schema and fails without it. (Upload tickets only remember what they made.)
 */
export const FILE_USES = {
  'healthResults.fileId': 'a health result',
  'visitFormAnswers.signatureFileId': 'a signed form',
  'healthConsents.signatureFileId': 'a consent',
} as const;

const RESULT_NAME = { vitals: 'vital signs', scan: 'body scan', lab: 'blood test' } as const;

/**
 * What a file is used by, or null. A used file is never deleted, purged, retyped or moved to another
 * customer: the record is corrected first. A health result that was replaced no longer counts (records are
 * append only, so there would be no way out); signed forms and consents always do, they are evidence.
 * `everUsed` counts the replaced ones too.
 */
export async function fileUse(ctx: QueryCtx, fileId: Id<'customerFiles'>, { everUsed = false } = {}): Promise<string | null> {
  const results = await ctx.db.query('healthResults').withIndex('by_fileId', q => q.eq('fileId', fileId)).take(50);
  for (const row of results) {
    if (everUsed || !await ctx.db.query('healthResults').withIndex('by_replaces', q => q.eq('replaces', row._id)).first()) {
      // Which record to correct.
      return `${FILE_USES['healthResults.fileId']} (${RESULT_NAME[row.kind]} of ${row.date})`;
    }
  }
  if (await ctx.db.query('visitFormAnswers').withIndex('by_signatureFileId', q => q.eq('signatureFileId', fileId)).first()) return FILE_USES['visitFormAnswers.signatureFileId'];
  if (await ctx.db.query('healthConsents').withIndex('by_signatureFileId', q => q.eq('signatureFileId', fileId)).first()) return FILE_USES['healthConsents.signatureFileId'];
  return null;
}

/** Deletes stored bytes no file row owns. A drawn copy shares its picture's bytes, so both kinds of owner count. */
export async function dropUnownedBytes(ctx: MutationCtx, id: Id<'_storage'>) {
  if (await ctx.db.query('customerFiles').withIndex('by_storageId', q => q.eq('storageId', id)).first()) return;
  if (await ctx.db.query('customerFiles').withIndex('by_thumbStorageId', q => q.eq('thumbStorageId', id)).first()) return;
  if (await ctx.db.system.get(id)) await ctx.storage.delete(id);
}

/** A signature made for a new form was uploaded this recently. */
const NEW_SIGNATURE_MS = 3_600_000;

/**
 * For another part that stores a file's id (a signature, a lab paper): the file is this customer's, of this
 * kind and not in the bin. Never trust an id from the browser without it. `customerIds` from
 * requireCustomerSubject or requireVisitSubject.
 *
 * It does NOT check two things the caller must: the customer's agreement for a health paper (healthConsent,
 * it may have been withdrawn since the upload), and, without `purpose: 'new-signature'`, that a signature is
 * not an earlier one picked up again. Pass that for every new form or consent: it takes only a signature
 * uploaded within the hour that no record uses.
 */
export async function requireAttachedFile(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], fileId: Id<'customerFiles'>, kinds: readonly FileKindName[],
  options: { purpose?: 'new-signature' } = {}): Promise<Doc<'customerFiles'>> {
  const file = await ctx.db.get(fileId);
  if (!file || file.deletedAt !== undefined || !customerIds.includes(file.customerId) || !kinds.includes(file.kind)) refuseFile();
  if (options.purpose === 'new-signature'
    && (file.kind !== 'signature' || file.uploadedAt < Date.now() - NEW_SIGNATURE_MS || await fileUse(ctx, fileId, { everUsed: true }))) refuseFile();
  return file;
}
