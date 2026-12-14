// @vitest-environment happy-dom
import { ConvexError } from 'convex/values';
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SaveStatus,
  useSaveStatus,
  type SaveOperationOptions,
  type SaveStatusProps,
  type UseSaveStatusOptions,
} from '@/components/ui/save-status';

interface SaveHandle {
  run: (fn: () => void | Promise<void>, options?: SaveOperationOptions) => Promise<boolean>;
  undo: () => Promise<boolean>;
  retry: () => Promise<boolean>;
  reset: () => void;
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let root: Root;
let latestHandle: SaveHandle | null = null;

function Harness({
  options,
  statusOverrides,
  onHandle,
}: {
  options?: UseSaveStatusOptions;
  statusOverrides?: Partial<SaveStatusProps>;
  onHandle: (handle: SaveHandle) => void;
}) {
  const status = useSaveStatus(options);
  const { run, undo, retry, reset } = status;
  useEffect(() => {
    onHandle({ run, undo, retry, reset });
  }, [onHandle, run, undo, retry, reset]);
  return createElement(SaveStatus, { ...status.props, ...statusOverrides });
}

const renderHarness = (
  options?: UseSaveStatusOptions,
  statusOverrides?: Partial<SaveStatusProps>,
) =>
  act(async () =>
    root.render(
      createElement(Harness, {
        options,
        statusOverrides,
        onHandle: (handle) => {
          latestHandle = handle;
        },
      }),
    ),
  );

const statusRegion = () => document.querySelector<HTMLElement>('[role="status"]')!;
const undoButton = () => document.querySelector<HTMLButtonElement>('button[aria-label^="Undo"]');
const retryButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (btn) => btn.textContent?.trim() === 'Retry',
  ) ?? null;

function stubMatchMedia(reducedMotion: boolean) {
  const matchMedia = vi.fn((query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)' ? reducedMotion : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  vi.stubGlobal('matchMedia', matchMedia);
  return matchMedia;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubMatchMedia(false);
  latestHandle = null;
  root = createRoot(document.body.appendChild(document.createElement('div')));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SaveStatus and useSaveStatus', () => {
  it('renders idle, saving, saved with Undo countdown and sr-only hint, and settles after 5 seconds', async () => {
    vi.useFakeTimers();
    await renderHarness();

    const region = statusRegion();
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.getAttribute('tabindex')).toBe('-1');
    expect(region.getAttribute('data-save-state')).toBe('idle');
    expect(region.textContent).toBe('All changes saved');
    expect(undoButton()).toBeNull();

    const saveDeferred = deferred();
    let runPromise!: Promise<boolean>;
    await act(async () => {
      runPromise = latestHandle!.run(() => saveDeferred.promise, {
        what: 'price',
        undo: vi.fn(),
      });
    });

    // Same persistent status region node stays mounted across transitions.
    expect(statusRegion()).toBe(region);
    expect(region.getAttribute('data-save-state')).toBe('saving');
    expect(region.textContent).toBe('Saving…');

    await act(async () => {
      saveDeferred.resolve();
      await runPromise;
    });

    expect(statusRegion()).toBe(region);
    expect(region.getAttribute('data-save-state')).toBe('saved');
    expect(region.textContent).toBe('Saved · Undo available');
    const undo = undoButton();
    expect(undo).not.toBeNull();
    expect(undo!.getAttribute('aria-label')).toBe('Undo price');
    expect(undo!.querySelector('svg[viewBox="0 0 20 20"]')).not.toBeNull();

    // Still saved just before 5 seconds elapse.
    await act(async () => {
      vi.advanceTimersByTime(4999);
    });
    expect(region.getAttribute('data-save-state')).toBe('saved');
    expect(undoButton()).not.toBeNull();

    // Settles at 5 seconds.
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(statusRegion()).toBe(region);
    expect(region.getAttribute('data-save-state')).toBe('settled');
    expect(region.textContent).toBe('Saved · in History');
    expect(undoButton()).toBeNull();
  });

  it('supports custom idleLabel and settledLabel overrides', async () => {
    vi.useFakeTimers();
    await renderHarness(
      { undoWindowMs: 2000 },
      { idleLabel: 'Up to date', settledLabel: 'Recorded in audit log' },
    );

    expect(statusRegion().textContent).toBe('Up to date');
    await act(async () => {
      await latestHandle!.run(async () => {}, { undo: vi.fn() });
    });
    expect(undoButton()!.getAttribute('aria-label')).toBe('Undo');

    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(statusRegion().textContent).toBe('Recorded in audit log');
  });

  it('shows ConvexError refusal message cleanly instead of raw JSON, and redacts raw Convex server errors', async () => {
    await renderHarness();
    await act(async () => {
      await latestHandle!.run(
        async () => {
          throw new ConvexError({ code: 'PRICE_TOO_HIGH', message: 'Price too high' });
        },
        { what: 'price', key: 'price' },
      );
    });

    expect(statusRegion().getAttribute('data-save-state')).toBe('error');
    expect(statusRegion().textContent).toBe('Not saved · Price too high');

    await act(async () => {
      await latestHandle!.run(
        async () => {
          throw new Error('[CONVEX M(services:update)] [Request ID: abc] Server Error');
        },
        { what: 'price', key: 'price' },
      );
    });
    expect(statusRegion().textContent).toBe("Not saved · Couldn't save. Try again.");
  });

  it('surfaces an older save failure for a different field key after a newer save succeeds', async () => {
    vi.useFakeTimers();
    const priceSave = deferred();
    const nameSave = deferred();
    const retryPrice = vi.fn();

    await renderHarness();

    let priceAttempts = 0;
    let pricePromise!: Promise<boolean>;
    let namePromise!: Promise<boolean>;

    await act(async () => {
      pricePromise = latestHandle!.run(
        async () => {
          priceAttempts += 1;
          if (priceAttempts === 1) return priceSave.promise;
          retryPrice();
        },
        { what: 'price', key: 'price', undo: vi.fn() },
      );
    });
    await act(async () => {
      namePromise = latestHandle!.run(() => nameSave.promise, {
        what: 'name',
        key: 'name',
        undo: vi.fn(),
      });
    });

    // Name finishes first -> saved.
    await act(async () => {
      nameSave.resolve();
      expect(await namePromise).toBe(true);
    });
    expect(statusRegion().getAttribute('data-save-state')).toBe('saved');

    // Earlier price save fails -> must surface as error with Retry, not be silently dropped.
    await act(async () => {
      priceSave.reject(new ConvexError({ code: 'INVALID_PRICE', message: 'Price must be positive' }));
      expect(await pricePromise).toBe(false);
    });
    expect(statusRegion().getAttribute('data-save-state')).toBe('error');
    expect(statusRegion().textContent).toContain('Price must be positive');
    expect(retryButton()).not.toBeNull();

    // Name's old 5s timer must NOT clobber the error.
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(statusRegion().getAttribute('data-save-state')).toBe('error');

    // Retry re-runs the failed price save.
    await act(async () => {
      retryButton()!.click();
      await Promise.resolve();
    });
    expect(retryPrice).toHaveBeenCalledOnce();
    expect(statusRegion().getAttribute('data-save-state')).toBe('saved');
  });

  it('suppresses an older failure when a newer save replaces the same key', async () => {
    const first = deferred();
    const second = deferred();

    await renderHarness();

    let firstPromise!: Promise<boolean>;
    let secondPromise!: Promise<boolean>;
    await act(async () => {
      firstPromise = latestHandle!.run(() => first.promise, { what: 'price', key: 'price', undo: vi.fn() });
    });
    await act(async () => {
      secondPromise = latestHandle!.run(() => second.promise, { what: 'price', key: 'price', undo: vi.fn() });
    });

    await act(async () => {
      second.resolve();
      expect(await secondPromise).toBe(true);
    });
    await act(async () => {
      first.reject(new Error('Superseded price error'));
      expect(await firstPromise).toBe(false);
    });

    expect(statusRegion().getAttribute('data-save-state')).toBe('saved');
    expect(undoButton()!.getAttribute('aria-label')).toBe('Undo price');
  });

  it('pauses the Undo countdown on hover/focus and moves focus to status when Undo unmounts while focused', async () => {
    vi.useFakeTimers();
    const undoSpy = vi.fn();
    await renderHarness();

    await act(async () => {
      await latestHandle!.run(async () => {}, { what: 'price', undo: undoSpy });
    });

    // Elapse 2s, then focus Undo -> timer pauses.
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    const btn = undoButton()!;
    await act(async () => {
      btn.focus();
    });
    expect(document.activeElement).toBe(btn);

    // Even after 10s while focused, Undo stays available.
    await act(async () => {
      vi.advanceTimersByTime(10000);
    });
    expect(statusRegion().getAttribute('data-save-state')).toBe('saved');
    expect(undoButton()).not.toBeNull();

    // Blur resumes the remaining ~3s.
    await act(async () => {
      btn.blur();
    });
    await act(async () => {
      vi.advanceTimersByTime(2999);
    });
    expect(statusRegion().getAttribute('data-save-state')).toBe('saved');

    // Focus again and activate Undo -> focus moves cleanly to the status region instead of dropping to body.
    await act(async () => {
      undoButton()!.focus();
      undoButton()!.click();
    });
    expect(undoSpy).toHaveBeenCalledOnce();
    expect(statusRegion().getAttribute('data-save-state')).toBe('undone');
    expect(document.activeElement).toBe(statusRegion());
  });

  it('shows Undoing… during async undo, ignores double-clicks, and handles failure with retry', async () => {
    vi.useFakeTimers();
    const undoDeferred = deferred();
    let attempts = 0;
    const asyncUndo = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        await undoDeferred.promise;
        throw new Error('Network unavailable');
      }
    });

    await renderHarness();
    await act(async () => {
      await latestHandle!.run(async () => {}, { what: 'name', undo: asyncUndo });
    });

    // Click Undo, then call undo() again while in-flight: must only run once and show Undoing….
    await act(async () => {
      undoButton()!.click();
    });
    expect(statusRegion().getAttribute('data-save-state')).toBe('undoing');
    expect(statusRegion().textContent).toBe('Undoing…');

    await act(async () => {
      expect(await latestHandle!.undo()).toBe(false);
    });
    expect(asyncUndo).toHaveBeenCalledTimes(1);

    await act(async () => {
      undoDeferred.resolve();
      await Promise.resolve();
    });
    expect(statusRegion().getAttribute('data-save-state')).toBe('error');
    expect(statusRegion().textContent).toContain('Network unavailable');

    // Clicking Retry retries the failed undo operation.
    await act(async () => {
      retryButton()!.click();
      await Promise.resolve();
    });
    expect(asyncUndo).toHaveBeenCalledTimes(2);
    expect(statusRegion().getAttribute('data-save-state')).toBe('undone');
  });

  it('treats undo() after the timer expires as a no-op and ignores completions after unmount', async () => {
    vi.useFakeTimers();
    const undoSpy = vi.fn();
    await renderHarness();

    await act(async () => {
      await latestHandle!.run(async () => {}, { what: 'category', undo: undoSpy });
    });
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(statusRegion().getAttribute('data-save-state')).toBe('settled');

    await act(async () => {
      expect(await latestHandle!.undo()).toBe(false);
    });
    expect(undoSpy).not.toHaveBeenCalled();

    // Unmount while a save is in flight: resolving afterwards must not throw or warn.
    const inFlight = deferred();
    const handle = latestHandle!;
    let pending!: Promise<boolean>;
    await act(async () => {
      pending = handle.run(() => inFlight.promise, { what: 'late' });
    });
    await act(async () => root.unmount());
    inFlight.resolve();
    expect(await pending).toBe(false);
  });

  it('starts no save after unmount: run() returns false without calling it', async () => {
    await renderHarness();
    const handle = latestHandle!;
    await act(async () => root.unmount());
    const saveFn = vi.fn();
    expect(await handle.run(saveFn, { what: 'late' })).toBe(false);
    expect(saveFn).not.toHaveBeenCalled();
  });

  it('respects prefers-reduced-motion by skipping rAF ring animation while still settling after 5s', async () => {
    vi.useFakeTimers();
    stubMatchMedia(true);
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');

    await renderHarness();
    await act(async () => {
      await latestHandle!.run(async () => {}, { what: 'category', undo: vi.fn() });
    });

    expect(rafSpy).not.toHaveBeenCalled();
    const ring = document.querySelector<SVGCircleElement>('[data-countdown-ring="true"]')!;
    expect(ring).not.toBeNull();
    expect(ring.style.strokeDashoffset).toBe('0');

    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(statusRegion().getAttribute('data-save-state')).toBe('settled');
  });

  it('does not restart the SVG countdown ring when an inline onUndo callback changes across renders', async () => {
    vi.useFakeTimers();
    stubMatchMedia(false);
    const callbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      callbacks.push(cb);
      return callbacks.length;
    });

    await act(async () => {
      root.render(createElement(SaveStatus, { state: 'saved', saveId: 1, onUndo: () => {} }));
    });
    const initialCalls = rafSpy.mock.calls.length;
    expect(initialCalls).toBe(1);

    // Re-render with a fresh inline onUndo function reference (same saveId): ring must not restart.
    await act(async () => {
      root.render(createElement(SaveStatus, { state: 'saved', saveId: 1, onUndo: () => {} }));
    });
    expect(rafSpy.mock.calls.length).toBe(initialCalls);

    const ring = document.querySelector<SVGCircleElement>('[data-countdown-ring="true"]')!;
    const startNow = performance.now();
    callbacks[0]?.(startNow + 2500);
    expect(Number(ring.style.strokeDashoffset)).toBeCloseTo(50.27 * 0.5, 1);
  });
});
