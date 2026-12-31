// 世界の全部を 1 枚の面で描くと、描き始めた経線によらず、縦の線の無い「世界の全部」の国になる。地図でのクリックから、
// 保存・開き直し・その後の編集までを通す。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FEATURE_KIND, type LeafFeature } from '../domain/feature';
import { buildForest } from '../domain/hierarchy/forest';
import { projectsEqual, type DomainProject } from '../domain/persistence/index';
import { resolveDrawnArea } from '../domain/world-ring/feature-world-area';
import { sameWorldLand, worldLandDeg2 } from '../domain/world-ring/world-land';
import { WHOLE_WORLD_RING, type WorldArea } from '../domain/world-ring/world-ring';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { hist, issues, preSave, project, reopen, Y } from './fixtures-vanish-shape';
import { box, face, landAt, N, oneYear, type Face, type LonLat } from './fixtures-world-circling';
import { featuresAt, verticesAt } from './live-lookup';
import { APP_STRINGS } from './shell/strings';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const WORLD_DEG2 = 360 * 180;
const WHOLE: WorldArea = [{ outer: WHOLE_WORLD_RING, holes: [] }];
/** 経度 `west` から東へ 1 周、極から極までの点。`east`・`westward` は、縦の辺の途中の点（経度のずれと緯度）。 */
function world(west: number, east: readonly LonLat[] = [[0, 0]], westward: readonly LonLat[] = [[0, 10]]): LonLat[] {
  const lons = [0, 120, 240, 360].map((lon) => west + lon);
  return [
    ...lons.map((lon): LonLat => [lon, -90]), ...east.map(([lon, lat]): LonLat => [west + 360 + lon, lat]),
    ...lons.reverse().map((lon): LonLat => [lon, 90]), ...westward.map(([lon, lat]): LonLat => [west + lon, lat]),
  ];
}
async function open(faces: readonly Face[] = []): Promise<AppBench> {
  const app = await mountApp(latestStore, project(faces.map(oneYear)));
  await app.moveTo(1000);
  await app.click('mode-view');
  return app;
}
async function place(app: AppBench, points: readonly LonLat[], name: string): Promise<void> {
  if (!app.has('add-input-layer')) await app.click('tool-add.area');
  for (const [lon, lat] of points) await app.tap('add-input-layer', lon, lat);
  await app.key('Enter', { code: 'Enter' });
  act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: name } }); });
}
async function draw(app: AppBench, points: readonly LonLat[], name = '国 A'): Promise<void> {
  await place(app, points, name);
  await app.click('add-save');
}
async function resolveKeeping(app: AppBench, keep: string): Promise<void> {
  expect(app.has('conflict-dialog')).toBe(true);
  const policies = [...document.querySelectorAll('[data-testid="conflict-dialog"] [data-testid^="policy-"]')];
  const chosen = policies.find((el) => (el.textContent ?? '').includes(keep));
  if (chosen === undefined) throw new Error(policies.map((el) => el.textContent).join(' / '));
  act(() => { fireEvent.click(chosen); });
  await app.flush();
  await app.click('conflict-apply');
  expect(app.has('conflict-dialog')).toBe(false);
}
const root = (app: AppBench): DomainProject => app.store.getState().domain;
const now = (app: AppBench) => featuresAt(root(app), Y(1000));
const named = (app: AppBench, name: string) => now(app).find((f) => f.attributes.name === name);
const leafNamed = (app: AppBench, name = '国 A'): LeafFeature => {
  const found = named(app, name);
  if (found?.kind !== FEATURE_KIND.Leaf) throw new Error(`${name} が面で無い`);
  return found;
};
const ringsOf = (leaf: LeafFeature) => leaf.shape.rings.map((r) => [r.kind, r.circlingSide, r.vertexIds.length]);
const land = (app: AppBench, name = '国 A'): WorldArea => landAt(root(app), String(leafNamed(app, name).id))!;
const ONLY_WHOLE = [['territory', 'north', 0]];
function expectSound(app: AppBench): void {
  expect(issues(root(app))).toEqual([]);
  expect(preSave(reopen(root(app)))).toEqual([]);
  expect(projectsEqual(reopen(root(app)), root(app))).toBe(true);
}
async function undoAndRedo(app: AppBench, before: DomainProject): Promise<void> {
  const after = root(app);
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(projectsEqual(root(app), before)).toBe(true);
  await app.key('y', { ctrlKey: true, code: 'KeyY' });
  expect(projectsEqual(root(app), after)).toBe(true);
}

describe('世界の全部を 1 枚の面で描く', () => {
  it.each([
    ['経度 20 度から', world(20)],
    ['経度 180 度の線から', world(-180)],
    ['経度 -100 度から、西回りに', world(-100).reverse()],
    ['縦の辺の途中に、東と西で違う数の点を置いて', world(20, [[0, -40], [0, 0], [0, 30]], [[0, 10]])],
    ['縦の辺を途中で曲げて', world(20, [[15, -20], [-10, 40]], [[-10, 40], [15, -20]])],
    ['縦の辺の途中から', [...world(20).slice(4), ...world(20).slice(0, 4)]],
  ] as const)('%s描いても、線の無い世界の全部になる', async (_, points) => {
    const app = await open();
    const before = root(app);
    await draw(app, points);
    expect(ringsOf(leafNamed(app))).toEqual(ONLY_WHOLE);
    expect(sameWorldLand(land(app), WHOLE)).toBe(true);
    const drawn = resolveDrawnArea(buildForest(now(app)), verticesAt(root(app), Y(1000)), leafNamed(app).id);
    expect(drawn).toEqual({ kind: 'world', area: WHOLE });
    expect(document.body.textContent).toContain(APP_STRINGS.addedEndsJoined);
    expectSound(app);
    await undoAndRedo(app, before);
  });

  it('極から入り江が入り込む面は、入り江だけが穴になり、縦の線が残らない', async () => {
    const app = await open();
    const before = root(app);
    const [south, north] = [world(20, [[0, 0]], []).slice(0, 5), world(20, [], []).slice(4)];
    await draw(app, [...south, north[0]!, north[1]!, [185, 90], [185, 0], [175, 0], [175, 90], ...north.slice(2), [20, 10]]);
    const rings = ringsOf(leafNamed(app));
    expect(rings[0]).toEqual(['territory', 'north', 0]);
    expect(rings.slice(1).map(([kind, side]) => [kind, side])).toEqual([['hole', undefined]]);
    expect(worldLandDeg2(land(app))).toBeCloseTo(WORLD_DEG2 - 10 * 90, 6);
    const coast = land(app)[0]!.holes[0]!.points.filter(({ lat }) => Math.abs(lat) < 90);
    expect(coast.map(({ lon }) => Math.abs(lon))).toEqual([175, 175]);
    expectSound(app);
    await undoAndRedo(app, before);
  });

  it.each([1, -1])('両極を結ぶ形を反対側にすると、経線から入り込む海の輪郭だけになる（%s）', async (sign) => {
    const app = await open();
    const before = root(app);
    await app.click('tool-add.area');
    const points: readonly LonLat[] = [[0,-60],[0,0],[0,60],[0,90],[0,50],[20,20],[20,-20],[0,-50],[0,-90]];
    for (const [lon, lat] of points) await app.tap('add-input-layer', lon, sign * lat);
    await app.click('add-flip-circling-side');
    await app.click('add-complete');
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '国 A' } }); });
    await app.click('add-save');
    const result = land(app);
    expect(ringsOf(leafNamed(app))[0]).toEqual(['territory', 'north', 0]);
    expect(result[0]!.holes).toHaveLength(1);
    expect(worldLandDeg2(result)).toBeCloseTo(WORLD_DEG2 - 1400, 6);
    expect(result[0]!.holes[0]!.points.filter((p) => Math.abs(p.lat) === 50).map((p) => p.lon)).toEqual([0, 0]);
    expect(document.body.textContent).toContain(APP_STRINGS.addedPoleSpanJoined);
    expect(document.body.textContent).not.toContain(APP_STRINGS.addedEndsJoined);
    expectSound(app);
    await undoAndRedo(app, before);
  });

  it('同じ曲がった線を2度通る形を反対側にしても、人工の境を残さない', async () => {
    const app = await open();
    const before = root(app);
    await app.click('tool-add.area');
    const points: readonly LonLat[] = [[20,0],[0,-20],[5,-40],[0,-60],[0,-90],[0,-60],[5,-40],[0,-20],[0,20],[0,60],[0,90],[0,60],[0,20]];
    for (const [lon, lat] of points) await app.tap('add-input-layer', lon, lat);
    await app.click('add-flip-circling-side');
    await app.click('add-complete');
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '国 A' } }); });
    await app.click('add-save');
    expect(ringsOf(leafNamed(app))).toEqual([...ONLY_WHOLE, ['hole', undefined, 3]]);
    expect(worldLandDeg2(land(app))).toBeCloseTo(64400, 6);
    expect(document.body.textContent).toContain(APP_STRINGS.addedPoleSpanJoined);
    expectSound(app);
    await undoAndRedo(app, before);
  });

  it('曲がった人工の経線を消しても、隣と別の年に残る海の角の共有を変えない', async () => {
    const neighbour = face('隣', {at: [[20,0],[14,2],[14,-2]]});
    const later = face('隣', {at: [[20,0],[13,3],[13,-3]]});
    const app = await mountApp(latestStore, project([hist('隣', [
      { year: 1000, features: [{ ...neighbour.feature, color: { ...neighbour.feature.color, autoColorEnabled: false } }], vertices: neighbour.vertices },
      { year: 1200, features: [{ ...later.feature, color: { ...later.feature.color, autoColorEnabled: false } }], vertices: later.vertices },
    ])]));
    await app.moveTo(1000); await app.click('mode-view'); await app.click('tool-add.area');
    const before = root(app);
    const beforeHistory = before.histories.find(h => String(h.featureId) === '隣');
    const points: readonly LonLat[] = [[20,0],[0,-20],[5,-40],[0,-60],[0,-90],[0,-60],[5,-40],[0,-20],[0,20],[0,60],[0,90],[0,60],[0,20]];
    for (const [lon, lat] of points) await app.tap('add-input-layer', lon, lat);
    await app.click('add-flip-circling-side'); await app.click('add-complete');
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '国 A' } }); });
    await app.click('add-save');
    expect(leafNamed(app).shape.rings[1]!.vertexIds.map(String)).toContain('v20/0');
    expect(root(app).histories.find(h => String(h.featureId) === '隣')).toEqual(beforeHistory);
    expect(worldLandDeg2(land(app))).toBeCloseTo(64400, 6);
    expectSound(app);
    await undoAndRedo(app, before);
  });

  it('重なりの解決で残った反対側の形も、両極の土地をつなぐ知らせを出す', async () => {
    const app = await open([face('隣', box(50,-10,60,0))]);
    const before = root(app);
    await app.click('tool-add.area');
    const points: readonly LonLat[] = [[0,-60],[0,0],[0,60],[0,90],[0,50],[20,20],[20,-20],[0,-50],[0,-90]];
    for (const [lon, lat] of points) await app.tap('add-input-layer', lon, lat);
    await app.click('add-flip-circling-side'); await app.click('add-complete');
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '国 A' } }); });
    await app.click('add-save'); await resolveKeeping(app, '隣');
    expect(document.body.textContent).toContain(APP_STRINGS.addedPoleSpanJoined);
    expect(document.body.textContent).not.toContain(APP_STRINGS.addedEndsJoined);
    expect(ringsOf(leafNamed(app))[0]).toEqual(['territory', 'north', 0]);
    expect(worldLandDeg2(land(app))).toBeCloseTo(WORLD_DEG2 - 1400 - 100, 6);
    expectSound(app);
    await undoAndRedo(app, before);
  });

  it('描いた国に州を追加すると、直轄領の輪郭は州の境だけになり、元に戻せる', async () => {
    const app = await open();
    await draw(app, world(20));
    const before = root(app);
    await draw(app, box(10, -10, 40, 10).at, '州');
    expect(named(app, '国 A')?.kind).toBe(FEATURE_KIND.Aggregate);
    const direct = now(app).find((f): f is LeafFeature => f.kind === FEATURE_KIND.Leaf && f.attributes.name !== '州')!;
    expect(ringsOf(direct)).toEqual([...ONLY_WHOLE, ['hole', undefined, 4]]);
    expect([...direct.shape.rings[1]!.vertexIds].sort()).toEqual([...leafNamed(app, '州').shape.rings[0]!.vertexIds].sort());
    expectSound(app);
    await undoAndRedo(app, before);
  });

  it('描き始めた経線をまたぐ範囲をくり抜くと、縁だけが穴になり、元に戻せる', async () => {
    const app = await open();
    await draw(app, world(20));
    const before = root(app);
    await app.click('tool-edit.drill');
    for (const [lon, lat] of [[100, 0], ...box(10, -10, 40, 10).at] as const) await app.tap('drill-input-layer', lon, lat);
    await app.click('drill-confirm');
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '穴の国' } }); });
    await app.click('add-save');
    expect(ringsOf(leafNamed(app))).toEqual([...ONLY_WHOLE, ['hole', undefined, 4]]);
    expect(worldLandDeg2(land(app))).toBeCloseTo(WORLD_DEG2 - 600, 6);
    expectSound(app);
    await undoAndRedo(app, before);
  });

  it('［穴・飛び地］で、描き始めた経線をまたぐ湖を追加でき、元に戻せる', async () => {
    const app = await open();
    await draw(app, world(20));
    const before = root(app);
    await app.click('tool-edit.ring');
    for (const [lon, lat] of [[100, 0], ...box(10, -10, 40, 10).at] as const) await app.tap('ring-edit-input-layer', lon, lat);
    await app.click('ring-edit-confirm');
    expect(ringsOf(leafNamed(app))).toEqual([...ONLY_WHOLE, ['hole', undefined, 4]]);
    expectSound(app);
    await undoAndRedo(app, before);
  });

  describe('隣の国の頂点に吸着して描く', () => {
    const at = (lon: number, lat: number): string => `v${String(lon)}/${String(lat)}`;
    it('隣の国を残すと、隣の国の形の穴ができ、頂点を全部共有する', async () => {
      const app = await open([face('隣', box(20, 0, 50, 20))]);
      const neighbour = landAt(root(app), '隣')!;
      await draw(app, world(20));
      await resolveKeeping(app, '隣');
      expect(ringsOf(leafNamed(app))).toEqual([...ONLY_WHOLE, ['hole', undefined, 4]]);
      expect(leafNamed(app).shape.rings[1]!.vertexIds.map(String).sort()).toEqual([at(20, 0), at(20, 20), at(50, 0), at(50, 20)].sort());
      expect(sameWorldLand(landAt(root(app), '隣')!, neighbour)).toBe(true);
      expectSound(app);
    });

    it('描いた国を残すと、世界の全部になる', async () => {
      const app = await open([face('隣', box(20, 0, 50, 20))]);
      await draw(app, world(20));
      await resolveKeeping(app, '国 A');
      expect(ringsOf(leafNamed(app))).toEqual(ONLY_WHOLE);
      expectSound(app);
    });
  });
});

describe('世界の全部を描いた面の、上位領域の既定', () => {
  const parentOf = async (faces: readonly Face[]): Promise<string | undefined> => {
    const app = await open(faces);
    await draw(app, world(20));
    const pending = app.has('conflict-dialog');
    if (pending) await resolveKeeping(app, '国 A');
    expect(pending).toBe(faces.length > 0 && leafNamed(app).parentId === undefined);
    expectSound(app);
    return leafNamed(app).parentId;
  };

  it('両方の極に触れていても、置いた点を全部は含まない国は入らない', async () => {
    const wedge: LonLat[] = [[-10, -90], [10, -90], [10, 0], [10, 90], [-10, 90], [-10, 0]];
    expect(await parentOf([face('くさび', { at: wedge })])).toBeUndefined();
  });

  it('海のある世界の全部の国は入り、海を除いた土地だけを下位領域にし、元に戻せる', async () => {
    const app = await open([face('全部', { at: [], side: N }, [box(60, 0, 90, 20)])]);
    const [before, whole] = [root(app), landAt(root(app), '全部')!];
    await draw(app, world(20));
    expect(leafNamed(app).parentId).toBe('全部');
    expect(ringsOf(leafNamed(app))).toEqual([...ONLY_WHOLE, ['hole', undefined, 4]]);
    expect(sameWorldLand(land(app), whole)).toBe(true);
    expect(document.body.textContent).toContain(APP_STRINGS.addedCropped);
    expectSound(app);
    await undoAndRedo(app, before);
  });

  it('世界の全部の国は入る', async () => {
    expect(await parentOf([face('全部', { at: [], side: N })])).toBe('全部');
  });
});
