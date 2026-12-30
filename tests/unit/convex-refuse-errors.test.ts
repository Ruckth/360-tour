// @vitest-environment edge-runtime

import { ConvexHttpClient } from 'convex/browser';
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { describe, expect, it, vi } from 'vitest';
import { api } from 'convex/_generated/api';
import { asAdmin, createHarness } from 'convex/testing/harness';
import { refuse } from 'convex/shared/refuse';
import { readRefusalMessage, errorText } from '@/shared/format/errors';

function caught(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('expected a refusal');
}

describe('refuse()', () => {
  it('throws a ConvexError whose data carries the code and sentence', () => {
    const error = caught(() => refuse('not_found', 'Booking not found', { bookingRef: 'B-1' }));
    expect(error).toBeInstanceOf(ConvexError);
    expect((error as ConvexError<Record<string, string>>).data).toEqual({ code: 'not_found', message: 'Booking not found', bookingRef: 'B-1' });
    // Existing `error.message` comparisons and logs keep reading the sentence.
    expect((error as Error).message).toBe('Booking not found');
  });

  it('never lets extra data replace the code or sentence', () => {
    const error = caught(() => refuse('refused', 'Pick fewer villas', { code: 'other', message: 'other' }));
    expect((error as ConvexError<Record<string, string>>).data).toEqual({ code: 'refused', message: 'Pick fewer villas' });
  });

  it('reads refusal sentences and ignores everything else', () => {
    expect(readRefusalMessage(new ConvexError({ code: 'refused', message: 'Try again' }))).toBe('Try again');
    expect(readRefusalMessage(new ConvexError('Plain refusal'))).toBe('Plain refusal');
    expect(readRefusalMessage(new ConvexError({ code: 'UNKNOWN' }))).toBeUndefined();
    expect(readRefusalMessage(new Error('Server Error'))).toBeUndefined();
    expect(readRefusalMessage(null)).toBeUndefined();
  });
});

describe('refusals from real endpoints', () => {
  it('reach callers with their code and sentence', async () => {
    const t = createHarness(convexTest);
    await expect(t.mutation(api.catalog.adminProperties.create, { name: 'Villa' })).rejects.toMatchObject({
      data: { code: 'not_authenticated', message: 'Not authenticated' },
    });
    const admin = await asAdmin(t);
    await expect(admin.mutation(api.catalog.adminProperties.create, { name: '  ' })).rejects.toMatchObject({
      data: { code: 'refused', message: 'Name is required' },
    });
  });
});

describe('errorText()', () => {
  it('shows a refusal sentence that production does not redact', async () => {
    const errorData = { code: 'refused', message: 'Name is required' };
    const transport = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      status: 'error', errorMessage: '[Request ID: request-123] Server Error', errorData,
    }), { status: 560, headers: { 'Content-Type': 'application/json' } }));
    const client = new ConvexHttpClient('https://audit.convex.cloud', { fetch: transport, logger: false });
    const failure: unknown = await client.mutation(api.catalog.adminProperties.create, { name: '' }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ConvexError);
    expect(errorText(failure, 'Could not save')).toBe('Name is required');
  });

  it('reads ConvexError data as an object or a string', () => {
    expect(errorText(new ConvexError({ code: 'refused', message: 'Pick fewer villas' }), 'fallback')).toBe('Pick fewer villas');
    expect(errorText(new ConvexError('Plain refusal'), 'fallback')).toBe('Plain refusal');
    expect(errorText(new ConvexError({ code: 'UNKNOWN' }), 'fallback')).toBe('fallback');
  });

  it('falls back for redacted server errors and non-errors', () => {
    expect(errorText(new Error('[CONVEX M(catalog/adminProperties:create)] [Request ID: 1] Server Error\n  Called by client'), 'fallback')).toBe('fallback');
    expect(errorText(new Error('Server Error'), 'fallback')).toBe('fallback');
    expect(errorText(new Error(''), 'fallback')).toBe('fallback');
    expect(errorText('nope', 'fallback')).toBe('fallback');
  });

  it('keeps legacy development text and plain client errors readable', () => {
    expect(errorText(new Error('[CONVEX M(x)] Uncaught Error: Dates taken\n  at handler'), 'fallback')).toBe('Dates taken');
    expect(errorText(new Error('Choose a smaller image'), 'fallback')).toBe('Choose a smaller image');
  });

  it('never shows what a browser or a broken page wrote', () => {
    for (const raw of [new TypeError('Failed to fetch'), new Error('Load failed'), new TypeError("undefined is not an object (evaluating 'a.b')"),
      new Error('[CONVEX Q(commerce/purchasing:order)] [Request ID: 1] Server Error\n  Called by client'), new Error('InvalidCursor: Reopen the approvals queue.'),
      new Error('error loading dynamically imported module')]) expect(errorText(raw, 'This page didn’t open. Go back.')).toBe('This page didn’t open. Go back.');
  });

  it('gives a sentence that only says what went wrong a next step, once', () => {
    expect(errorText(new Error('Server Error'), 'Could not save.')).toBe('Could not save. Try again.');
    expect(errorText(null, 'Couldn’t open checkout for this stay.')).toBe('Couldn’t open checkout for this stay. Try again.');
    expect(errorText(null, 'Unable to send reply')).toBe('Unable to send reply. Try again.');
    for (const complete of ['Couldn’t save. Check the connection and try again.', 'Couldn’t add the fee. Review existing fee orders before retrying.', 'the link didn’t save.', '', 'Диск полон.'])
      expect(errorText(null, complete)).toBe(complete);
    expect(errorText(new ConvexError({ code: 'refused', message: 'Could not find that villa.' }), 'Could not save.')).toBe('Could not find that villa.');
  });
});
