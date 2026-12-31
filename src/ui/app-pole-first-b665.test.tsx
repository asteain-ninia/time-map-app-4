// B665: 地図の左右の端まで描いて極まで届く形を、極を先に通る順で描いても、海岸線から描いた順と同じ形で確定する。2 つ目の端が、
// 最初の端と同じ頂点に吸着しても断らない。面の追加・飛び地・穴あけの範囲で、クリックから保存までを通す。
//
//   npx vitest run src/ui/app-pole-first-b665.test.tsx
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FEATURE_KIND, type LeafFeature } from '../domain/feature';
import { projectsEqual, type DomainProject } from '../domain/persistence/index';
import { getVertex } from '../domain/vertex';
import { sameWorldLand, subtractWorldLand } from '../domain/world-ring/world-land';
import { circlingRing, worldAreaDeg2, type WorldArea } from '../domain/world-ring/world-ring';
import { SHAPE_REJECT } from '../domain/add/index';
import { ADD_STRINGS, shapeRejectionMessage } from './add/strings';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { Y, issues, preSave, project, reopen } from './fixtures-vanish-shape';
import { box, face, landAt, N, oneYear, S, type Face, type LonLat } from './fixtures-world-circling';
import { featuresAt, verticesAt } from './live-lookup';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => {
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
  const app = await mountApp(latestStore, project(faces.map(oneYear)));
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


describe('両極に届く2本の海岸線で始点と同じ角を通る', () => {
  const points: LonLat[] = [[0,-79],[19,-90],[-12.3071156,-86],[-47,-83.5556034],[0,-79],[0,-52],[-58.7551773,-2],[22,90],[10,-52]];
  const neighbor=face('N',{ at:[[0,-79],[60,-80],[60,-70]] });
  it.each([
    { name: '正順', at: points, faces: [] },
    { name: '逆順', at: [points[0]!,...points.slice(1).reverse()], faces: [] },
    { name: '始点を共有する', at: points, faces: [neighbor] },
    { name: '別の同位置点も通る', at: [...points.slice(0,-1),[0,-52] as LonLat], faces: [] },
  ])('$name: 海岸線をつなぎ替えて確定せず、入力を残して断る', async ({at,faces}) => {
    const app=await open(faces);
    const before=root(app);
    await app.click('tool-add.area');
    for (const [lon,lat] of at) await app.tap('add-input-layer',lon,lat);
    expect(app.text('add-vertex-count')).toBe('9');
    await app.key('Enter',{code:'Enter'});
    expect(app.has('add-name')).toBe(false);
    expect(app.text('add-message')).toBe(shapeRejectionMessage({kind:SHAPE_REJECT.SelfIntersecting}));
    expect(app.text('add-vertex-count')).toBe('9');
    expect(projectsEqual(root(app),before)).toBe(true);
  });
  it('飛び地: 海岸線をつなぎ替えて追加せず、9点を残して断る', async () => {
    const app=await open([face('A',box(40,0,50,10))]);
    const before=root(app);
    await app.click('tool-edit.ring');
    await app.tap('ring-edit-input-layer',45,5);
    for (const [lon,lat] of points) await app.tap('ring-edit-input-layer',lon,lat);
    expect(app.text('ring-edit-vertex-count')).toBe('9');
    await app.click('ring-edit-confirm');
    expect(projectsEqual(root(app),before)).toBe(true);
    expect(app.text('ring-edit-message')).toContain('輪郭が自分自身と交わる');
    expect(app.text('ring-edit-vertex-count')).toBe('9');
  });
  it('穴あけ: 名前を入れてからも、海岸線をつなぎ替えて保存せず、9点を残す', async () => {
    const app=await open([face('A',{at:[],side:N})]);
    const before=root(app);
    await app.click('tool-edit.drill');
    await app.tap('drill-input-layer',45,5);
    for (const [lon,lat] of points) await app.tap('drill-input-layer',lon,lat);
    expect(app.text('drill-vertex-count')).toBe('9');
    await app.click('drill-confirm');
    // 穴あけは既存どおり、名前を入れた後の保存で形を拒否する。
    await save(app);
    expect(projectsEqual(root(app),before)).toBe(true);
    expect(app.text('drill-rejected')).toContain('指定領域の輪郭が自分自身と交わっています');
    expect(app.text('drill-vertex-count')).toBe('9');
  });
  it('初めから別の海岸線に同じ角を置かなければ、描いた形で確定し保存できる',async()=>{
    const app=await open([]);
    await app.click('tool-add.area');
    for(const [lon,lat] of points.filter((_,i)=>i!==4))await app.tap('add-input-layer',lon,lat);
    expect(app.text('add-vertex-count')).toBe('8');
    await app.key('Enter',{code:'Enter'});
    await save(app);
    const land=landAt(root(app),String(leafOf(app,'国').id))!;
    expect(worldAreaDeg2(land)).toBeCloseTo(9473.7990642,5);
    expectSound(app);
  });
});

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
});

/** 極に触れる普通の面。最初の点 (-20,50) から描く。南極側は、緯度の正負を入れ替える。 */
const CAPS: [string, LonLat[]][] = Object.entries({
  '極の点が 2 つ': [[-20, 50], [20, 50], [20, 90], [-20, 90]],
  '極の点が 1 つ': [[-20, 50], [20, 50], [0, 90]],
  '極を途中で通る': [[-20, 50], [20, 50], [20, 90], [-40, 70]],
  '極を先に通る': [[-20, 50], [0, 90], [20, 50]],
} as Record<string, LonLat[]>).flatMap(([name, points]) => [
  [`${name}・北極`, points] as [string, LonLat[]],
  [`${name}・南極`, points.map(([lon, lat]): LonLat => [lon, -lat])] as [string, LonLat[]],
]);
/** 最初の点が、隣の頂点に吸着するかしないか。 */
const CLOSED = CAPS.flatMap(([name, points]) => [true, false].map((snapped) => [name, snapped, points] as [string, boolean, LonLat[]]));

describe('極に触れる普通の面を、最初の点をもう一度クリックして閉じる（B665）', () => {
  /** 隣の国。最初の点と 2 つ目の点の場所に頂点がある。 */
  const beside = (points: readonly LonLat[], snapped: boolean): Face[] =>
    snapped ? [face('N', points[0]![1] > 0 ? box(-20, 40, 20, 50) : box(-20, -50, 20, -40))] : [];
  const landOf = (points: LonLat[]): WorldArea => landAt(project([oneYear(face('E', { at: points }))]), 'E')!;
  const vertexAt = ([lon, lat]: LonLat): string => `v${String(lon)}/${String(lat)}`;
  const expectClosed = (app: AppBench, id: string, land: WorldArea, points: LonLat[], snapped: boolean): void => {
    expect(sameWorldLand(landAt(root(app), id)!, land)).toBe(true);
    const ids = leafOf(app, id).shape.rings.flatMap((r) => r.vertexIds.map(String));
    expect(ids.filter((v) => v === vertexAt(points[0]!))).toHaveLength(snapped ? 1 : 0);
    expectSound(app);
  };

  it.each(CLOSED)('面: %s・吸着 %s', async (_, snapped, points) => {
    const app = await open(beside(points, snapped));
    await app.click('tool-add.area');
    for (const [lon, lat] of [...points, points[0]!]) await app.tap('add-input-layer', lon, lat);
    expect(app.text('add-vertex-count')).toBe(String(points.length + 1));
    await app.key('Enter', { code: 'Enter' });
    await save(app);
    expectClosed(app, String(leafOf(app, '国').id), landOf(points), points, snapped);
  });

  it.each(CLOSED)('飛び地: %s・吸着 %s', async (_, snapped, points) => {
    const app = await open([face('A', box(0, 5, 10, 10)), ...beside(points, snapped)]);
    const before = landAt(root(app), 'A')!;
    await app.click('tool-edit.ring');
    for (const [lon, lat] of [[3, 7] as LonLat, ...points, points[0]!]) await app.tap('ring-edit-input-layer', lon, lat);
    expect(app.text('ring-edit-vertex-count')).toBe(String(points.length + 1));
    await app.click('ring-edit-confirm');
    expectClosed(app, 'A', [...before, ...landOf(points)], points, snapped);
  });

  it.each(CLOSED)('穴あけの範囲: %s・吸着 %s', async (_, snapped, points) => {
    const neighbours = beside(points, snapped);
    const hole = points[0]![1] > 0 ? box(-20, 40, 20, 50) : box(-20, -50, 20, -40);
    const app = await open([face('A', { at: [], side: N }, snapped ? [hole] : []), ...neighbours]);
    await app.click('tool-edit.drill');
    for (const [lon, lat] of [[3, 2] as LonLat, ...points, points[0]!]) await app.tap('drill-input-layer', lon, lat);
    expect(app.text('drill-vertex-count')).toBe(String(points.length + 1));
    await app.click('drill-confirm');
    await save(app);
    expectClosed(app, String(leafOf(app, '国').id), landOf(points), points, snapped);
  });

  const start: LonLat[] = [[-20, 50], [20, 50], [20, 90]];
  const continued: LonLat[] = [...start, [-40, 45]];
  const clicks = [...start, start[0]!, continued[3]!];

  it('面を閉じて描き続けると、極から追加した点へ直接つながる', async () => {
    const app = await open(beside(start, true));
    await app.click('tool-add.area');
    for (const [lon, lat] of clicks) await app.tap('add-input-layer', lon, lat);
    await app.key('Enter', { code: 'Enter' });
    await save(app);
    expectClosed(app, String(leafOf(app, '国').id), landOf(continued), continued, true);
  });

  it('飛び地を閉じて描き続け、もう一度閉じても、最初の頂点は 1 つだけ共有する', async () => {
    const app = await open([face('A', box(0, 5, 10, 10)), ...beside(start, true)]);
    const before = landAt(root(app), 'A')!;
    await app.click('tool-edit.ring');
    for (const [lon, lat] of [[3, 7] as LonLat, ...clicks, start[0]!]) await app.tap('ring-edit-input-layer', lon, lat);
    await app.click('ring-edit-confirm');
    expectClosed(app, 'A', [...before, ...landOf(continued)], continued, true);
  });

  it('穴あけの範囲を閉じて描き続けると、極から追加した点へ直接つながる', async () => {
    const app = await open([face('A', { at: [], side: N }, [box(-20, 40, 20, 50)]), ...beside(start, true)]);
    await app.click('tool-edit.drill');
    for (const [lon, lat] of [[3, 2] as LonLat, ...clicks]) await app.tap('drill-input-layer', lon, lat);
    await app.click('drill-confirm');
    await save(app);
    expectClosed(app, String(leafOf(app, '国').id), landOf(continued), continued, true);
  });

  it('閉じた後も、最後の点を 1 つ取り消してから描き続けられる', async () => {
    const points = CAPS[0]![1];
    const app = await open(beside(points, true));
    await app.click('tool-add.area');
    for (const [lon, lat] of [...points, points[0]!]) await app.tap('add-input-layer', lon, lat);
    await app.key('z', { code: 'KeyZ', ctrlKey: true });
    await app.tap('add-input-layer', -40, 70);
    expect(app.text('add-vertex-count')).toBe('5');
    await app.key('Enter', { code: 'Enter' });
    await save(app);
    expect(sameWorldLand(landAt(root(app), String(leafOf(app, '国').id))!, landOf([...points, [-40, 70]]))).toBe(true);
    expectSound(app);
  });
});
