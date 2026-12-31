import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { readRailObservation } from './e2e/rail-observation';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { vi.restoreAllMocks(); });

const view = () => {
  const { minYear, maxYear, spanDays } = readRailObservation()!.getRailView();
  return { minYear, maxYear, spanDays };
};

it('B981: 横だけのホイールでは拡大せず、Shift を押しながらなら回した向きへ動く。縦のホイールは今までどおり', async () => {
  const app = await mountApp(latestStore, buildEmptyProject());
  for (let i = 0; i < 3; i += 1) await app.click('rail-zoom-in');
  const wheel = async (init: WheelEventInit): Promise<void> => {
    act(() => { fireEvent.wheel(screen.getByTestId('anchor-lane'), { clientX: 200, clientY: 10, ...init }); });
    await app.flush();
  };
  const start = view();

  await wheel({ deltaX: 100, deltaY: 0 });
  expect(view()).toEqual(start);
  await wheel({ deltaX: -100, deltaY: 0 });
  expect(view()).toEqual(start);
  await wheel({ deltaX: 0, deltaY: 0, shiftKey: true });
  expect(view()).toEqual(start);

  await wheel({ deltaX: 100, deltaY: 0, shiftKey: true });
  const newer = view();
  expect(newer.minYear).toBeGreaterThan(start.minYear);
  expect(newer.spanDays).toBe(start.spanDays);
  await wheel({ deltaX: -100, deltaY: 0, shiftKey: true });
  expect(view()).toEqual(start);
  await wheel({ deltaX: 0, deltaY: 100, shiftKey: true });
  expect(view()).toEqual(newer);
  await wheel({ deltaX: 0, deltaY: -100, shiftKey: true });
  expect(view()).toEqual(start);

  await wheel({ deltaX: 0, deltaY: -100 });
  expect(view().spanDays).toBeLessThan(start.spanDays);
});
