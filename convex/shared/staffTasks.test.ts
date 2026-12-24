import { describe, expect, it } from 'vitest';
import { UNDO_CHAIN_MAX, shownStatus, undoChainState, undoEligibility, type StaffTaskStatus } from './staffTasks';

// The undo chain: A ← B (undo of A) ← C (redo: undo of B) ← D (undo of C). A confirmed undo marks only its own target.

const NOW = Date.UTC(2026, 11, 20, 5);
const ran = (id: string) => ({ _id: id, status: 'confirmed' as StaffTaskStatus });
/** A confirmed change, as the shared rules read it, with `undoneBy` set when something undid it. */
const confirmed = (undoneBy?: string) => ({ status: 'confirmed' as const, expiresAt: NOW + 60_000, resolvedAt: NOW - 60_000, undo: {}, ...(undoneBy ? { undoneBy } : {}) });

describe('undoChainState', () => {
  it('a forward change nobody undid: no role, no link, its effect in place', () => {
    expect(undoChainState(0, [])).toEqual({ role: null, latest: null, inPlace: true });
  });

  it('follows A through undo, redo and an undo of the redo, naming the newest link and its role', () => {
    expect(undoChainState(0, [ran('B')])).toEqual({ role: null, latest: { changeId: 'B', role: 'undo' }, inPlace: false });
    expect(undoChainState(0, [ran('B'), ran('C')])).toEqual({ role: null, latest: { changeId: 'C', role: 'redo' }, inPlace: true });
    expect(undoChainState(0, [ran('B'), ran('C'), ran('D')])).toEqual({ role: null, latest: { changeId: 'D', role: 'undo' }, inPlace: false });
  });

  it('roles count from the forward change: B is an undo whose newest link is a redo, C a redo, D an undo', () => {
    // B after C: undone, and its link is the redo.
    expect(undoChainState(1, [ran('C')])).toEqual({ role: 'undo', latest: { changeId: 'C', role: 'redo' }, inPlace: false });
    // B after D: its effect (A taken off) is in place again, put back by an undo.
    expect(undoChainState(1, [ran('C'), ran('D')])).toEqual({ role: 'undo', latest: { changeId: 'D', role: 'undo' }, inPlace: true });
    expect(undoChainState(2, [])).toEqual({ role: 'redo', latest: null, inPlace: true });
    expect(undoChainState(2, [ran('D')])).toEqual({ role: 'redo', latest: { changeId: 'D', role: 'undo' }, inPlace: false });
    expect(undoChainState(3, [])).toEqual({ role: 'undo', latest: null, inPlace: true });
  });

  it('counts a link only if it ran, ending the chain at the first that did not', () => {
    expect(undoChainState(0, [{ _id: 'B', status: 'running' }])).toEqual({ role: null, latest: null, inPlace: true });
    expect(undoChainState(0, [ran('B'), { _id: 'C', status: 'failed' }, ran('D')])).toEqual({ role: null, latest: { changeId: 'B', role: 'undo' }, inPlace: false });
  });

  it('reads up to UNDO_CHAIN_MAX links whole, and a longer chain only within its first link that did not run', () => {
    const links = Array.from({ length: UNDO_CHAIN_MAX + 3 }, (_, index) => ran(`L${index + 1}`));
    expect(undoChainState(0, links.slice(0, UNDO_CHAIN_MAX))).toEqual({ role: null, latest: { changeId: `L${UNDO_CHAIN_MAX}`, role: 'redo' }, inPlace: true });
    expect(undoChainState(UNDO_CHAIN_MAX, [])).toEqual({ role: 'redo', latest: null, inPlace: true });
    // A link that did not run ends the chain before the cap, so what follows it is never needed.
    const ended = links.map((link, index) => (index === 4 ? { ...link, status: 'failed' as StaffTaskStatus } : link));
    expect(undoChainState(0, ended)).toEqual({ role: null, latest: { changeId: 'L4', role: 'redo' }, inPlace: true });
  });

  it('past the cap claims nothing it did not read: no newest link, never put back, never a redo', () => {
    // 23 links ran: parity would say "undone", 22 "put back"; neither is known, so both read as undone by the direct undo.
    for (const length of [UNDO_CHAIN_MAX + 1, UNDO_CHAIN_MAX + 2, UNDO_CHAIN_MAX + 3]) {
      const links = Array.from({ length }, (_, index) => ran(`L${index + 1}`));
      expect(undoChainState(0, links), `${length} links`).toEqual({ role: null, latest: null, inPlace: false });
      expect(shownStatus(confirmed('L1'), undoChainState(0, links), NOW)).toBe('undone');
      // An undo card deep in such a chain is an undo, never a redo.
      expect(undoChainState(1, links).role).toBe('undo');
    }
    // The way up cut off: its depth (and so its role and its links' roles) is not known.
    expect(undoChainState(UNDO_CHAIN_MAX + 1, [])).toEqual({ role: 'undo', latest: null, inPlace: true });
    expect(undoChainState(UNDO_CHAIN_MAX + 1, [ran('X'), ran('Y')])).toEqual({ role: 'undo', latest: null, inPlace: false });
    expect(shownStatus(confirmed('X'), undoChainState(UNDO_CHAIN_MAX + 1, [ran('X'), ran('Y')]), NOW)).toBe('undone');
  });
});

describe('shownStatus', () => {
  it('reads "put_back" only for an undone change whose chain put its effect back', () => {
    expect(shownStatus(confirmed(), undoChainState(0, []), NOW)).toBe('confirmed');
    expect(shownStatus(confirmed('B'), undoChainState(0, [ran('B')]), NOW)).toBe('undone');
    expect(shownStatus(confirmed('B'), undoChainState(0, [ran('B'), ran('C')]), NOW)).toBe('put_back');
    expect(shownStatus(confirmed('B'), undoChainState(0, [ran('B'), ran('C'), ran('D')]), NOW)).toBe('undone');
  });

  it('falls back to the stored rule without a chain, or with a chain whose links never loaded', () => {
    expect(shownStatus(confirmed('B'), null, NOW)).toBe('undone');
    expect(shownStatus(confirmed('B'), undoChainState(0, []), NOW)).toBe('undone');
    // Other statuses are untouched by the chain.
    expect(shownStatus({ status: 'pending', expiresAt: NOW - 1 }, undoChainState(0, [ran('B'), ran('C')]), NOW)).toBe('expired');
  });

  it('leaves the undo rule as it was: a put-back change is undone the newest-change way', () => {
    const putBack = confirmed('B');
    expect(shownStatus(putBack, undoChainState(0, [ran('B'), ran('C')]), NOW)).toBe('put_back');
    expect(undoEligibility(putBack, { mine: true, isOwner: true }, NOW)).toEqual({ ok: false, reason: 'already_undone' });
  });
});
