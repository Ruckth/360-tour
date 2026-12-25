/**
 * Limits and the access rule of a customer's photos and files, read by the server and the page. Both
 * directions go through the site's own /api/customer-file, whose host accepts bodies up to about 4.5 MB.
 */
import type { CustomerPermission } from './customerPermissions';

export const MAX_FILE_BYTES = 4_000_000;
export const MAX_THUMB_BYTES = 200_000;
/** Longest side of a stored picture. The device shrinks larger ones before sending. */
export const MAX_IMAGE_SIDE = 4096;
export const FILE_NAME_MAX = 120;
/** A file in the bin can be put back for this long; then the clean-up removes it for good. */
export const BIN_DAYS = 30;
export const TICKET_MINUTES = 10;

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const PDF_TYPE = 'application/pdf';

export type FileKindName = 'photo' | 'scan' | 'lab' | 'document' | 'signature';
export type FileSensitivity = 'plain' | 'care' | 'health';

/** What the file is about decides how private it is, whatever the caller said. */
export function fileSensitivity(kind: FileKindName, asked: FileSensitivity): FileSensitivity {
  if (kind === 'scan' || kind === 'lab') return 'health';
  if (kind === 'signature') return 'plain';
  return asked;
}

const SEE: Record<FileKindName, CustomerPermission> = { photo: 'photoSee', scan: 'healthSee', lab: 'healthSee', document: 'forms', signature: 'forms' };
const ADD: Record<FileKindName, CustomerPermission> = { photo: 'photoAdd', scan: 'healthAdd', lab: 'healthAdd', document: 'forms', signature: 'forms' };

/** Every switch needed to open a file. A health file also needs the customer's agreement (and the health switch). */
export function seeFileNeeds(kind: FileKindName, sensitivity: FileSensitivity): CustomerPermission[] {
  const level = fileSensitivity(kind, sensitivity);
  return [...new Set<CustomerPermission>([SEE[kind], ...(level === 'care' ? ['care' as const] : []), ...(level === 'health' ? ['healthSee' as const] : [])])];
}

/** Every switch needed to add one. Taking a photo does not open older ones: adding and seeing are separate. */
export function addFileNeeds(kind: FileKindName, sensitivity: FileSensitivity): CustomerPermission[] {
  const level = fileSensitivity(kind, sensitivity);
  return [...new Set<CustomerPermission>([ADD[kind], ...(level === 'care' ? ['care' as const] : []), ...(level === 'health' ? ['healthAdd' as const] : [])])];
}

/** PDFs are papers. A photo or a signature is always a picture. */
export function allowedTypes(kind: FileKindName): readonly string[] {
  return kind === 'photo' || kind === 'signature' ? IMAGE_TYPES : [...IMAGE_TYPES, PDF_TYPE];
}
