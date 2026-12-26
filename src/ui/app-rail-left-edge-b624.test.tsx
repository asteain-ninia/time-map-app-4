// B624: 時間軸の右クリック「ここを表示範囲の左端にする」は、表示範囲を動かせないときは理由を添えて押せなくする。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import type { DomainProject } from '../domain/persistence/index';
import { readRailObservation } from './e2e/rail-observation';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp } from './fixtures-app-bench';
import type { SessionStore } from './state/store';
import { RAIL_STRINGS } from './timeline/rail-strings';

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

const view = () => readRailObservation()!.getRailView();
/** 歴史の錨の並びの空いている所を右クリックして、「左端にする」の項目を返す。 */
function openItem(px: number): HTMLButtonElement {
  act(() => { fireEvent.contextMenu(screen.getByTestId('anchor-lane'), { clientX: px, clientY: 10 }); });
  return document.querySelector<HTMLButtonElement>('[data-rail-item="makeLeftEdge"]')!;
}

it('B624: 時間軸の全体を表示しているときは押せず、理由を添える。拡大すると押せて、右端に着くとまた押せない', async () => {
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, buildEmptyProject(),
  );
  const px = view().pixelLength / 2;
  const whole = openItem(px);
  expect(whole).toBeDisabled();
  expect(whole.title).toBe(RAIL_STRINGS.menuReasonRightEndShown);

  for (let i = 0; i < 3; i += 1) await app.click('rail-zoom-in');
  const before = view();
  const zoomed = openItem(px);
  expect(zoomed).toBeEnabled();
  act(() => { fireEvent.click(zoomed); });
  await app.flush();
  expect(view().minYear).toBeGreaterThan(before.minYear);

  // 右端に着くまで送る。幅は変わらない。
  for (let i = 0; i < 30 && view().maxYear < 10000; i += 1) {
    const item = openItem(px);
    expect(item).toBeEnabled();
    act(() => { fireEvent.click(item); });
    await app.flush();
  }
  expect(view().maxYear).toBe(10000);
  expect(view().minYear).toBeGreaterThan(0);
  const atEnd = openItem(px);
  expect(atEnd).toBeDisabled();
  expect(atEnd.title).toBe(RAIL_STRINGS.menuReasonRightEndShown);
});
