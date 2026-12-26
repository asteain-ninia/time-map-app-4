// B741: 辺への頂点の追加は、同じ辺を持つより新しい年の記録にも反映する。頂点の移動・削除と同じように、
// どの年まで反映したかを状態行に表示する。画面の入口（右サイドバーでの改名、地図での辺のドラッグ）から確かめる。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { timePointYear } from '../domain/time/time-point';
import { getVertex } from '../domain/vertex';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt, verticesAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import { APP_STRINGS } from './shell/strings';
import { formatTimePoint } from './timeline/time-display';

const harness = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** 1000 年からの四角 a (0,0)-(20,20) と、右の辺を共有する b (20,0)-(40,20)。c (-12,5)-(-4,15) は 1300 年から。 */
async function start(): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 20, 20);
  const b = leafTile('b', 20, 0, 20, 20, undefined, [a]);
  const c = leafTile('c', -12, 5, 8, 10);
  const app = await mountApp(() => harness.stores.at(-1) as never, {
    ...buildEmptyProject(),
    histories: [
      history('a', [{ year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices }]),
      history('b', [{ year: 1000, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
      history('c', [{ year: 1300, features: [withName(c.feature, 'シー')], vertices: c.vertices }]),
    ],
  });
  await app.moveTo(1000);
  await app.click('mode-view');
  return app;
}

async function renameAt(app: AppBench, id: string, year: number, name: string): Promise<void> {
  await app.moveTo(year);
  await app.click(`feature-list-item-${id}`);
  act(() => {
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: name } });
  });
  await app.flush();
  await app.click('save-button');
}

/** その年の地物が、その座標に頂点を持つか。 */
function hasVertex(app: AppBench, id: string, year: number, lon: number, lat: number): boolean {
  const root = app.store.getState().domain;
  const f = featureByIdAt(root, timePointYear(year), fid(id));
  if (f?.kind !== 'leaf') return false;
  const store = verticesAt(root, timePointYear(year));
  return f.shape.rings[0]!.vertexIds.some((v) => {
    const c = getVertex(store, v)!.coordinate;
    return c.lon === lon && c.lat === lat;
  });
}

const added = (from: number, to: number, count: number): string =>
  APP_STRINGS.vertexAddCarriedForward(formatTimePoint(timePointYear(from)), formatTimePoint(timePointYear(to)), count);

describe('辺への頂点の追加を、より新しい年の記録にも反映したことを表示する（B741）', () => {
  it('自分のより新しい年の記録にも反映したとき、年と件数を表示する', async () => {
    const app = await start();
    await renameAt(app, 'a', 1300, '後の名');
    await app.moveTo(1100);
    await app.click('tool-edit.vertex');
    await app.drag([10, 0], [10, -4]);
    expect(hasVertex(app, 'a', 1300, 10, -4)).toBe(true);
    expect(app.text('statusbar-result')).toContain(added(1100, 1300, 1));
  });

  it('辺を共有する隣の、より新しい年の記録も件数に入れる', async () => {
    const app = await start();
    await renameAt(app, 'a', 1300, '後の名');
    await renameAt(app, 'b', 1200, '隣の後の名');
    await app.moveTo(1100);
    await app.click('feature-list-item-a');
    await app.click('tool-edit.vertex');
    await app.drag([20, 10], [23, 10]);
    expect(hasVertex(app, 'a', 1300, 23, 10)).toBe(true);
    expect(hasVertex(app, 'b', 1200, 23, 10)).toBe(true);
    expect(app.text('statusbar-result')).toContain(added(1100, 1200, 2));
  });

  it('重なりの解決を通って確定したときも、解決の文の前に表示する', async () => {
    const app = await start();
    await renameAt(app, 'a', 1300, '後の名');
    await app.moveTo(1100);
    await app.click('feature-list-item-a');
    await app.click('tool-edit.vertex');
    await app.drag([0, 10], [-6, 10]);
    // 1300 年から居る c と重なるので、確定の前に止まる。a を残す。
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
    const keep = document.querySelector<HTMLInputElement>('input[data-testid^="policy-"][data-testid$="-a"]');
    act(() => {
      fireEvent.click(keep!);
    });
    await app.flush();
    await app.click('conflict-apply');
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(false));
    expect(hasVertex(app, 'a', 1300, -6, 10)).toBe(true);
    expect(app.text('statusbar-result')).toContain(`${added(1100, 1300, 1)}。`);
  });

  it('より新しい年の記録が無ければ、反映の文は表示しない', async () => {
    const app = await start();
    await app.moveTo(1100);
    await app.click('feature-list-item-a');
    await app.click('tool-edit.vertex');
    await app.drag([10, 0], [10, -4]);
    expect(hasVertex(app, 'a', 1100, 10, -4)).toBe(true);
    expect(app.text('statusbar-result')).not.toContain('反映しました');
  });
});
