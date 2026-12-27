// B665: 地図の左右の端まで描いて極まで届く形を、極を先に通る順で描いても、海岸線から描いた順と同じ形で確定する。2 つ目の端が、
// 最初の端と同じ頂点に吸着しても断らない。面の追加・飛び地・穴あけの範囲で、クリックから保存までを通す。
//
//   npx vitest run src/ui/app-pole-first-b665.test.tsx
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FEATURE_KIND, type LeafFeature } from '../domain/feature';
import { projectsEqual, type DomainProject } from '../domain/persistence/index';
import { getVertex } from '../domain/vertex';
import { sameWorldLand, subtractWorldLand } from '../domain/world-ring/world-land';
import { circlingRing, type WorldArea } from '../domain/world-ring/world-ring';
import { ADD_STRINGS, shapeRejectionMessage } from './add/strings';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { Y, issues, preSave, project, reopen } from './fixtures-vanish-shape';
import { box, face, landAt, N, oneYear, S, type Face, type LonLat } from './fixtures-world-circling';
import { featuresAt, verticesAt } from './live-lookup';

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

/** 隣の国。(-180,-60) に頂点がある。 */
const EDGE = 'v-180/-60';
const NEIGHBOUR = box(170, -60, -180, -40);
const COAST: LonLat[] = [[-90, -70], [0, -58], [90, -68]];
const LAND: WorldArea = [{ outer: circlingRing(([[-180, -60], ...COAST] as LonLat[]).map(([lon, lat]) => ({ lon, lat })), S), holes: [] }];
/** 極をクリックする経度。左の端から始める順で書く。 */
const POLES: Record<string, readonly number[]> = {
  '左下と右下': [-180, 180], '右下と左下': [180, -180], '経度 0 度': [0], '経度 10 度': [10], '経度 -90 度と 90 度': [-90, 90], '左下だけ': [-180],
};
const ORDERS = Object.entries(POLES).flatMap(([name, poles]) => {
  const bottom = poles.map((lon): LonLat => [lon, -90]);
  return [
    [`左の端から・極は${name}`, [[-180, -60], ...bottom, [180, -60], ...[...COAST].reverse()]],
    [`右の端から・極は${name}`, [[180, -60], ...bottom, [-180, -60], ...COAST]],
  ] as [string, LonLat[]][];
});

const open = async (faces: readonly Face[]): Promise<AppBench> => {
  const app = await mountApp(() => harness.stores.at(-1) as never, project(faces.map(oneYear)));
  await app.moveTo(1000);
  await app.click('mode-view');
  return app;
};
const root = (app: AppBench): DomainProject => app.store.getState().domain;
const leafOf = (app: AppBench, name: string): LeafFeature => {
  const found = featuresAt(root(app), Y(1000)).find((f) => f.attributes.name === name || String(f.id) === name);
  if (found?.kind !== FEATURE_KIND.Leaf) throw new Error(`${name} が無い`);
  return found;
};
/** 海岸線の頂点の場所と、隣と共有する頂点の数。 */
function expectCoast(app: AppBench, leaf: LeafFeature, kind = 'territory'): void {
  const ring = leaf.shape.rings.find((r) => r.kind === kind && r.circlingSide === S)!;
  const at = ring.vertexIds.map((id) => getVertex(verticesAt(root(app), Y(1000)), id)!.coordinate);
  expect(at.map(({ lon, lat }) => `${String(lon)},${String(lat)}`).sort()).toEqual(['-180,-60', '-90,-70', '0,-58', '90,-68'].sort());
  expect(ring.vertexIds.map(String).filter((id) => id === EDGE)).toHaveLength(1);
}
function expectSound(app: AppBench): void {
  expect(issues(root(app))).toEqual([]);
  expect(preSave(reopen(root(app)))).toEqual([]);
  expect(projectsEqual(reopen(root(app)), root(app))).toBe(true);
}
async function save(app: AppBench): Promise<void> {
  act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '国' } }); });
  await app.click('add-save');
}

describe('極を先に通る順で描いた、左右の端まで届く形（B665）', () => {
  it.each(ORDERS)('面: %s', async (_, points) => {
    const app = await open([face('N', NEIGHBOUR)]);
    await app.click('tool-add.area');
    for (const [lon, lat] of points) await app.tap('add-input-layer', lon, lat);
    await app.key('Enter', { code: 'Enter' });
    await save(app);
    expectCoast(app, leafOf(app, '国'));
    expect(sameWorldLand(landAt(root(app), String(leafOf(app, '国').id))!, LAND)).toBe(true);
    expectSound(app);
  });

  it.each(ORDERS)('飛び地: %s', async (_, points) => {
    const app = await open([face('A', box(0, 5, 10, 10)), face('N', NEIGHBOUR)]);
    const before = landAt(root(app), 'A')!;
    await app.click('tool-edit.ring');
    for (const [lon, lat] of [[3, 7] as LonLat, ...points]) await app.tap('ring-edit-input-layer', lon, lat);
    await app.click('ring-edit-confirm');
    expectCoast(app, leafOf(app, 'A'));
    expect(sameWorldLand(landAt(root(app), 'A')!, [...before, ...LAND])).toBe(true);
    expectSound(app);
  });

  it.each(ORDERS)('穴あけの範囲: %s', async (_, points) => {
    const app = await open([face('A', { at: [], side: N }, [NEIGHBOUR]), face('N', NEIGHBOUR)]);
    const before = landAt(root(app), 'A')!;
    await app.click('tool-edit.drill');
    for (const [lon, lat] of [[3, 2] as LonLat, ...points]) await app.tap('drill-input-layer', lon, lat);
    await app.click('drill-confirm');
    await save(app);
    expectCoast(app, leafOf(app, '国'));
    const cut = subtractWorldLand(before, LAND);
    expect(cut.kind === 'ok' && sameWorldLand(landAt(root(app), 'A')!, cut.area)).toBe(true);
    expectSound(app);
  });

  it('同じ周で同じ頂点をもう一度通る点は、断る', async () => {
    const app = await open([face('N', NEIGHBOUR)]);
    await app.click('tool-add.area');
    for (const [lon, lat] of [[-180, -60], [-160, -70], [-170, -80], [180, -60]] as LonLat[]) await app.tap('add-input-layer', lon, lat);
    expect(document.body.textContent).toContain(ADD_STRINGS.snapAlreadyUsed);
    expect(app.text('add-vertex-count')).toBe('3');
  });

  it('極を通って同じ頂点へ戻るだけで、世界を回らない形は、確定のときに断る', async () => {
    const app = await open([face('N', NEIGHBOUR)]);
    const before = root(app);
    await app.click('tool-add.area');
    for (const [lon, lat] of [[-180, -60], [0, -90], [-160, -70], [180, -60]] as LonLat[]) await app.tap('add-input-layer', lon, lat);
    expect(app.text('add-vertex-count')).toBe('4');
    await app.key('Enter', { code: 'Enter' });
    expect(document.body.textContent).toContain(shapeRejectionMessage({ kind: 'self-intersecting' }));
    expect(app.has('add-name')).toBe(false);
    expect(root(app)).toBe(before);
  });

  it.each([
    ['飛び地', [face('A', box(0, 5, 10, 10)), face('N', NEIGHBOUR)], [3, 7]],
    ['穴', [face('A', { at: [], side: N }, [NEIGHBOUR]), face('N', NEIGHBOUR)], [3, 2]],
  ] as [string, Face[], LonLat][])('極を通って同じ頂点へ戻るだけの形は、%sでも確定しない', async (kind, faces, target) => {
    const app = await open(faces);
    const before = root(app);
    await app.click('tool-edit.ring');
    const points: LonLat[] = kind === '穴'
      ? [[-150, -65], [-180, -60], [0, -90], [-160, -70], [180, -60]]
      : [[-180, -60], [0, -90], [-160, -70], [180, -60]];
    for (const [lon, lat] of [target, ...points]) await app.tap('ring-edit-input-layer', lon, lat);
    expect(app.text('ring-edit-vertex-count')).toBe(String(points.length));
    await app.click('ring-edit-confirm');
    expect(app.text('ring-edit-message')).not.toBe('');
    expect(root(app)).toBe(before);
  });

  it('極を通って同じ頂点へ戻るだけの形は、穴あけの範囲でも確定しない', async () => {
    const app = await open([face('A', { at: [], side: N }, [NEIGHBOUR]), face('N', NEIGHBOUR)]);
    const before = root(app);
    await app.click('tool-edit.drill');
    for (const [lon, lat] of [[3, 2], [-180, -60], [0, -90], [-160, -70], [180, -60]] as LonLat[]) await app.tap('drill-input-layer', lon, lat);
    await app.click('drill-confirm');
    if (app.has('add-name')) await save(app);
    expect(app.text('drill-message')).not.toBe('');
    expect(root(app)).toBe(before);
  });
});
