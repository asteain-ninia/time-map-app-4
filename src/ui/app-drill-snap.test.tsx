// ［⊙ 穴あけ］で配置する頂点は、［面を追加］と同じ決まりで近くの面情報の頂点かグリッドへ吸着し、確定すると同じ頂点を
// 共有する（FR-30〜32・FR-78）。App の道具を画面の入口から動かして確かめる。
//
//   npx vitest run src/ui/app-drill-snap.test.tsx
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { withAutoColorEnabled } from '../domain/attributes';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { FEATURE_KIND, type Feature } from '../domain/feature';
import { checkConsistency, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { getVertex, type Vertex } from '../domain/vertex';
import { worldLandDeg2 } from '../domain/world-ring/world-land';
import { ADD_STRINGS } from './add/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { leafOf, project as projectOf, verts } from './fixtures-vanish-shape';
import { face, landAt, N, oneYear } from './fixtures-world-circling';
import { featureByIdAt, verticesAt } from './live-lookup';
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
});

const LAYER = 'drill-input-layer';
type Point = readonly [number, number];
interface Tile {
  readonly feature: Feature;
  readonly vertices: readonly Vertex[];
}

/** 頂点の番号と座標から面を作る。同じ番号の頂点は、面どうしで共有する。 */
const tile = (id: string, corners: readonly (readonly [string, number, number])[]): Tile =>
  ({ feature: leafOf(id, corners.map(([v]) => v)), vertices: verts(corners) });

/** 地物ごとに、同じ形の歴史の錨を `years` に置く。自動配色は切る（隣の色の塗り直しで記録が変わらないようにする）。 */
const project = (years: readonly number[], ...tiles: readonly Tile[]): DomainProject => ({
  ...buildEmptyProject(),
  histories: tiles.map(({ feature, vertices }) =>
    history(String(feature.id), years.map((year) => ({
      year,
      features: [{ ...feature, color: withAutoColorEnabled(feature.color, false) }],
      vertices: [...vertices],
    })))),
});

async function open(root: DomainProject): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root);
  await app.moveTo(1150);
  await app.click('mode-view');
  await app.click('tool-edit.drill');
  return app;
}
/** `face` の位置の面を選び、`points` を順に配置する。 */
async function draw(app: AppBench, face: Point, points: readonly Point[]): Promise<void> {
  await app.tap(LAYER, face[0], face[1]);
  for (const [lon, lat] of points) await app.tap(LAYER, lon, lat);
}
/** ［穴あけを確定］を押し、名前を入力して保存する。新しくできた地物の番号を返す。 */
async function save(app: AppBench): Promise<string> {
  const start = domainOf(app);
  const before = new Set(start.histories.map((h) => String(h.featureId)));
  await app.click('drill-confirm');
  act(() => {
    fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい州' } });
  });
  act(() => {
    fireEvent.submit(screen.getByTestId('add-property-form'));
  });
  await app.flush();
  const made = domainOf(app).histories.map((h) => String(h.featureId)).filter((id) => !before.has(id));
  expect(made).toHaveLength(1);
  const checked = checkConsistency(domainOf(app), getCalendar('gregorian'));
  expect(checked.inconsistencies).toEqual([]);
  // 始めからある知らせ（隣の角が辺の途中にある）は、1000 年の記録に残る。増えないことを見る。
  const known = checkConsistency(start, getCalendar('gregorian')).notices ?? [];
  expect(known).toEqual(expect.arrayContaining([...(checked.notices ?? [])]));
  return made[0]!;
}
const domainOf = (app: AppBench): DomainProject => app.store.getState().domain;
const historyOf = (root: DomainProject, id: string) => root.histories.find((h) => h.featureId === fid(id))!;

/** その年の面が引く頂点の、座標 → 番号。 */
function cornersOf(root: DomainProject, id: string, year = 1150): Readonly<Record<string, string>> {
  const at = timePointYear(year);
  const feature = featureByIdAt(root, at, fid(id));
  if (feature?.kind !== FEATURE_KIND.Leaf) throw new Error(`${id} は ${String(year)} 年に面情報として存在しない`);
  const store = verticesAt(root, at);
  return Object.fromEntries(feature.shape.rings.flatMap((ring) => ring.vertexIds).map((v) => {
    const { lon, lat } = getVertex(store, v)!.coordinate;
    return [`${String(lon)},${String(lat)}`, String(v)];
  }));
}
const control = (type: 'keyDown' | 'keyUp'): void => {
  act(() => {
    fireEvent[type](window, { key: 'Control', ctrlKey: type === 'keyDown' });
  });
};

/** 国 a と、東の国境（(40,0)〜(40,40) の 5 点）を共有する隣の国 b。 */
const BORDER = [['s0', 40, 0], ['s1', 38, 10], ['s2', 34, 20], ['s3', 38, 30], ['s4', 40, 40]] as const;
const A = tile('a', [['a0', 0, 0], ...BORDER, ['a1', 0, 40]]);
const B = tile('b', [...[...BORDER].reverse(), ['b0', 70, 0], ['b1', 70, 40]]);
/** 国境の 3 点の近くを順にたどり、a の中の 2 点で閉じる範囲。 */
const TRACE: readonly Point[] = [[39, 11], [35, 19], [37, 31], [15, 32], [15, 9]];

describe('［穴あけ］の頂点は既存の頂点へ吸着し、確定すると共有頂点になる', () => {
  it('国境の頂点をたどって州を切り出すと、州・元の国・隣の国が国境の頂点を共有する', async () => {
    const app = await open(project([1000], A, B));
    const before = domainOf(app);
    await draw(app, [5, 5], TRACE);
    const made = await save(app);
    const root = domainOf(app);
    expect(cornersOf(root, made)).toMatchObject({ '38,10': 's1', '34,20': 's2', '38,30': 's3' });
    expect(Object.keys(cornersOf(root, made))).toHaveLength(5);
    expect(cornersOf(root, 'a')).toMatchObject({ '38,10': 's1', '38,30': 's3' });
    expect(cornersOf(root, 'a')['34,20']).toBeUndefined();
    expect(historyOf(root, 'b')).toEqual(historyOf(before, 'b'));

    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(domainOf(app).histories).toEqual(before.histories);
  });

  it('より新しい年にも同じ形の歴史の錨があれば、その年の形と共有は変えず、確定した年の 3 つの面が頂点を共有する', async () => {
    const app = await open(project([1000, 1500], A, B));
    const before = domainOf(app);
    await draw(app, [5, 5], TRACE);
    const made = await save(app);
    const root = domainOf(app);
    const [a, b, state] = ['a', 'b', made].map((id) => cornersOf(root, id));
    for (const at of ['38,10', '38,30']) {
      expect(state![at]).toBeDefined();
      expect([a![at], b![at]]).toEqual([state![at], state![at]]);
    }
    expect(b!['34,20']).toBe(state!['34,20']);
    for (const id of ['a', 'b']) expect(Object.keys(cornersOf(root, id, 1500)).sort()).toEqual(Object.keys(cornersOf(before, id, 1500)).sort());
    for (const [, lon, lat] of BORDER) {
      const at = `${String(lon)},${String(lat)}`;
      expect(cornersOf(root, 'a', 1500)[at]).toBe(cornersOf(root, 'b', 1500)[at]);
    }
  });

  it.each([[[1000]], [[1000, 1500]]])('隣の頂点だけが元の辺の途中にあっても、吸着した点は隣とその頂点を共有する（歴史の錨: %j）', async (years) => {
    // 隣 c の角 (40,10)・(40,20) は、a の東の辺の途中にある。
    const app = await open(project(years, leafTile('a', 0, 0, 40, 40), leafTile('c', 40, 10, 10, 10)));
    const entries = historyOf(domainOf(app), 'c').series.entries.length;
    await draw(app, [5, 5], [[39, 9], [39, 21], [20, 15]]);
    const made = await save(app);
    const root = domainOf(app);
    const [a, c, state] = ['a', 'c', made].map((id) => cornersOf(root, id));
    for (const at of ['40,10', '40,20']) {
      expect(state![at]).toBeDefined();
      expect([a![at], c![at]]).toEqual([state![at], state![at]]);
    }
    if (years.length === 1) {
      expect(state).toMatchObject({ '40,10': 'v-c-0', '40,20': 'v-c-3' });
      expect(historyOf(root, 'c').series.entries).toHaveLength(entries);
    }
  });

  it('グリッドを入れると、頂点から遠い点はグリッドへ、近い点は頂点へ吸着する', async () => {
    const app = await open(project([1000], A, B));
    await app.click('option-snap-button');
    await app.click('add-grid-snap');
    await draw(app, [5, 5], [[39, 11], [35, 19], [37, 31], [12, 28], [12, 9]]);
    const made = await save(app);
    expect(Object.keys(cornersOf(domainOf(app), made)).sort()).toEqual(['10,10', '10,30', '34,20', '38,10', '38,30']);
  });
});

it.each([['隣が無い海岸', [A]], ['隣の国がある国境', [A, B]]])('%sの 2 つの頂点に吸着し、その外側をおおまかに囲むと、間の海岸線ごと土地の所だけを切り出す', async (_, tiles) => {
  const app = await open(project([1000], ...tiles));
  const before = domainOf(app);
  await draw(app, [5, 5], [[15, 9], [39, 11], [60, 5], [60, 35], [37, 31], [15, 32]]);
  const made = await save(app);
  const root = domainOf(app);
  const state = cornersOf(root, made);
  expect(state).toMatchObject({ '38,10': 's1', '34,20': 's2', '38,30': 's3' });
  expect(Object.keys(state)).toHaveLength(5);
  expect(cornersOf(root, 'a')).toMatchObject({ '38,10': 's1', '38,30': 's3' });
  if (tiles.length > 1) expect(historyOf(root, 'b')).toEqual(historyOf(before, 'b'));
});

describe('吸着の予告と、一時的な解除', () => {
  it('頂点の近くで吸着先の地物の名前を案内し、Ctrl を押している間と設定を切ったときは案内しない', async () => {
    const app = await open(project([1000], A, B));
    const next = (): string => app.text('option-bar-next-step') ?? '';
    await app.hover(LAYER, 39, 11);
    expect(next()).not.toContain('頂点に合わせます');
    await draw(app, [5, 5], []);
    await app.hover(LAYER, 1, 1);
    const hint = next();
    expect(hint).toBe(ADD_STRINGS.snapPreview('aの名'));
    control('keyDown');
    expect(next()).not.toBe(hint);
    control('keyUp');
    expect(next()).toBe(hint);
    await app.click('option-snap-button');
    await app.click('snap-vertex');
    expect(next()).not.toBe(hint);
    await app.hover(LAYER, 1, 1.5);
    expect(next()).not.toBe(hint);
  });

  it('Ctrl を押したまま配置した点は、クリックした座標のままになる', async () => {
    const app = await open(project([1000], A, B));
    await draw(app, [5, 5], [[20, 10], [20, 30]]);
    await app.hover(LAYER, 33, 20);
    expect(app.text('option-bar-next-step')).toBe(ADD_STRINGS.snapPreview('aの名'));
    const layer = screen.getByTestId(LAYER);
    const spy = layer.dispatchEvent.bind(layer);
    layer.dispatchEvent = (event: Event) => {
      if (event instanceof MouseEvent) Object.defineProperty(event, 'ctrlKey', { value: true });
      return spy(event);
    };
    await app.tap(LAYER, 33, 20);
    const made = await save(app);
    expect(Object.keys(cornersOf(domainOf(app), made)).sort()).toEqual(['20,10', '20,30', '33,20']);
  });

  it('同じ頂点へ 2 回は配置できず、［1 つ戻す］で戻せば配置し直せる', async () => {
    const app = await open(project([1000], A, B));
    await draw(app, [5, 5], [[20, 10], [39, 11]]);
    const count = (): string => app.text('drill-vertex-count') ?? '';
    expect(count()).toBe('2');
    await app.tap(LAYER, 37, 9);
    expect(count()).toBe('2');
    expect(app.text('drill-message')).toBe(ADD_STRINGS.snapAlreadyUsed);
    await app.click('drill-undo');
    await app.tap(LAYER, 37, 9);
    expect(count()).toBe('2');
    expect(app.has('drill-message') ? app.text('drill-message') : '').toBe('');
  });
});

it('左右の端まで描いた範囲は、右の端と左の端が海岸線の同じ頂点に吸着しても配置でき、海岸線の頂点を全部共有する（B665）', async () => {
  const LONS = [-180, -90, 0, 90];
  const coast = LONS.map((lon) => [lon, 30] as const);
  const before = projectOf([face('A', { at: coast, side: N })].map(oneYear));
  const app = await open(before);
  await draw(app, [10, 70], coast);
  await app.hover(LAYER, 180, 30);
  expect(app.text('option-bar-next-step')).toBe(ADD_STRINGS.snapPreview('Aの名'));
  for (const [lon, lat] of [[180, 30], [180, 50], [90, 50], [0, 50], [-90, 50], [-180, 50]] as const) await app.tap(LAYER, lon, lat);
  expect(app.text('drill-vertex-count')).toBe('10');
  const made = await save(app);
  const root = domainOf(app);
  expect(cornersOf(root, made)).toMatchObject(cornersOf(before, 'A'));
  expect(worldLandDeg2(landAt(root, made, 1150)!)).toBeCloseTo(360 * 20, 6);
  expect(worldLandDeg2(landAt(root, 'A', 1150)!)).toBeCloseTo(360 * 40, 6);
});
