// B671: ［穴・飛び地］で配置する頂点は、近くにある面情報の頂点へ吸着し、確定すると同じ頂点を共有する（要件定義書
// 原則 9・FR-30〜32。［面を追加］と同じ吸着・同じ共有）。App のツールを画面の入口から操作して確かめる。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { withAutoColorEnabled } from '../domain/attributes';
import { createCoordinate } from '../domain/coordinate';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { FEATURE_KIND, type Feature } from '../domain/feature';
import type { Vertex } from '../domain/vertex';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, getVertex } from '../domain/vertex';
import { ADD_STRINGS } from './add/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { loadedResponse, mountApp, type AppBench } from './fixtures-app-bench';
import { aggOf, leafOf, verts } from './fixtures-vanish-shape';
import { featureByIdAt, verticesAt } from './live-lookup';
import { LONGITUDE_SHIFT_TEXT } from './map/strings';
import { APP_STRINGS } from './shell/strings';
import type { SessionStore } from './state/store';
import { RING_BREAK_PHRASE_TEXT, RING_HIERARCHY_GATE_STRINGS } from './strings';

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

const CAL = getCalendar('gregorian');
type Tile = { readonly feature: Feature; readonly vertices: readonly Vertex[] };
type Entry = { readonly year: number; readonly tile: Tile };
type Point = readonly [number, number];

/**
 * 地物ごとの歴史の錨（年と、その年の面）からプロジェクトデータを作る。自動配色は切る（頂点を共有して隣り合うと、同じ
 * 色の隣の地物が塗り直されて記録が変わる。ここでは、形の確定が隣の記録を変えないことを確認する）。
 */
function project(...features: readonly (readonly [string, readonly Entry[]])[]): DomainProject {
  const plain = (feature: Feature): Feature => ({ ...feature, color: withAutoColorEnabled(feature.color, false) });
  return {
    ...buildEmptyProject(),
    histories: features.map(([id, entries]) =>
      history(id, entries.map((e) => ({ year: e.year, features: [plain(e.tile.feature)], vertices: [...e.tile.vertices] }))),
    ),
  };
}

async function open(root: DomainProject, year: number, savedManifests?: unknown[]): Promise<AppBench> {
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    root,
    savedManifests === undefined
      ? undefined
      : (bench) => {
          const capture = async ({ manifest }: { readonly manifest: unknown }) => {
            savedManifests.push(manifest);
            return { ok: true as const, path: '/tmp/bench.gimoza' };
          };
          Object.assign(bench.api, { save: capture, saveAs: capture });
        },
  );
  await app.moveTo(year);
  await app.click('mode-view');
  return app;
}

/** 確定の後の記録に、データ整合性チェックの不整合も知らせも無いこと。 */
function expectClean(root: DomainProject): void {
  const checked = checkConsistency(root, CAL);
  expect(checked.inconsistencies).toEqual([]);
  expect(checked.notices ?? []).toEqual([]);
}

/** ［穴・飛び地］で、`face` の位置の面を選び、`points` を順に配置する（確定はしない）。 */
async function drawRing(app: AppBench, face: Point, points: readonly Point[]): Promise<void> {
  if (!app.has('ring-edit-input-layer')) await app.click('tool-edit.ring');
  await app.tap('ring-edit-input-layer', face[0], face[1]);
  for (const [lon, lat] of points) await app.tap('ring-edit-input-layer', lon, lat);
}

/** 地図の上の道具の入力層を、キーを押したまま地理座標でクリックする。 */
async function tapHolding(lon: number, lat: number, init: { readonly ctrlKey: boolean }): Promise<void> {
  const hook = (window as unknown as {
    readonly __E2E__: { readonly screenToWorld: (x: number, y: number) => { readonly lon: number; readonly lat: number } };
  }).__E2E__;
  const origin = hook.screenToWorld(0, 0);
  const right = hook.screenToWorld(100, 0);
  const down = hook.screenToWorld(0, 100);
  const at = {
    clientX: ((lon - origin.lon) * 100) / (right.lon - origin.lon),
    clientY: ((lat - origin.lat) * 100) / (down.lat - origin.lat),
  };
  const layer = screen.getByTestId('ring-edit-input-layer');
  act(() => {
    fireEvent.pointerDown(layer, { button: 0, buttons: 1, pointerId: 1, ...at, ...init });
  });
  act(() => {
    fireEvent.pointerUp(layer, { button: 0, pointerId: 1, ...at, ...init });
  });
}

/** その年の面の輪を「種類・頂点の番号・座標」で読む。 */
function ringsOf(root: DomainProject, id: string, year: number): readonly (readonly [string, readonly string[], readonly string[]])[] {
  const at = timePointYear(year);
  const feature = featureByIdAt(root, at, fid(id));
  if (feature?.kind !== FEATURE_KIND.Leaf) throw new Error(`${id} は ${String(year)} 年に面情報として存在しない`);
  const store = verticesAt(root, at);
  return feature.shape.rings.map((ring) => [
    ring.kind,
    ring.vertexIds.map(String),
    ring.vertexIds.map((v) => {
      const c = getVertex(store, v)?.coordinate;
      return c === undefined ? '?' : `${String(c.lon)},${String(c.lat)}`;
    }),
  ]);
}

const historyOf = (root: DomainProject, id: string) => root.histories.find((h) => h.featureId === fid(id));
const domainOf = (app: AppBench): DomainProject => app.store.getState().domain;
const saved = (root: DomainProject): string => JSON.stringify(serialize(root));

/** 面 a（0〜40 度）と、離れた隣の面 c（経度 60〜70 度・緯度 0〜10 度）。 */
const twoFaces = (): DomainProject =>
  project(
    ['a', [{ year: 1000, tile: leafTile('a', 0, 0, 40, 40) }]],
    ['c', [{ year: 1000, tile: leafTile('c', 60, 0, 10, 10) }]],
  );

describe('B671: ［穴・飛び地］で配置する頂点は既存の頂点へ吸着し、確定すると共有頂点になる', () => {
  it('隣の面の角の近くに配置した飛び地の頂点は、隣の頂点と同じ頂点になる。隣の記録は変わらない', async () => {
    const app = await open(twoFaces(), 1150);
    const start = domainOf(app);
    await drawRing(app, [5, 5], [[51, 1], [59, 1], [59, 9], [51, 9]]);
    await app.click('ring-edit-confirm');
    expect(app.text('ring-edit-message')).toBe('');

    const after = domainOf(app);
    const rings = ringsOf(after, 'a', 1150);
    expect(rings).toHaveLength(2);
    expect(rings[1]![0]).toBe('territory');
    expect(rings[1]![2]).toEqual(['51,1', '60,0', '60,10', '51,9']);
    // (60,0) と (60,10) は隣 c の頂点そのもの。
    expect(rings[1]![1][1]).toBe('v-c-0');
    expect(rings[1]![1][2]).toBe('v-c-3');
    // 隣の記録は触らない（歴史の錨も増えない）。
    expect(historyOf(after, 'c')).toEqual(historyOf(start, 'c'));
    expect(historyOf(after, 'c')!.series.entries).toHaveLength(1);
    // 確定の前の年は変わらない。
    expect(ringsOf(after, 'a', 1100)).toHaveLength(1);
    const checked = checkConsistency(after, CAL);
    expect(checked.inconsistencies).toEqual([]);
    expect(checked.notices ?? []).toEqual([]);
    expect(app.text('statusbar-result')).toContain(APP_STRINGS.ringAddedWithSharedVertices(2));

    // 元に戻す・やり直し。
    const committed = saved(after);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(saved(domainOf(app))).toBe(saved(start));
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expect(saved(domainOf(app))).toBe(committed);
  });

  it('グリッドスナップを入れても、隣の頂点の近くに配置した点は隣の頂点へ吸着する（頂点が優先。不具合の再現の手順）', async () => {
    const app = await open(twoFaces(), 1150);
    await app.click('tool-edit.ring');
    await app.click('ring-edit-gridsnap');
    await drawRing(app, [5, 5], [[51, 1], [59, 1], [59, 9], [51, 9]]);
    await app.click('ring-edit-confirm');
    const rings = ringsOf(domainOf(app), 'a', 1150);
    // 隣から遠い 2 点はグリッド（10 度）へ、隣の頂点の近くの 2 点は隣の頂点へ。
    expect(rings[1]![2]).toEqual(['50,0', '60,0', '60,10', '50,10']);
    expect(rings[1]![1].slice(1, 3)).toEqual(['v-c-0', 'v-c-3']);
    expectClean(domainOf(app));
  });

  it('カーソルが既存の頂点の近くにある間、吸着先の地物の名前を案内する', async () => {
    const app = await open(twoFaces(), 1150);
    await drawRing(app, [5, 5], [[51, 1]]);
    await app.hover('ring-edit-input-layer', 59, 1);
    expect(app.text('option-bar-next-step')).toBe(ADD_STRINGS.snapPreview('leaf-c'));
    // カーソルを動かさずに Ctrl を押すと案内が消え、離すと戻る。
    act(() => {
      fireEvent.keyDown(window, { key: 'Control', ctrlKey: true });
    });
    expect(app.text('option-bar-next-step')).not.toBe(ADD_STRINGS.snapPreview('leaf-c'));
    act(() => {
      fireEvent.keyUp(window, { key: 'Control', ctrlKey: false });
    });
    expect(app.text('option-bar-next-step')).toBe(ADD_STRINGS.snapPreview('leaf-c'));
    // 「吸着」の設定で頂点の吸着を切ると、その場で案内が消える。
    await app.click('option-snap-button');
    await app.click('snap-vertex');
    expect(app.text('option-bar-next-step')).not.toBe(ADD_STRINGS.snapPreview('leaf-c'));
    await app.click('snap-vertex');
    await app.hover('ring-edit-input-layer', 59, 1);
    expect(app.text('option-bar-next-step')).toBe(ADD_STRINGS.snapPreview('leaf-c'));
    await app.hover('ring-edit-input-layer', 55, 20);
    expect(app.text('option-bar-next-step')).not.toBe(ADD_STRINGS.snapPreview('leaf-c'));
  });

  it('Ctrl を押したまま配置した頂点と、吸着を切って配置した頂点は、クリックした座標の新しい頂点になる', async () => {
    const app = await open(twoFaces(), 1150);
    await drawRing(app, [5, 5], [[51, 1]]);
    await tapHolding(59, 1, { ctrlKey: true });
    await app.flush();
    act(() => {
      app.store.getState().setSnapSettings({ enabled: false });
    });
    await app.tap('ring-edit-input-layer', 59, 9);
    await app.click('ring-edit-confirm');
    const rings = ringsOf(domainOf(app), 'a', 1150);
    expect(rings[1]![2]).toEqual(['51,1', '59,1', '59,9']);
    expect(rings[1]![1].filter((id) => id.startsWith('v-c-'))).toEqual([]);
    expect(app.text('statusbar-result')).not.toContain(APP_STRINGS.ringAddedWithSharedVertices(1));
  });

  it('この輪でもう使った頂点へは、もう一度吸着して配置できない（同じ輪が同じ頂点を 2 回引かない。FR-32）', async () => {
    const app = await open(twoFaces(), 1150);
    await drawRing(app, [5, 5], [[51, 1], [59, 1]]);
    expect(app.text('ring-edit-vertex-count')).toBe('2');
    await app.tap('ring-edit-input-layer', 61, -1);
    expect(app.text('ring-edit-vertex-count')).toBe('2');
    expect(app.text('ring-edit-message')).toBe(ADD_STRINGS.snapAlreadyUsed);
    // ［1 つ戻す］で吸着した頂点を戻せば、同じ頂点へ配置し直せる。
    await app.click('ring-edit-undo');
    await app.tap('ring-edit-input-layer', 61, -1);
    expect(app.text('ring-edit-vertex-count')).toBe('2');
    expect(app.text('ring-edit-message')).toBe('');
  });

  it('穴の中に追加する飛び地は、穴の頂点へ吸着すると、穴と同じ頂点を引く（同じ地物の別の輪）', async () => {
    const app = await open(project(['a', [{ year: 1000, tile: leafTile('a', 0, 0, 60, 60) }]]), 1150);
    // 穴は、吸着を切って面の内側に配置する。
    act(() => {
      app.store.getState().setSnapSettings({ vertex: false });
    });
    await drawRing(app, [5, 5], [[15, 15], [45, 15], [45, 45], [15, 45]]);
    await app.click('ring-edit-confirm');
    const hole = ringsOf(domainOf(app), 'a', 1150)[1]!;
    expect(hole[0]).toBe('hole');
    act(() => {
      app.store.getState().setSnapSettings({ vertex: true });
    });
    await drawRing(app, [5, 5], [[30, 30], [16, 16], [30, 22]]);
    await app.click('ring-edit-confirm');
    expect(app.text('ring-edit-message')).toBe('');
    const rings = ringsOf(domainOf(app), 'a', 1150);
    expect(rings).toHaveLength(3);
    expect(rings[2]![0]).toBe('territory');
    expect(rings[2]![2]).toEqual(['30,30', '15,15', '30,22']);
    expect(rings[2]![1][1]).toBe(hole[1][0]);
    expectClean(domainOf(app));
    expect(app.text('statusbar-result')).toContain(APP_STRINGS.ringAddedWithSharedVertices(1));
  });

  it('日付変更線をまたぐ飛び地は、地図の中心の経度によらず、線の向こうの隣の頂点を共有する', async () => {
    /** 経度 150〜165 度の面 a と、線の向こう（経度 185〜195 度）の隣 c。a の飛び地を 172〜185 度に追加する。 */
    const draw = async (preset: string, lonOnMap: (lon: number) => number, cWest = 185) => {
      const app = await open(
        project(
          ['a', [{ year: 1000, tile: leafTile('a', 150, 0, 15, 15) }]],
          ['c', [{ year: 1000, tile: leafTile('c', cWest, 0, 10, 10) }]],
        ),
        1150,
      );
      act(() => {
        fireEvent.click(screen.getByRole('button', { name: preset }));
      });
      await app.flush();
      const at = ([lon, lat]: Point): Point => [lonOnMap(lon), lat];
      await drawRing(app, at([155, 5]), ([[172, 2], [184, 1], [184, 9], [172, 8]] as const).map(at));
      await app.click('ring-edit-confirm');
      expect(app.text('ring-edit-message')).toBe('');
      const root = domainOf(app);
      expectClean(root);
      const rings = ringsOf(root, 'a', 1150);
      cleanup();
      return rings;
    };
    const split = await draw(LONGITUDE_SHIFT_TEXT.presetPrimeMeridian, (lon) => (lon > 180 ? lon - 360 : lon));
    expect(split).toHaveLength(2);
    expect(split[1]![1].slice(1, 3)).toEqual(['v-c-0', 'v-c-3']);
    expect(split[1]![2]).toEqual(['172,2', '185,0', '185,10', '172,8']);
    expect(split).toEqual(await draw(LONGITUDE_SHIFT_TEXT.presetPacific, (lon) => lon));
    // 隣 c の頂点が、保存の形（経度 -175〜-165 度）で記録されている場合。吸着した頂点の体は隣の記録のまま。
    for (const [preset, lonOnMap] of [
      [LONGITUDE_SHIFT_TEXT.presetPrimeMeridian, (lon: number) => (lon > 180 ? lon - 360 : lon)],
      [LONGITUDE_SHIFT_TEXT.presetPacific, (lon: number) => lon],
    ] as const) {
      const folded = await draw(preset, lonOnMap, -175);
      expect(folded[1]![1].slice(1, 3)).toEqual(['v-c-0', 'v-c-3']);
      expect(folded[1]![2]).toEqual(['172,2', '-175,0', '-175,10', '172,8']);
    }
  });

  it('直轄領を持つ上位領域の下位領域に追加する飛び地も、隣の頂点を共有する。上位領域と直轄領の記録は変わらない', async () => {
    const z1 = leafOf('z1', ['z0', 'z1', 'z2', 'z3'], { parent: 'Z' });
    const zd = leafOf('zd', ['z1', 'd1', 'd2', 'z2'], { parent: 'Z', directDomain: true });
    const n = leafTile('n', 60, 0, 10, 20);
    const bodies = verts([['z0', 0, 0], ['z1', 20, 0], ['z2', 20, 20], ['z3', 0, 20], ['d1', 40, 0], ['d2', 40, 20]]);
    const plain = (feature: Feature): Feature => ({ ...feature, color: withAutoColorEnabled(feature.color, false) });
    const root: DomainProject = {
      ...buildEmptyProject(),
      histories: [
        history('Z', [{ year: 1000, features: [plain(aggOf('Z'))], vertices: [] }]),
        history('z1', [{ year: 1000, features: [plain(z1)], vertices: bodies.slice(0, 4) }]),
        history('zd', [{ year: 1000, features: [plain(zd)], vertices: [bodies[1]!, bodies[4]!, bodies[5]!, bodies[2]!] }]),
        history('n', [{ year: 1000, features: [plain(n.feature)], vertices: [...n.vertices] }]),
      ],
    };
    const app = await open(root, 1150);
    expect(app.has('repair-dialog')).toBe(false);
    const start = domainOf(app);
    await drawRing(app, [5, 5], [[50, 10], [59, 1], [59, 19]]);
    await app.click('ring-edit-confirm');
    expect(app.text('ring-edit-message')).toBe('');
    const after = domainOf(app);
    const rings = ringsOf(after, 'z1', 1150);
    expect(rings).toHaveLength(2);
    expect(rings[1]![1].slice(1)).toEqual(['v-n-0', 'v-n-3']);
    for (const id of ['Z', 'zd', 'n']) expect(historyOf(after, id)).toEqual(historyOf(start, id));
    expectClean(after);

    // 下位領域を表示する深さにすると、直轄領の頂点へも吸着する（集約地物を 1 つの面として表示している間は、下位領域の
    // 頂点は吸着の候補にならない。追加ツールと同じ）。
    act(() => {
      app.store.getState().setGlobalDepth(1);
    });
    await app.flush();
    await drawRing(app, [5, 5], [[50, -20], [41, -1], [45, -30]]);
    await app.click('ring-edit-confirm');
    expect(app.text('ring-edit-message')).toBe('');
    const deeper = domainOf(app);
    expect(ringsOf(deeper, 'z1', 1150)[2]![1][1]).toBe('d1');
    expect(ringsOf(deeper, 'z1', 1150)[2]![2]).toEqual(['50,-20', '40,0', '45,-30']);
    for (const id of ['Z', 'zd', 'n']) expect(historyOf(deeper, id)).toEqual(historyOf(start, id));
    expectClean(deeper);
  });

  it('吸着先がより新しい年に動く記録では、足した輪もその年から一緒に動く。保存して開き直しても同じ記録になる', async () => {
    const c = leafTile('c', 60, 0, 10, 10);
    const cLater: Tile = {
      feature: c.feature,
      vertices: c.vertices.map((v) => (String(v.id) === 'v-c-0' ? createVertex(v.id, createCoordinate(58, -4)) : v)),
    };
    const savedManifests: unknown[] = [];
    const app = await open(
      project(
        ['a', [{ year: 1000, tile: leafTile('a', 0, 0, 40, 40) }]],
        ['c', [{ year: 1000, tile: c }, { year: 1200, tile: cLater }]],
      ),
      1150,
      savedManifests,
    );
    await drawRing(app, [5, 5], [[51, 1], [59, 1], [59, 9], [51, 9]]);
    await app.click('ring-edit-confirm');
    const after = domainOf(app);
    expect(ringsOf(after, 'a', 1150)[1]![2]).toEqual(['51,1', '60,0', '60,10', '51,9']);
    expect(ringsOf(after, 'a', 1200)[1]![2]).toEqual(['51,1', '58,-4', '60,10', '51,9']);
    expect(ringsOf(after, 'a', 1200)[1]![1][1]).toBe('v-c-0');
    expectClean(after);

    // 保存して開き直す。保存の前の確認も、開くときの修復の確認も出ない。
    await app.key('s', { ctrlKey: true, code: 'KeyS' });
    await waitFor(() => expect(app.has('overwrite-confirm') || app.has('pre-save-confirm') || savedManifests.length === 1).toBe(true));
    if (app.has('overwrite-confirm')) await app.click('overwrite-confirm');
    expect(app.has('pre-save-confirm')).toBe(false);
    await waitFor(() => expect(savedManifests).toHaveLength(1));
    app.api.next = async () => ({ ...loadedResponse(after), manifest: savedManifests[0] as never });
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
    await waitFor(() => expect(domainOf(app)).not.toBe(after));
    expect(app.has('repair-dialog')).toBe(false);
    expect(saved(domainOf(app))).toBe(saved(after));
  });

  it('別の面と重なる飛び地は、重なりの解決を通っても、吸着した隣の頂点を共有したまま確定する', async () => {
    const app = await open(
      project(
        ['a', [{ year: 1000, tile: leafTile('a', 0, 0, 40, 40) }]],
        ['c', [{ year: 1000, tile: leafTile('c', 60, 0, 10, 10) }]],
        ['b', [{ year: 1000, tile: leafTile('b', 45, 20, 10, 10) }]],
      ),
      1150,
    );
    const start = domainOf(app);
    await drawRing(app, [5, 5], [[50, 14], [59, 1], [59, 9], [50, 26]]);
    await app.click('ring-edit-confirm');
    expect(app.has('conflict-dialog')).toBe(true);
    // 1 つ目の選択肢（面 a を残す）を選んで適用する。
    act(() => {
      fireEvent.click(document.querySelector('[data-testid="conflict-dialog"] [data-testid^="policy-"]')!);
    });
    await app.flush();
    await app.click('conflict-apply');
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(false));
    const after = domainOf(app);
    const rings = ringsOf(after, 'a', 1150);
    // 残した面 a の飛び地には、削った面 b の新しい角が一直線上の頂点として入る（重なりの解決の決まり）。配置した 4 点と、
    // 隣 c と共有する 2 つの頂点はそのまま。
    const placed = ['50,14', '60,0', '60,10', '50,26'];
    expect(rings[1]![2].filter((at) => placed.includes(at))).toEqual(placed);
    expect(rings[1]![1].slice(1, 3)).toEqual(['v-c-0', 'v-c-3']);
    expect(historyOf(after, 'c')).toEqual(historyOf(start, 'c'));
    expectClean(after);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(saved(domainOf(app))).toBe(saved(start));
  });

  it('吸着先がより新しい年に遠くにあり、足した輪の辺が経度の差 180 度以上になる形は、その年を言って確定しない（追加ツールと同じ）', async () => {
    const c = leafTile('c', 60, 0, 10, 10);
    const cLater: Tile = {
      feature: c.feature,
      vertices: c.vertices.map((v) => (String(v.id) === 'v-c-0' ? createVertex(v.id, createCoordinate(-125, 0)) : v)),
    };
    const app = await open(
      project(
        ['a', [{ year: 1000, tile: leafTile('a', 0, 0, 40, 40) }]],
        ['c', [{ year: 1000, tile: c }, { year: 1200, tile: cLater }]],
      ),
      1150,
    );
    const start = domainOf(app);
    await drawRing(app, [5, 5], [[51, 1], [59, 1], [59, 9], [51, 9]]);
    await app.click('ring-edit-confirm');
    expect(domainOf(app)).toBe(start);
    expect(app.text('ring-edit-message')).toBe(
      RING_HIERARCHY_GATE_STRINGS.refusedCreate(
        RING_BREAK_PHRASE_TEXT.longEdge,
        RING_HIERARCHY_GATE_STRINGS.where('leaf-a', '1200年'),
      ),
    );
    // 配置した頂点は残る（修正して確定し直せる）。
    expect(app.text('ring-edit-vertex-count')).toBe('4');
  });

  it('直轄領だけが残った国でも、足した飛び地の辺がより新しい年に経度の差 180 度以上になる形は確定しない', async () => {
    const c = leafTile('c', 60, 30, 10, 10);
    const cLater: Tile = {
      feature: c.feature,
      vertices: c.vertices.map((v) => (String(v.id) === 'v-c-0' ? createVertex(v.id, createCoordinate(-129, 30)) : v)),
    };
    const corners = ['d0', 'd1', 'd2', 'd3'];
    const d: Tile = {
      feature: leafOf('d', corners, { parent: 'p', directDomain: true }),
      vertices: verts([['d0', 10, 0], ['d1', 20, 0], ['d2', 20, 10], ['d3', 10, 10]]),
    };
    const app = await open(
      project(
        ['p', [{ year: 1000, tile: { feature: aggOf('p'), vertices: [] } }]],
        ['d', [{ year: 1000, tile: d }]],
        ['c', [{ year: 1000, tile: c }, { year: 1500, tile: cLater }]],
      ),
      1300,
    );
    const start = domainOf(app);
    expect(featureByIdAt(start, timePointYear(1300), fid('p'))?.kind).toBe(FEATURE_KIND.Leaf);
    await drawRing(app, [15, 5], [[51, 21], [59, 31], [51, 25]]);
    await app.click('ring-edit-confirm');
    expect(domainOf(app)).toBe(start);
    expect(app.text('ring-edit-message')).toBe(
      RING_HIERARCHY_GATE_STRINGS.refusedCreate(
        RING_BREAK_PHRASE_TEXT.longEdge,
        RING_HIERARCHY_GATE_STRINGS.where(featureByIdAt(start, timePointYear(1500), fid('p'))!.attributes.name, '1500年'),
      ),
    );
  });

  describe('1 点目は、対象の面情報自身の頂点へ吸着しない', () => {
    it('自分の外周の頂点の近くから配置し始めた穴は、クリックした位置から始まり、確定できる', async () => {
      const app = await open(project(['a', [{ year: 1000, tile: leafTile('a', 0, 0, 60, 60) }]]), 1150);
      await drawRing(app, [30, 30], []);
      // 1 点目の位置では、吸着の予告を表示しない。
      await app.hover('ring-edit-input-layer', 3, 3);
      expect(app.text('option-bar-next-step')).not.toBe(ADD_STRINGS.snapPreview('leaf-a'));
      await app.tap('ring-edit-input-layer', 3, 3);
      await app.tap('ring-edit-input-layer', 20, 5);
      await app.tap('ring-edit-input-layer', 5, 20);
      await app.click('ring-edit-confirm');
      expect(app.text('ring-edit-message')).toBe('');
      const rings = ringsOf(domainOf(app), 'a', 1150);
      expect(rings).toHaveLength(2);
      expect(rings[1]![0]).toBe('hole');
      expect(rings[1]![2]).toEqual(['3,3', '20,5', '5,20']);
      expectClean(domainOf(app));
    });

    it('2 点目からは、自分の外周の頂点へ吸着する（穴が外周の頂点を共有する）', async () => {
      const app = await open(project(['a', [{ year: 1000, tile: leafTile('a', 0, 0, 60, 60) }]]), 1150);
      await drawRing(app, [30, 30], [[20, 20]]);
      await app.hover('ring-edit-input-layer', 1, 1);
      expect(app.text('option-bar-next-step')).toBe(ADD_STRINGS.snapPreview('leaf-a'));
      await app.tap('ring-edit-input-layer', 1, 1);
      await app.tap('ring-edit-input-layer', 20, 10);
      await app.click('ring-edit-confirm');
      expect(app.text('ring-edit-message')).toBe('');
      const rings = ringsOf(domainOf(app), 'a', 1150);
      expect(rings[1]![2]).toEqual(['20,20', '0,0', '20,10']);
      expect(rings[1]![1][1]).toBe('v-a-0');
    });

    it('隣の面情報の頂点へは、1 点目も吸着する。隣と共有している自分の頂点へは吸着しない', async () => {
      // a（0〜40 度）と、a の東の辺を共有する b（40〜60 度。(40,0)・(40,40) は a の頂点）、離れた c（70〜80 度）。
      const a = leafTile('a', 0, 0, 40, 40);
      const world = (): DomainProject =>
        project(
          ['a', [{ year: 1000, tile: a }]],
          ['b', [{ year: 1000, tile: leafTile('b', 40, 0, 20, 40, undefined, [a]) }]],
          ['c', [{ year: 1000, tile: leafTile('c', 70, 0, 10, 10) }]],
        );
      // 1 点目が隣 c の頂点 (70,10) の近く: 吸着する。
      const first = await open(world(), 1150);
      await drawRing(first, [5, 5], []);
      await first.hover('ring-edit-input-layer', 69, 12);
      expect(first.text('option-bar-next-step')).toBe(ADD_STRINGS.snapPreview('leaf-c'));
      await first.tap('ring-edit-input-layer', 69, 12);
      await first.tap('ring-edit-input-layer', 80, 20);
      await first.tap('ring-edit-input-layer', 66, 20);
      await first.click('ring-edit-confirm');
      expect(first.text('ring-edit-message')).toBe('');
      expect(ringsOf(domainOf(first), 'a', 1150)[1]![1][0]).toBe('v-c-3');
      cleanup();
      // 1 点目が、a と b が共有する頂点 (40,40) の近く: a 自身の頂点なので吸着しない。
      const second = await open(world(), 1150);
      await drawRing(second, [5, 5], []);
      await second.hover('ring-edit-input-layer', 41, 42);
      expect(second.text('option-bar-next-step')).not.toBe(ADD_STRINGS.snapPreview('leaf-a'));
      expect(second.text('option-bar-next-step')).not.toBe(ADD_STRINGS.snapPreview('leaf-b'));
      await second.tap('ring-edit-input-layer', 41, 42);
      await second.tap('ring-edit-input-layer', 50, 55);
      await second.tap('ring-edit-input-layer', 30, 55);
      await second.click('ring-edit-confirm');
      expect(second.text('ring-edit-message')).toBe('');
      expect(ringsOf(domainOf(second), 'a', 1150)[1]![2]).toEqual(['41,42', '50,55', '30,55']);
    });
  });

  it('同じ面情報の別の輪の辺の両端へ吸着した飛び地には、その辺の途中の頂点も同じ頂点として入る', async () => {
    // 穴の南の辺 (15,15)–(45,15) の途中に頂点 (30,15) がある面。穴は吸着を切って配置する。
    const app = await open(project(['a', [{ year: 1000, tile: leafTile('a', 0, 0, 60, 60) }]]), 1150);
    act(() => {
      app.store.getState().setSnapSettings({ vertex: false });
    });
    await drawRing(app, [5, 5], [[15, 15], [30, 15], [45, 15], [45, 45], [15, 45]]);
    await app.click('ring-edit-confirm');
    const hole = ringsOf(domainOf(app), 'a', 1150)[1]!;
    act(() => {
      app.store.getState().setSnapSettings({ vertex: true });
    });
    await drawRing(app, [5, 5], [[30, 30], [16, 16], [44, 16]]);
    await app.click('ring-edit-confirm');
    expect(app.text('ring-edit-message')).toBe('');
    const rings = ringsOf(domainOf(app), 'a', 1150);
    expect(rings[2]![2]).toEqual(['30,30', '15,15', '30,15', '45,15']);
    expect(rings[2]![1].slice(1)).toEqual(hole[1].slice(0, 3));
    expect(rings[1]).toEqual(hole);
    expectClean(domainOf(app));
  });
});
