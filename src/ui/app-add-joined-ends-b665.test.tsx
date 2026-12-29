// B665: 地図の左右の端まで描いた面は、一周の輪郭に書き直して記録し、そのことを知らせる。地図でのクリックから保存までを通す。
//
//   npx vitest run src/ui/app-add-joined-ends-b665.test.tsx
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FEATURE_KIND } from '../domain/feature';
import { projectsEqual, type DomainProject } from '../domain/persistence/index';
import { getVertex } from '../domain/vertex';
import { sameWorldLand, worldLandDeg2 } from '../domain/world-ring/world-land';
import { ordinaryRing, type WorldArea } from '../domain/world-ring/world-ring';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { Y, issues, preSave, project, reopen } from './fixtures-vanish-shape';
import { box, face, landAt, oneYear, S, type Face, type LonLat } from './fixtures-world-circling';
import { featuresAt, verticesAt } from './live-lookup';
import { APP_STRINGS } from './shell/strings';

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

/** 南極まで届く面と、極に届かない帯。どちらも、地図の左の端から右の端まで描く。 */
const TO_POLE: LonLat[] = [[-180, -60], [-90, -70], [0, -58], [90, -68], [180, -60], [180, -90], [-180, -90]];
const BAND: LonLat[] = [[-180, -50], [-90, -50], [0, -50], [90, -50], [180, -50], [180, -30], [90, -30], [0, -30], [-90, -30], [-180, -30]];
const landOf = (points: readonly LonLat[]): WorldArea => [{ outer: ordinaryRing(points.map(([lon, lat]) => ({ lon, lat }))), holes: [] }];

async function open(faces: readonly Face[] = []): Promise<AppBench> {
  const app = await mountApp(() => harness.stores.at(-1) as never, project(faces.map(oneYear)));
  await app.moveTo(1000);
  await app.click('mode-view');
  return app;
}
async function draw(app: AppBench, points: readonly LonLat[], name = '国 A'): Promise<void> {
  if (!app.has('add-input-layer')) await app.click('tool-add.area');
  for (const [lon, lat] of points) await app.tap('add-input-layer', lon, lat);
  await app.key('Enter', { code: 'Enter' });
  act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: name } }); });
  await app.click('add-save');
}
async function tapWithoutSnap(app: AppBench, [lon, lat]: LonLat): Promise<void> {
  const layer = screen.getByTestId('add-input-layer');
  const { screenToWorld } = (window as unknown as { __E2E__: { screenToWorld(x: number, y: number): { lon: number; lat: number } } }).__E2E__;
  const [o, e] = [screenToWorld(0, 0), screenToWorld(100, 100)];
  const at = { clientX: ((lon - o.lon) * 100) / (e.lon - o.lon), clientY: ((lat - o.lat) * 100) / (e.lat - o.lat), ctrlKey: true, button: 0, pointerId: 1 };
  act(() => { fireEvent.pointerDown(layer, { ...at, buttons: 1 }); });
  act(() => { fireEvent.pointerUp(layer, { ...at, buttons: 0 }); });
  await app.flush();
}
const root = (app: AppBench): DomainProject => app.store.getState().domain;
const leafNamed = (app: AppBench, name: string) => {
  const found = featuresAt(root(app), Y(1000)).find((f) => f.attributes.name === name);
  if (found?.kind !== FEATURE_KIND.Leaf) throw new Error(`${name} が面で無い`);
  return found;
};
/** 輪ごとの、種類・極の側・頂点の場所。 */
const ringsOf = (app: AppBench, name = '国 A'): string[] => leafNamed(app, name).shape.rings.map((r) =>
  `${r.kind} ${r.circlingSide ?? '普通'}: ${r.vertexIds.map((id) => getVertex(verticesAt(root(app), Y(1000)), id)!.coordinate).map(({ lon, lat }) => `${String(lon)},${String(lat)}`).sort().join(' ')}`);
const said = (): string => document.body.textContent ?? '';
function expectSound(app: AppBench): void {
  expect(issues(root(app))).toEqual([]);
  expect(preSave(reopen(root(app)))).toEqual([]);
  expect(projectsEqual(reopen(root(app)), root(app))).toBe(true);
}

describe('地図の左右の端まで描いた面（B665）', () => {
  it.each([
    ['南極まで届く面', TO_POLE, ['territory south: -180,-60 -90,-70 0,-58 90,-68']],
    ['極に届かない面', BAND, ['territory south: -180,-30 -90,-30 0,-30 90,-30', 'hole south: -180,-50 -90,-50 0,-50 90,-50']],
  ])('%sは、海岸線だけの一周の輪郭になり、土地は変わらず、知らせが出る', async (_, points, rings) => {
    const app = await open();
    const before = root(app);
    await draw(app, points);
    expect(ringsOf(app)).toEqual(rings);
    const id = String(leafNamed(app, '国 A').id);
    expect(sameWorldLand(landAt(root(app), id)!, landOf(points))).toBe(true);
    expect(said()).toContain(APP_STRINGS.addedEndsJoined);
    expectSound(app);

    const after = root(app);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(projectsEqual(root(app), before)).toBe(true);
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expect(projectsEqual(root(app), after)).toBe(true);
  });

  it.each([['南極まで届く面', TO_POLE, -80], ['極に届かない面', BAND, -40]] as const)('%sに、穴あけと下位領域の追加ができる', async (_, points, lat) => {
    const app = await open();
    await draw(app, points);
    const whole = worldLandDeg2(landOf(points))!;
    await app.click('tool-edit.drill');
    for (const [lon, dy] of [[0, 0], [-30, -3], [30, -3], [30, 3], [-30, 3]] as const) await app.tap('drill-input-layer', lon, lat + dy);
    await app.click('drill-confirm');
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '穴の国' } }); });
    await app.click('add-save');
    expect(featuresAt(root(app), Y(1000))).toHaveLength(2);
    expect(worldLandDeg2(landAt(root(app), String(leafNamed(app, '国 A').id))!)).toBeCloseTo(whole - 360, 6);
    expectSound(app);

    await draw(app, box(100, lat - 3, 130, lat + 3).at, '州');
    expect(featuresAt(root(app), Y(1000)).find((f) => f.attributes.name === '国 A')?.kind).toBe(FEATURE_KIND.Aggregate);
    expectSound(app);
  });

  it('東の端の角を隣の国の角に吸着して描くと、その頂点を共有した一周の輪郭になる', async () => {
    const app = await open([face('N', box(170, -60, -180, -40))]);
    await draw(app, TO_POLE);
    expect(ringsOf(app)).toEqual(['territory south: -180,-60 -90,-70 0,-58 90,-68']);
    expect(leafNamed(app, '国 A').shape.rings[0]!.vertexIds.map(String)).toContain('v-180/-60');
    expect(said()).toContain(APP_STRINGS.addedEndsJoined);
  });

  it('左右の端の 2 つの角のうち、後から置いた角だけが吸着していても、その頂点を共有する', async () => {
    const app = await open([face('N', box(170, -30, -180, -10))]);
    await app.click('tool-add.area');
    for (const [i, [lon, lat]] of BAND.entries()) {
      // 右の端の (180,-30) だけは、Ctrl を押して（吸着を切って）置く。
      if (i === 5) await tapWithoutSnap(app, [lon, lat]);
      else await app.tap('add-input-layer', lon, lat);
    }
    await app.key('Enter', { code: 'Enter' });
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '国 A' } }); });
    await app.click('add-save');
    // 描いた面の辺の途中にある隣の角 (170,-30) も、共有頂点として入る。
    expect(ringsOf(app)).toEqual(['territory south: -180,-30 -90,-30 0,-30 170,-30 90,-30', 'hole south: -180,-50 -90,-50 0,-50 90,-50']);
    expect(leafNamed(app, '国 A').shape.rings[0]!.vertexIds.map(String)).toEqual(expect.arrayContaining(['v-180/-30', 'v170/-30']));
    expectSound(app);
  });

  it('最初の点をクリックして 1 点置いた後、吸着を切って最初の点のすぐ横に右の端を置いて極まで描ける', async () => {
    const ASIDE: LonLat[] = [[-180, -60], [-90, -70], [0, -58], [90, -68], [150, -62], [180, -60.5]];
    const app = await open([]);
    await app.click('tool-add.area');
    for (const [lon, lat] of [...ASIDE.slice(0, 4), ASIDE[0]!, ASIDE[4]!]) await app.tap('add-input-layer', lon, lat);
    await tapWithoutSnap(app, ASIDE[5]!);
    for (const lon of [180, -180]) await app.tap('add-input-layer', lon, -90);
    await app.key('Enter', { code: 'Enter' });
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '国 A' } }); });
    await app.click('add-save');
    expect(sameWorldLand(landAt(root(app), String(leafNamed(app, '国 A').id))!, landAt(project([oneYear(face('E', { at: [...ASIDE, [180, -90], [-180, -90]] }))]), 'E')!)).toBe(true);
    expectSound(app);
  });

  it('最初の点を、吸着を切って隣の頂点の場所に置いても、右の端の角がその頂点を共有する', async () => {
    const app = await open([face('N', box(170, -60, -180, -40))]);
    await app.click('tool-add.area');
    await tapWithoutSnap(app, TO_POLE[0]!);
    for (const [lon, lat] of TO_POLE.slice(1)) await app.tap('add-input-layer', lon, lat);
    await app.key('Enter', { code: 'Enter' });
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '国 A' } }); });
    await app.click('add-save');
    expect(ringsOf(app)).toEqual(['territory south: -180,-60 -90,-70 0,-58 90,-68']);
    expect(leafNamed(app, '国 A').shape.rings[0]!.vertexIds.map(String)).toContain('v-180/-60');
    expectSound(app);
  });

  it('両側の国と境を共有する帯は、右の端と左の端が同じ頂点に吸着しても、全部を共有した一周の輪郭になる', async () => {
    const line = (lat: number): LonLat[] => [-180, -90, 0, 90].map((lon) => [lon, lat]);
    const app = await open([
      face('N', { at: line(-30), side: S }, [{ at: line(-50), side: S }]),
      face('P', { at: line(-70), side: S }),
    ]);
    const all = (lat: number): LonLat[] => [...line(lat), [180, lat]];
    await draw(app, [...all(-50), ...all(-70).reverse()]);
    expect(leafNamed(app, '国 A').shape.rings.map((r) => r.vertexIds.map(String).sort()).sort()).toEqual(
      [-50, -70].map((lat) => line(lat).map(([lon]) => `v${String(lon)}/${String(lat)}`).sort()));
    expect(worldLandDeg2(landAt(root(app), String(leafNamed(app, '国 A').id))!)).toBeCloseTo(360 * 20, 6);
    expectSound(app);
  });

  describe('上位領域の既定', () => {
    const line = (lat: number): LonLat[] => [-180, -90, 0, 90].map((lon) => [lon, lat]);
    const flat = (lat: number): LonLat[] => [...line(lat), [180, lat], [180, -90], [-180, -90]];
    const parentOf = (app: AppBench) => leafNamed(app, '国 A').parentId;

    it.each([
      ['境を共有する帯の国', face('N', { at: line(-30), side: S }, [{ at: line(-60), side: S }]), flat(-60)],
      ['境を共有する、北の全部の国', face('N', { at: line(-70), side: 'north' }), flat(-70)],
      ['境の全部の点が線の上にある普通の輪郭の国', face('N', { at: [...line(-50), ...line(-30).reverse()] }), flat(-50)],
    ])('%sは、土地が重ならないので入らない', async (_, neighbour, points) => {
      const app = await open([neighbour]);
      await draw(app, points);
      expect(app.has('conflict-dialog')).toBe(false);
      expect(parentOf(app)).toBeUndefined();
      expectSound(app);
    });

    it.each([['南極まで届く面', TO_POLE], ['海岸線が一直線の、南極まで届く面', flat(-60)], ['極に届かない面', BAND]])(
      '%sを丸ごと含む国は入る', async (_, points) => {
        const app = await open([face('W', { at: line(-20), side: S })]);
        await draw(app, points);
        expect(app.has('conflict-dialog')).toBe(false);
        expect(parentOf(app)).toBe('W');
        expectSound(app);
      });

    it('一周する国の中に帯を描いたら、湖を除いて保存し、両端の接続と切り取りを知らせる', async () => {
      const app = await open([face('W', { at: line(-10), side: S }, [box(30, -45, 60, -35)])]);
      await draw(app, BAND);
      expect(parentOf(app)).toBe('W');
      expect(worldLandDeg2(landAt(root(app), leafNamed(app, '国 A').id)!)).toBeCloseTo(360 * 20 - 300);
      expect(said()).toContain(APP_STRINGS.addedCropped);
      expect(said()).toContain(APP_STRINGS.addedEndsJoined);
      expectSound(app);
    });

    it('湖を除いた帯と州の重なりを解決し、取り消してやり直せる', async () => {
      const app = await open([face('W', { at: line(-10), side: S }, [box(30, -45, 60, -35)])]);
      await draw(app, box(-65, -55, -35, -40).at, '州');
      const before = root(app);
      await draw(app, BAND);
      expect(app.has('conflict-dialog')).toBe(true);
      act(() => { fireEvent.click(document.querySelector('[data-testid="conflict-dialog"] [data-testid^="policy-"]')!); });
      await app.flush();
      await app.click('conflict-apply');
      expect(app.has('conflict-dialog')).toBe(false);
      expect(parentOf(app)).toBe('W');
      expect(said()).toContain(APP_STRINGS.addedCropped);
      expect(said()).toContain(APP_STRINGS.addedEndsJoined);
      expectSound(app);
      const after = root(app);
      await app.key('z', { ctrlKey: true, code: 'KeyZ' });
      expect(projectsEqual(root(app), before)).toBe(true);
      await app.key('y', { ctrlKey: true, code: 'KeyY' });
      expect(projectsEqual(root(app), after)).toBe(true);
    });

    it('海岸線だけを含み、極を含まない帯の国は入らず、重なりの解決を出す', async () => {
      const app = await open([face('W', { at: line(-20), side: S }, [{ at: line(-80), side: S }])]);
      await draw(app, TO_POLE);
      expect(app.has('conflict-dialog')).toBe(true);
    });
  });

  it.each([['Ctrl+Z', (app: AppBench) => app.key('z', { ctrlKey: true, code: 'KeyZ' })], ['［1 つ戻す］', (app: AppBench) => app.click('add-undo')]])(
    '右の端の角の後に置いた点を %s で取り消して、別の点から描き直せる', async (_, undo) => {
      const app = await open();
      await app.click('tool-add.area');
      for (const [lon, lat] of [...BAND.slice(0, 5), [180, 10]] as LonLat[]) await app.tap('add-input-layer', lon, lat);
      await undo(app);
      for (const [lon, lat] of BAND.slice(4)) await app.tap('add-input-layer', lon, lat);
      await app.key('Enter', { code: 'Enter' });
      act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '国 A' } }); });
      await app.click('add-save');
      expect(sameWorldLand(landAt(root(app), String(leafNamed(app, '国 A').id))!, landOf(BAND))).toBe(true);
    });

  it('重なりを解決して確定したときも知らせる', async () => {
    const app = await open([face('N', box(-60, -69, -30, -40))]);
    await draw(app, TO_POLE);
    expect(app.has('conflict-dialog')).toBe(true);
    act(() => { fireEvent.click(document.querySelector('[data-testid="conflict-dialog"] [data-testid^="policy-"]')!); });
    await app.flush();
    await app.click('conflict-apply');
    expect(app.has('conflict-dialog')).toBe(false);
    expect(ringsOf(app)[0]).toContain('territory south');
    expect(said()).toContain(APP_STRINGS.addedEndsJoined);
    expectSound(app);
  });

  it.each([
    ['右の端の手前で止めた面', TO_POLE.map(([lon, lat]): LonLat => [lon === 180 ? 165 : lon, lat]), 8],
    ['左右の端に 1 点だけで触れる面', [[-180, -40], [-90, -50], [0, -50], [90, -50], [180, -40], [90, -20], [0, -20], [-90, -20]] as LonLat[], 8],
  ])('%sは、描いたままにする', async (_, points, count) => {
    const app = await open();
    await draw(app, points);
    const { rings } = leafNamed(app, '国 A').shape;
    expect(rings.map((r) => [r.circlingSide, r.vertexIds.length])).toEqual([[undefined, count]]);
    expect(sameWorldLand(landAt(root(app), String(leafNamed(app, '国 A').id))!, landOf(points))).toBe(true);
    expect(said()).not.toContain(APP_STRINGS.addedEndsJoined);
  });
});
