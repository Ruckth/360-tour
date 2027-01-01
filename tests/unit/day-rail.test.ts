// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DayRail, type DayRailProps } from '@/components/ui/day-rail';

let root: Root;

const baseProps: DayRailProps = {
  workStartMin: 600, // 10:00
  workEndMin: 1020, // 17:00
  busyBlocks: [
    { startMin: 720, endMin: 840 }, // 12:00–14:00
    { startMin: 960, endMin: 1020, label: 'VIP booking' }, // 16:00–17:00
  ],
  selectedStartMin: 855, // 14:15
  serviceDurationMin: 90,
  addOnsDurationMin: 15,
  turnaroundMin: 15,
  hasClash: false,
  startTimes: [
    { startMin: 600, available: true },
    { startMin: 615, available: false },
    { startMin: 855, available: false },
  ],
  onSelectStart: vi.fn(),
  headerLabel: 'Open times · Nok',
  workHoursLabel: 'Works 10:00–17:00',
};

const renderRail = (overrides: Partial<DayRailProps> = {}) =>
  act(async () => root.render(createElement(DayRail, { ...baseProps, ...overrides })));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('DayRail', () => {
  it('renders header, clamped hour ticks, and proportional busy blocks', async () => {
    await renderRail();

    expect(document.body.textContent).toContain('Open times · Nok');
    expect(document.body.textContent).toContain('Works 10:00–17:00');

    const ticks = [...document.querySelectorAll<HTMLElement>('[data-day-rail-ticks="true"] > span')];
    expect(ticks.map((t) => t.textContent)).toEqual([
      '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00',
    ]);
    // Edge ticks clamp inward so they never clip outside the container.
    expect(ticks[0]!.className).toContain('translate-x-0');
    expect(ticks[1]!.className).toContain('-translate-x-1/2');
    expect(ticks[ticks.length - 1]!.className).toContain('-translate-x-full');

    const busy = [...document.querySelectorAll<HTMLElement>('[data-day-rail-busy="true"]')];
    expect(busy).toHaveLength(2);
    expect(busy[0]!.textContent).toBe('Booked');
    expect(busy[1]!.textContent).toBe('VIP booking');
    // 12:00–14:00 inside 10:00–17:00 (420 min): left = 120/420 ≈ 28.57%, width = 120/420 ≈ 28.57%.
    expect(Number.parseFloat(busy[0]!.style.left)).toBeCloseTo((120 / 420) * 100, 2);
    expect(Number.parseFloat(busy[0]!.style.width)).toBeCloseTo((120 / 420) * 100, 2);
  });

  it('thins interior hour ticks on narrow phones for long shifts (e.g. 10:00–22:00)', async () => {
    await renderRail({ workStartMin: 600, workEndMin: 1320 });
    const ticks = [...document.querySelectorAll<HTMLElement>('[data-day-rail-ticks="true"] > span')];
    expect(ticks).toHaveLength(13);
    // First and last ticks always remain visible on phones; odd interior ticks hide on max-sm.
    expect(ticks[0]!.className).not.toContain('max-sm:hidden');
    expect(ticks[1]!.className).toContain('max-sm:hidden');
    expect(ticks[2]!.className).not.toContain('max-sm:hidden');
    expect(ticks[ticks.length - 1]!.className).not.toContain('max-sm:hidden');
  });

  it('never shows an hour that would run into the first or the last one', async () => {
    await renderRail({ workStartMin: 540, workEndMin: 1200 });
    const shown = [...document.querySelectorAll<HTMLElement>('[data-day-rail-ticks="true"] > span')].filter((tick) => !tick.classList.contains('hidden')).map((tick) => tick.textContent);
    expect(shown).toEqual(['09:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '20:00']);
  });

  it('splits the selected block proportionally using the shared calendar token and renders legend', async () => {
    await renderRail({
      selectedStartMin: 600,
      serviceDurationMin: 90,
      addOnsDurationMin: 15,
      turnaroundMin: 15,
      hasClash: false,
      serviceLabel: 'Thai massage 90',
      addOnsLabel: 'Add-ons +15',
      turnaroundLabel: 'Turnaround 15',
    });

    const selected = document.querySelector<HTMLElement>('[data-day-rail-selected="true"]')!;
    expect(selected).not.toBeNull();
    expect(selected.getAttribute('data-clash')).toBe('false');
    expect(Number.parseFloat(selected.style.left)).toBeCloseTo(0, 2);
    expect(Number.parseFloat(selected.style.width)).toBeCloseTo((120 / 420) * 100, 2);

    const svc = selected.querySelector<HTMLElement>('[data-segment="service"]')!;
    const add = selected.querySelector<HTMLElement>('[data-segment="addons"]')!;
    const turn = selected.querySelector<HTMLElement>('[data-segment="turnaround"]')!;
    expect(svc.textContent).toBe('10:00–11:45');
    expect(svc.className).toContain('bg-[var(--calendar-teal)]');
    expect(svc.style.flexGrow).toBe('90');
    expect(add.style.flexGrow).toBe('15');
    expect(turn.style.flexGrow).toBe('15');

    expect(document.querySelector('[data-legend="service"]')?.textContent).toBe('Thai massage 90');
    expect(document.querySelector('[data-legend="addons"]')?.textContent).toBe('Add-ons +15');
    expect(document.querySelector('[data-legend="turnaround"]')?.textContent).toBe('Turnaround 15');
    expect(document.querySelector('[data-legend="booked"]')?.textContent).toBe('Booked');
  });

  it('wraps times past midnight cleanly without rendering 24:xx', async () => {
    await renderRail({
      workStartMin: 1320, // 22:00
      workEndMin: 1440, // 24:00 -> 00:00
      selectedStartMin: 1395, // 23:15
      serviceDurationMin: 60, // ends 00:15
      addOnsDurationMin: 0,
      turnaroundMin: 0,
      busyBlocks: [],
      startTimes: [{ startMin: 1395, available: true }],
    });
    const svc = document.querySelector<HTMLElement>('[data-segment="service"]')!;
    expect(svc.textContent).toBe('23:15–00:15');
  });

  it('hides add-ons and turnaround segments and legend entries when their durations are 0', async () => {
    await renderRail({
      selectedStartMin: 600,
      serviceDurationMin: 60,
      addOnsDurationMin: 0,
      turnaroundMin: 0,
    });

    const selected = document.querySelector<HTMLElement>('[data-day-rail-selected="true"]')!;
    expect(selected.querySelector('[data-segment="service"]')).not.toBeNull();
    expect(selected.querySelector('[data-segment="addons"]')).toBeNull();
    expect(selected.querySelector('[data-segment="turnaround"]')).toBeNull();

    expect(document.querySelector('[data-legend="service"]')).not.toBeNull();
    expect(document.querySelector('[data-legend="addons"]')).toBeNull();
    expect(document.querySelector('[data-legend="turnaround"]')).toBeNull();
    expect(document.querySelector('[data-legend="booked"]')).not.toBeNull();
  });

  it('applies clash styling and announces an accessible clash summary', async () => {
    await renderRail({
      selectedStartMin: 855, // 14:15 + 120 min = 16:15 -> overlaps VIP booking 16:00–17:00
      hasClash: true,
    });

    const selected = document.querySelector<HTMLElement>('[data-day-rail-selected="true"]')!;
    expect(selected.getAttribute('data-clash')).toBe('true');
    const svc = selected.querySelector<HTMLElement>('[data-segment="service"]')!;
    expect(svc.className).toContain('bg-destructive');

    const summary = document.querySelector<HTMLElement>('[data-day-rail-summary="true"]')!;
    expect(summary.textContent).toBe('Selected 14:15–16:00, overlaps VIP booking 16:00–17:00');

    // Explicit clashReason overrides the derived overlap sentence.
    await renderRail({
      selectedStartMin: 855,
      hasClash: true,
      clashReason: 'Nok isn’t free for the extra 15 minutes',
    });
    expect(summary.textContent).toBe('Selected 14:15–16:00, Nok isn’t free for the extra 15 minutes');
  });

  it('uses radiogroup semantics and handles selecting both available and unavailable start times', async () => {
    const onSelectStart = vi.fn();
    await renderRail({ selectedStartMin: 855, onSelectStart });

    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] [role="radio"]')];
    expect(buttons).toHaveLength(3);

    expect(buttons[0]!.textContent).toBe('10:00');
    expect(buttons[0]!.getAttribute('aria-checked')).toBe('false');
    expect(buttons[0]!.getAttribute('data-available')).toBe('true');
    expect(buttons[0]!.getAttribute('aria-label')).toBe('10:00, fits');
    expect(buttons[0]!.className).not.toContain('line-through');

    expect(buttons[1]!.textContent).toBe('10:15');
    expect(buttons[1]!.getAttribute('aria-checked')).toBe('false');
    expect(buttons[1]!.getAttribute('data-available')).toBe('false');
    expect(buttons[1]!.className).toContain('line-through');

    expect(buttons[2]!.textContent).toBe('14:15');
    expect(buttons[2]!.getAttribute('aria-checked')).toBe('true');
    expect(buttons[2]!.getAttribute('data-available')).toBe('false');
    expect(buttons[2]!.className).toContain('text-destructive');

    await act(async () => buttons[0]!.click());
    expect(onSelectStart).toHaveBeenLastCalledWith(600);

    await act(async () => buttons[1]!.click());
    expect(onSelectStart).toHaveBeenLastCalledWith(615);
  });

  it('hides selection legend swatches when nothing is selected and handles degenerate bounds safely', async () => {
    await renderRail({
      workStartMin: 1020,
      workEndMin: 600,
      startTimes: [],
      busyBlocks: [{ startMin: 700, endMin: 800 }],
    });
    expect(document.querySelector('[data-day-rail-track="true"]')).toBeNull();
    expect(document.querySelector('[role="radiogroup"]')).toBeNull();

    await renderRail({
      workStartMin: 600,
      workEndMin: 1020,
      selectedStartMin: null,
      busyBlocks: [
        { startMin: 500, endMin: 580 },
        { startMin: 700, endMin: 700 },
        { startMin: 540, endMin: 660 },
      ],
    });
    expect(document.querySelector('[data-day-rail-selected="true"]')).toBeNull();
    // Only Booked legend entry appears when no block is selected.
    expect(document.querySelector('[data-legend="service"]')).toBeNull();
    expect(document.querySelector('[data-legend="addons"]')).toBeNull();
    expect(document.querySelector('[data-legend="turnaround"]')).toBeNull();
    expect(document.querySelector('[data-legend="booked"]')).not.toBeNull();

    const busy = [...document.querySelectorAll<HTMLElement>('[data-day-rail-busy="true"]')];
    expect(busy).toHaveLength(1);
    expect(Number.parseFloat(busy[0]!.style.left)).toBeCloseTo(0, 2);
    expect(Number.parseFloat(busy[0]!.style.width)).toBeCloseTo((60 / 420) * 100, 2);
  });
  it('is one tab stop: the chosen time, else the first, and arrow keys, Home and End move between times', async () => {
    const onSelectStart = vi.fn();
    await renderRail({ selectedStartMin: 615, onSelectStart });
    const times = () => [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(times().map((time) => time.tabIndex)).toEqual([-1, 0, -1]);
    const key = (target: HTMLElement, name: string) => act(async () => target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
    times()[1]!.focus();
    await key(times()[1]!, 'ArrowRight');
    expect(document.activeElement).toBe(times()[2]);
    await key(times()[2]!, 'ArrowDown');
    expect(document.activeElement).toBe(times()[0]);
    await key(times()[0]!, 'ArrowLeft');
    expect(document.activeElement).toBe(times()[2]);
    await key(times()[2]!, 'Home');
    expect(document.activeElement).toBe(times()[0]);
    await key(times()[0]!, 'End');
    expect(document.activeElement).toBe(times()[2]);
    // Moving focus doesn't choose a time; Enter or a tap does.
    expect(onSelectStart).not.toHaveBeenCalled();
    await renderRail({ selectedStartMin: null });
    expect(times().map((time) => time.tabIndex)).toEqual([0, -1, -1]);
  });

  it('caps a long list of times with its own scroll and ends a midnight day at 24:00', async () => {
    await renderRail({ workStartMin: 1080, workEndMin: 1440, selectedStartMin: null, busyBlocks: [] });
    expect(document.querySelector('[role="radiogroup"]')!.className).toContain('max-h-48');
    expect(document.querySelector('[role="radiogroup"]')!.className).toContain('overflow-y-auto');
    const ticks = [...document.querySelectorAll<HTMLElement>('[data-day-rail-ticks="true"] > span')].map((tick) => tick.textContent);
    expect(ticks.at(-1)).toBe('24:00');
  });
});
