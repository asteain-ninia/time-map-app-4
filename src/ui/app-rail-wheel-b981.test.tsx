// B981: 時間軸の上のホイール。横だけに回したホイールで表示範囲を拡大せず、Shift を押しながらなら回した向きへ動く。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import type { DomainProject } from '../domain/persistence/index';
import { readRailObservation } from './e2e/rail-observation';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp } from './fixtures-app-bench';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => { cleanup(); captured.stores.length = 0; vi.restoreAllMocks(); });

const view = () => {
  const { minYear, maxYear, spanDays } = readRailObservation()!.getRailView();
  return { minYear, maxYear, spanDays };
};

it('B981: 横だけのホイールでは拡大せず、Shift を押しながらなら回した向きへ動く。縦のホイールは今までどおり', async () => {
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, buildEmptyProject(),
  );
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

  // Shift を押しながら右へ回すと新しい年へ、左へ回すと古い年へ動く。縦に回したときと同じ量。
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
