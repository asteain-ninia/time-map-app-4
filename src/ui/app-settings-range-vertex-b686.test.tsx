// B686: 時間軸の範囲が変わって表示中の年が動くときも、頂点の選択は、ふつうの年の移動と同じく同じ角へ引き継ぐ。
// 設定の［保存］・元に戻す・やり直しのどれでも確かめる。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { history, leafTile } from '../domain/deletion/fixtures';
import { asFeatureId, type VertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { PROJECT_FIELD_STRINGS } from './settings/strings';
import { COMMAND_ID } from './shell/commands';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  captured.stores.length = 0;
});

const A = asFeatureId('a');
const selected = (app: AppBench): VertexId[] => [...app.store.getState().selection.vertexIds];

/**
 * 1000 年から角を共有する面 a・b で、1150 年に a の角の共有を解除する。その角の番号は、1150 年より古い年では
 * `before`、1150 年からは `after` になる。［頂点］のツールで、その角を選択した状態で返す。
 */
async function mountUnshared(): Promise<{ app: AppBench; before: VertexId; after: VertexId }> {
  Element.prototype.scrollIntoView = () => {};
  const a = leafTile('a', -20, -12, 20, 24);
  const b = leafTile('b', 0, -12, 20, 24, undefined, [a]);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [a, b].map((tile) =>
      history(String(tile.feature.id), [{ year: 1000, features: [tile.feature], vertices: tile.vertices }])),
  });
  await app.moveTo(1150);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(A));
  await app.flush();
  await app.click('tool-edit.vertex');
  const before = b.vertices.find((v) => v.coordinate.lon === 0 && v.coordinate.lat === 12)!.id;
  await app.rightClick('map-input-layer', 0, 12);
  const unshare = screen.getByTestId('context-menu').querySelector('[data-item-kind="unshare"]');
  expect(unshare).not.toBeNull();
  act(() => { fireEvent.click(unshare!); });
  await app.flush();
  const after = selected(app)[0]!;
  expect(after).not.toBe(before);

  // ふつうの年の移動では、同じ角を選択したままになる。
  await app.moveTo(1100);
  expect(selected(app)).toEqual([before]);
  await app.moveTo(1200);
  expect(selected(app)).toEqual([after]);
  return { app, before, after };
}

async function saveMaxYear(app: AppBench, year: number): Promise<void> {
  await app.click('menu-tools');
  const item = screen.getByTestId('menu-items-tools').querySelector(`[data-command="${COMMAND_ID.ToolsSettings}"]`);
  act(() => { fireEvent.click(item!); });
  await app.flush();
  await app.click('settings-tab-project');
  act(() => {
    fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMaxYear), { target: { value: String(year) } });
  });
  await app.click('settings-save');
  expect(app.store.getState().projectSettings.timelineMaxYear).toBe(year);
}

function expectAt(app: AppBench, year: number, vertex: VertexId): void {
  const state = app.store.getState();
  expect(state.currentTime).toEqual(timePointYear(year));
  expect(state.activeFeature).toBe(A);
  expect(state.selection.vertexOwner).toBe(A);
  expect(selected(app)).toEqual([vertex]);
}

describe('B686: 時間軸の範囲の変更で表示中の年が動いても、同じ角を選択したままにする', () => {
  it('設定の［保存］とやり直し', async () => {
    const { app, before, after } = await mountUnshared();
    await saveMaxYear(app, 1100);
    expectAt(app, 1100, before);

    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    await app.moveTo(1200);
    expectAt(app, 1200, after);
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expectAt(app, 1100, before);
  });

  it('範囲を広げた変更を元に戻す', async () => {
    const { app, before, after } = await mountUnshared();
    await saveMaxYear(app, 1100);
    await saveMaxYear(app, 1300);
    await app.moveTo(1200);
    expectAt(app, 1200, after);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expectAt(app, 1100, before);
  });

  it('範囲が変わっても表示中の年が動かなければ、選択は変わらない', async () => {
    const { app, after } = await mountUnshared();
    await saveMaxYear(app, 1500);
    expectAt(app, 1200, after);
  });
});
