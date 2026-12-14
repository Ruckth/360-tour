// @vitest-environment happy-dom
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
  it('renders idle, saving, saved with Undo countdown, and settles after 5 seconds', async () => {
    vi.useFakeTimers();
    await renderHarness();

    const region = statusRegion();
    expect(region.getAttribute('aria-live')).toBe('polite');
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
    expect(region.textContent).toBe('Saved');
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

  it('cancels the countdown timer on Undo and transitions to undone', async () => {
    vi.useFakeTimers();
    const undoSpy = vi.fn();
    await renderHarness();

    await act(async () => {
      await latestHandle!.run(async () => {}, { what: 'extra time', undo: undoSpy });
    });
    expect(statusRegion().getAttribute('data-save-state')).toBe('saved');

    await act(async () => {
      undoButton()!.click();
    });

    expect(undoSpy).toHaveBeenCalledOnce();
    expect(statusRegion().getAttribute('data-save-state')).toBe('undone');
    expect(statusRegion().textContent).toBe('Change undone');
    expect(undoButton()).toBeNull();

    // Advancing past the original 5s window must not overwrite `undone` with `settled`.
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(statusRegion().getAttribute('data-save-state')).toBe('undone');
  });

  it('handles async undo failure by transitioning to error and allowing retry', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const asyncUndo = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('Network unavailable');
    });

    await renderHarness();
    await act(async () => {
      await latestHandle!.run(async () => {}, { what: 'name', undo: asyncUndo });
    });

    await act(async () => {
      undoButton()!.click();
      await Promise.resolve();
    });

    expect(asyncUndo).toHaveBeenCalledTimes(1);
    expect(statusRegion().getAttribute('data-save-state')).toBe('error');
    expect(statusRegion().textContent).toContain('Not saved');
    expect(statusRegion().textContent).toContain('Network unavailable');
    expect(retryButton()).not.toBeNull();

    // Clicking Retry retries the failed undo operation.
    await act(async () => {
      retryButton()!.click();
      await Promise.resolve();
    });

    expect(asyncUndo).toHaveBeenCalledTimes(2);
    expect(statusRegion().getAttribute('data-save-state')).toBe('undone');
    expect(statusRegion().textContent).toBe('Change undone');
  });

  it('shows error state on save failure and retries the failed save', async () => {
    let attempts = 0;
    const saveFn = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('Server rejected price');
    });

    await renderHarness();
    await act(async () => {
      const ok = await latestHandle!.run(saveFn, { what: 'price', undo: vi.fn() });
      expect(ok).toBe(false);
    });

    expect(statusRegion().getAttribute('data-save-state')).toBe('error');
    expect(statusRegion().textContent).toContain('Not saved');
    expect(statusRegion().textContent).toContain('Server rejected price');
    expect(retryButton()).not.toBeNull();

    await act(async () => {
      retryButton()!.click();
      await Promise.resolve();
    });

    expect(saveFn).toHaveBeenCalledTimes(2);
    expect(statusRegion().getAttribute('data-save-state')).toBe('saved');
    expect(undoButton()!.getAttribute('aria-label')).toBe('Undo price');
  });

  it('invalidates stale saves and earlier timers on rapid successive saves', async () => {
    vi.useFakeTimers();
    const first = deferred();
    const second = deferred();
    const undoFirst = vi.fn();
    const undoSecond = vi.fn();

    await renderHarness();

    let firstPromise!: Promise<boolean>;
    let secondPromise!: Promise<boolean>;
    await act(async () => {
      firstPromise = latestHandle!.run(() => first.promise, { what: 'first change', undo: undoFirst });
    });
    await act(async () => {
      secondPromise = latestHandle!.run(() => second.promise, { what: 'second change', undo: undoSecond });
    });

    // Second save finishes first.
    await act(async () => {
      second.resolve();
      expect(await secondPromise).toBe(true);
    });
    expect(statusRegion().getAttribute('data-save-state')).toBe('saved');
    expect(undoButton()!.getAttribute('aria-label')).toBe('Undo second change');

    // First save rejects late — must NOT clobber the newer saved state.
    await act(async () => {
      first.reject(new Error('Stale error'));
      expect(await firstPromise).toBe(false);
    });
    expect(statusRegion().getAttribute('data-save-state')).toBe('saved');
    expect(undoButton()!.getAttribute('aria-label')).toBe('Undo second change');

    // Advance 3 seconds, then start a third save — timer must reset to a fresh 5 seconds.
    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    const undoThird = vi.fn();
    await act(async () => {
      await latestHandle!.run(async () => {}, { what: 'third change', undo: undoThird });
    });

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(statusRegion().getAttribute('data-save-state')).toBe('saved');
    expect(undoButton()!.getAttribute('aria-label')).toBe('Undo third change');

    await act(async () => {
      undoButton()!.click();
    });
    expect(undoThird).toHaveBeenCalledOnce();
    expect(undoSecond).not.toHaveBeenCalled();
    expect(undoFirst).not.toHaveBeenCalled();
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

    // Undo window still settles after 5s.
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(statusRegion().getAttribute('data-save-state')).toBe('settled');
  });

  it('animates the SVG countdown ring when reduced motion is off and cleans up on unmount', async () => {
    vi.useFakeTimers();
    stubMatchMedia(false);
    const callbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      callbacks.push(cb);
      return callbacks.length;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame');

    await renderHarness();
    await act(async () => {
      await latestHandle!.run(async () => {}, { what: 'price', undo: vi.fn() });
    });

    expect(rafSpy).toHaveBeenCalled();
    const ring = document.querySelector<SVGCircleElement>('[data-countdown-ring="true"]')!;
    expect(ring.getAttribute('stroke-dasharray')).toBe('50.27');

    // Simulate halfway through 5000ms.
    const startNow = performance.now();
    callbacks[0]?.(startNow + 2500);
    expect(Number(ring.style.strokeDashoffset)).toBeCloseTo(50.27 * 0.5, 1);

    await act(async () => root.unmount());
    expect(cancelSpy).toHaveBeenCalled();
  });
});
