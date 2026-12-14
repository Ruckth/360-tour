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

  it('splits the selected block proportionally into service, add-ons, and turnaround segments', async () => {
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
    // 120 total minutes out of 420 min.
    expect(Number.parseFloat(selected.style.left)).toBeCloseTo(0, 2);
    expect(Number.parseFloat(selected.style.width)).toBeCloseTo((120 / 420) * 100, 2);

    const svc = selected.querySelector<HTMLElement>('[data-segment="service"]')!;
    const add = selected.querySelector<HTMLElement>('[data-segment="addons"]')!;
    const turn = selected.querySelector<HTMLElement>('[data-segment="turnaround"]')!;
    expect(svc.textContent).toBe('10:00–11:45');
    expect(svc.style.flexGrow).toBe('90');
    expect(add.style.flexGrow).toBe('15');
    expect(turn.style.flexGrow).toBe('15');

    // Legend shows all four segments.
    expect(document.querySelector('[data-legend="service"]')?.textContent).toBe('Thai massage 90');
    expect(document.querySelector('[data-legend="addons"]')?.textContent).toBe('Add-ons +15');
    expect(document.querySelector('[data-legend="turnaround"]')?.textContent).toBe('Turnaround 15');
    expect(document.querySelector('[data-legend="booked"]')?.textContent).toBe('Booked');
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

  it('applies clash styling when hasClash is true', async () => {
    await renderRail({ hasClash: true });

    const selected = document.querySelector<HTMLElement>('[data-day-rail-selected="true"]')!;
    expect(selected.getAttribute('data-clash')).toBe('true');
    const svc = selected.querySelector<HTMLElement>('[data-segment="service"]')!;
    expect(svc.className).toContain('bg-destructive');
  });

  it('handles selecting both available and unavailable start times with accurate aria-pressed', async () => {
    const onSelectStart = vi.fn();
    await renderRail({ selectedStartMin: 855, onSelectStart });

    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[role="group"] button')];
    expect(buttons).toHaveLength(3);

    expect(buttons[0]!.textContent).toBe('10:00');
    expect(buttons[0]!.getAttribute('aria-pressed')).toBe('false');
    expect(buttons[0]!.getAttribute('data-available')).toBe('true');
    expect(buttons[0]!.getAttribute('aria-label')).toBe('10:00, fits');
    expect(buttons[0]!.className).not.toContain('line-through');

    expect(buttons[1]!.textContent).toBe('10:15');
    expect(buttons[1]!.getAttribute('aria-pressed')).toBe('false');
    expect(buttons[1]!.getAttribute('data-available')).toBe('false');
    expect(buttons[1]!.className).toContain('line-through');

    expect(buttons[2]!.textContent).toBe('14:15');
    expect(buttons[2]!.getAttribute('aria-pressed')).toBe('true');
    expect(buttons[2]!.getAttribute('data-available')).toBe('false');
    expect(buttons[2]!.className).toContain('text-destructive');

    // Clicking an available slot selects it.
    await act(async () => buttons[0]!.click());
    expect(onSelectStart).toHaveBeenLastCalledWith(600);

    // Clicking an unavailable slot still selects it so staff can inspect the clash reason.
    await act(async () => buttons[1]!.click());
    expect(onSelectStart).toHaveBeenLastCalledWith(615);
  });

  it('handles degenerate bounds, null selection, and out-of-range busy blocks safely', async () => {
    // Inverted work bounds must not crash or render NaN track geometry.
    await renderRail({
      workStartMin: 1020,
      workEndMin: 600,
      startTimes: [],
      busyBlocks: [{ startMin: 700, endMin: 800 }],
    });
    expect(document.querySelector('[data-day-rail-track="true"]')).toBeNull();
    expect(document.querySelector('[role="group"]')).toBeNull();

    // Valid bounds with null selection and out-of-range / degenerate busy blocks.
    await renderRail({
      workStartMin: 600,
      workEndMin: 1020,
      selectedStartMin: null,
      busyBlocks: [
        { startMin: 500, endMin: 580 }, // completely before workday
        { startMin: 700, endMin: 700 }, // zero duration
        { startMin: 540, endMin: 660 }, // partially before workday -> clamped to 600..660
      ],
    });
    expect(document.querySelector('[data-day-rail-selected="true"]')).toBeNull();
    const busy = [...document.querySelectorAll<HTMLElement>('[data-day-rail-busy="true"]')];
    expect(busy).toHaveLength(1);
    expect(Number.parseFloat(busy[0]!.style.left)).toBeCloseTo(0, 2);
    expect(Number.parseFloat(busy[0]!.style.width)).toBeCloseTo((60 / 420) * 100, 2);
  });
});
