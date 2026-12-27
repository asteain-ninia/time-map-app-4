// B665: 地図の左右の端まで描いた穴・飛び地は、一周の輪郭に書き直して記録し、そのことを知らせる。帯の形の穴は、一周の穴と、
// その中の一周の飛び地になる。地図でのクリックから保存までを通す。
//
//   npx vitest run src/ui/app-ring-joined-ends-b665.test.tsx
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FEATURE_KIND } from '../domain/feature';
import { projectsEqual, type DomainProject } from '../domain/persistence/index';
import type { Ring } from '../domain/ring';
import { isPointInSolidFill } from '../domain/ring-edit/index';
import { getVertex } from '../domain/vertex';
import { sameWorldLand, subtractWorldLand, worldLandDeg2 } from '../domain/world-ring/world-land';
import { ordinaryRing, type WorldArea } from '../domain/world-ring/world-ring';
import { ADD_STRINGS } from './add/strings';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { Y, issues, preSave, project, reopen } from './fixtures-vanish-shape';
import { box, circle, face, landAt, N, oneYear, S, type Face, type LonLat, type RingSpec } from './fixtures-world-circling';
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

/** 左の端から右の端まで描く帯と、極まで届く形。`from` が最初の点のある海岸線、`to` が向こう側。 */
const band = (from: number, to: number): LonLat[] => [
  [-180, from], [-90, from], [0, from], [90, from], [180, from], [180, to], [90, to], [0, to], [-90, to], [-180, to],
];
const toPole = (lat: number): LonLat[] => {
  const pole = lat > 0 ? 90 : -90;
  return [[-180, lat], [-90, lat + 5], [0, lat], [90, lat + 5], [180, lat], [180, pole], [-180, pole]];
};
const landOf = (points: readonly LonLat[]): WorldArea => [{ outer: ordinaryRing(points.map(([lon, lat]) => ({ lon, lat }))), holes: [] }];

/** 北緯 30 度から北極までの国。 */
const cap = (): Face => face('A', circle(30, N));
/** 北緯 30〜40 度の国（北極の側に一周の穴）。 */
const holed = (): Face => face('A', circle(30, N), [circle(40, N)]);
const world: RingSpec = { at: [], side: N };

async function open(faces: readonly Face[]): Promise<AppBench> {
  const app = await mountApp(() => harness.stores.at(-1) as never, project(faces.map(oneYear)));
  await app.moveTo(1000);
  await app.click('mode-view');
  return app;
}
/** 国 A を `target` で選び、`points` を描いて確定する。 */
async function drawRing(app: AppBench, target: LonLat, points: readonly LonLat[]): Promise<void> {
  await app.click('tool-edit.ring');
  for (const [lon, lat] of [target, ...points]) await app.tap('ring-edit-input-layer', lon, lat);
  await app.click('ring-edit-confirm');
}
const root = (app: AppBench): DomainProject => app.store.getState().domain;
const ringsOf = (app: AppBench): readonly Ring[] => {
  const found = featuresAt(root(app), Y(1000)).find((f) => String(f.id) === 'A');
  if (found?.kind !== FEATURE_KIND.Leaf) throw new Error('A が面で無い');
  return found.shape.rings;
};
/** 足した輪。種類・極の側・親（足した輪は番号、もとの輪は id）・頂点の緯度と数。 */
const addedTo = (app: AppBench, before: readonly Ring[]): string[] => {
  const added = ringsOf(app).filter((r) => !before.some((b) => b.id === r.id));
  return added.map((r) => {
    const parent = added.findIndex((p) => p.id === r.parentRingId);
    const lats = r.vertexIds.map((id) => getVertex(verticesAt(root(app), Y(1000)), id)!.coordinate.lat);
    return `${r.kind} ${r.circlingSide ?? '普通'} 親=${parent >= 0 ? `足した${String(parent)}` : r.parentRingId === undefined ? 'なし' : 'もと'} ${String(Math.min(...lats))}〜${String(Math.max(...lats))} ${String(lats.length)}点`;
  });
};
const isLand = (app: AppBench, [lon, lat]: LonLat): boolean =>
  isPointInSolidFill({ rings: ringsOf(app) }, verticesAt(root(app), Y(1000)), { lon, lat });
const said = (): string => document.body.textContent ?? '';
function expectSound(app: AppBench): void {
  expect(issues(root(app))).toEqual([]);
  expect(preSave(reopen(root(app)))).toEqual([]);
  expect(projectsEqual(reopen(root(app)), root(app))).toBe(true);
}

interface Case {
  readonly country: Face;
  readonly target: LonLat;
  readonly points: readonly LonLat[];
  readonly rings: readonly string[];
  /** 描いた後に国の土地である点と、無い点。経度 135 度は、右の端の角が捨てられると変わる所。 */
  readonly land: readonly LonLat[];
  readonly sea: readonly LonLat[];
}
const HOLES: Record<string, Case> = {
  '帯の形の穴': {
    country: cap(), target: [10, 40], points: band(50, 70),
    rings: ['hole north 親=もと 50〜50 4点', 'territory north 親=足した0 70〜70 4点'],
    land: [[0, 40], [135, 49], [135, 71], [179, 80]], sea: [[0, 60], [135, 51], [135, 69], [179, 60], [-179, 60]],
  },
  '向こう側から描いた帯の形の穴': {
    country: cap(), target: [10, 40], points: band(70, 50),
    rings: ['hole north 親=もと 50〜50 4点', 'territory north 親=足した0 70〜70 4点'],
    land: [[0, 40], [135, 49], [135, 71]], sea: [[0, 60], [135, 51], [135, 69]],
  },
  '向こう側に穴のある国の、帯の形の穴': {
    country: face('A', circle(30, N), [box(100, 75, 120, 80)]), target: [10, 40], points: band(50, 70),
    rings: ['hole north 親=もと 50〜50 4点', 'territory north 親=足した0 70〜70 4点'],
    land: [[135, 49], [135, 71], [110, 72]], sea: [[0, 60], [110, 77]],
  },
  '北極まで届く穴': {
    country: cap(), target: [10, 40], points: toPole(50),
    rings: ['hole north 親=もと 50〜55 4点'],
    land: [[0, 40], [135, 48]], sea: [[0, 60], [135, 60], [179, 55], [0, 85]],
  },
};
const ENCLAVES: Record<string, Case> = {
  '帯の形の飛び地': {
    country: cap(), target: [10, 40], points: band(-50, -30),
    rings: ['territory south 親=なし -30〜-30 4点', 'hole south 親=足した0 -50〜-50 4点'],
    land: [[0, 40], [0, -40], [135, -49], [135, -31], [179, -40]], sea: [[0, 0], [0, -60], [135, -51]],
  },
  '向こう側に飛び地のある国の、帯の形の飛び地': {
    country: face('A', circle(30, N), [], [box(100, -75, 120, -70)]), target: [10, 40], points: band(-50, -30),
    rings: ['territory south 親=なし -30〜-30 4点', 'hole south 親=足した0 -50〜-50 4点'],
    land: [[0, -40], [135, -49], [110, -72]], sea: [[0, -60], [110, -60], [110, -80]],
  },
  '南極まで届く飛び地': {
    country: cap(), target: [10, 40], points: toPole(-60),
    rings: ['territory south 親=なし -60〜-55 4点'],
    land: [[0, 40], [135, -70], [0, -85]], sea: [[0, 0], [135, -50]],
  },
  '一周の穴の中の、帯の形の飛び地': {
    country: holed(), target: [10, 35], points: band(50, 70),
    rings: ['territory north 親=もと 50〜50 4点', 'hole north 親=足した0 70〜70 4点'],
    land: [[0, 35], [0, 60], [135, 51], [135, 69]], sea: [[0, 45], [0, 80], [135, 71]],
  },
};

describe('地図の左右の端まで描いた穴・飛び地（B665）', () => {
  it.each([...Object.entries(HOLES).map(([n, c]) => [n, c, true] as const), ...Object.entries(ENCLAVES).map(([n, c]) => [n, c, false] as const)])(
    '%sは、海岸線だけの一周の輪郭になり、範囲は描いたとおりで、知らせが出る', async (_, { country, target, points, rings, land, sea }, hole) => {
      const app = await open([country]);
      const before = root(app);
      const [oldRings, oldLand] = [ringsOf(app), landAt(before, 'A')!];
      await drawRing(app, target, points);
      expect(addedTo(app, oldRings)).toEqual(rings);

      const now = landAt(root(app), 'A')!;
      const sign = hole ? -1 : 1;
      expect(worldLandDeg2(now)).toBeCloseTo(worldLandDeg2(oldLand)! + sign * worldLandDeg2(landOf(points))!, 6);
      if (hole) {
        const cut = subtractWorldLand(oldLand, landOf(points));
        expect(cut.kind === 'ok' && sameWorldLand(now, cut.area)).toBe(true);
      }
      for (const at of land) expect([at, isLand(app, at)]).toEqual([at, true]);
      for (const at of sea) expect([at, isLand(app, at)]).toEqual([at, false]);
      expect(said()).toContain(APP_STRINGS.addedEndsJoined);
      expectSound(app);

      const after = root(app);
      await app.key('z', { ctrlKey: true, code: 'KeyZ' });
      expect(projectsEqual(root(app), before)).toBe(true);
      await app.key('y', { ctrlKey: true, code: 'KeyY' });
      expect(projectsEqual(root(app), after)).toBe(true);
    });

  it('世界の全部の国に帯の形の穴をあけると、両側に土地が残る', async () => {
    const app = await open([face('A', world)]);
    await drawRing(app, [10, 0], band(-10, 20));
    expect(said()).toContain(APP_STRINGS.addedEndsJoined);
    expect(worldLandDeg2(landAt(root(app), 'A')!)).toBeCloseTo(360 * 150, 6);
    for (const at of [[0, 40], [135, 21], [0, -40], [135, -11]] as const) expect([at, isLand(app, at)]).toEqual([at, true]);
    for (const at of [[0, 0], [135, -9], [135, 19], [179, 5]] as const) expect([at, isLand(app, at)]).toEqual([at, false]);
    expectSound(app);
  });

  it('外周からはみ出す帯の形の穴は、普通の穴と同じに断る', async () => {
    const app = await open([cap()]);
    const before = root(app);
    await drawRing(app, [10, 40], band(50, 20));
    expect(app.text('ring-edit-message')).not.toBe('');
    expect(root(app)).toBe(before);
  });

  it('隣の国の角に吸着して描いた帯の形の飛び地は、その頂点を共有する', async () => {
    const app = await open([cap(), face('N', box(170, -70, -180, -50))]);
    await drawRing(app, [10, 40], band(-50, -30));
    expect(ringsOf(app).flatMap((r) => r.vertexIds.map(String))).toContain('v-180/-50');
    expect(said()).toContain(APP_STRINGS.addedEndsJoined);
  });

  /** Ctrl を押して（吸着を切って）クリックする。 */
  async function tapWithoutSnap(app: AppBench, [lon, lat]: LonLat): Promise<void> {
    const layer = screen.getByTestId('ring-edit-input-layer');
    const { screenToWorld } = (window as unknown as { __E2E__: { screenToWorld(x: number, y: number): { lon: number; lat: number } } }).__E2E__;
    const [o, e] = [screenToWorld(0, 0), screenToWorld(100, 100)];
    const at = { clientX: ((lon - o.lon) * 100) / (e.lon - o.lon), clientY: ((lat - o.lat) * 100) / (e.lat - o.lat), ctrlKey: true, button: 0, pointerId: 1 };
    act(() => { fireEvent.pointerDown(layer, { ...at, buttons: 1 }); });
    act(() => { fireEvent.pointerUp(layer, { ...at, buttons: 0 }); });
    await app.flush();
  }

  it('最初の点をクリックして 1 点置いた後、吸着を切って最初の点のすぐ横に右の端を置いて極まで描ける', async () => {
    const ASIDE: LonLat[] = [[-180, -60], [-90, -70], [0, -58], [90, -68], [150, -62], [180, -60.5]];
    const app = await open([cap()]);
    const before = landAt(root(app), 'A')!;
    await app.click('tool-edit.ring');
    await app.tap('ring-edit-input-layer', 10, 40);
    for (const [lon, lat] of [...ASIDE.slice(0, 4), ASIDE[0]!, ASIDE[4]!]) await app.tap('ring-edit-input-layer', lon, lat);
    await tapWithoutSnap(app, ASIDE[5]!);
    for (const lon of [180, -180]) await app.tap('ring-edit-input-layer', lon, -90);
    await app.click('ring-edit-confirm');
    expect(sameWorldLand(landAt(root(app), 'A')!, [...before, ...landAt(project([oneYear(face('E', { at: [...ASIDE, [180, -90], [-180, -90]] }))]), 'E')!])).toBe(true);
    expectSound(app);
  });

  it('最初の点を、吸着を切って隣の頂点の場所に置いても、右の端の角がその頂点を共有する', async () => {
    const app = await open([cap(), face('N', box(170, -70, -180, -50))]);
    await app.click('tool-edit.ring');
    await app.tap('ring-edit-input-layer', 10, 40);
    const points = band(-50, -30);
    await tapWithoutSnap(app, points[0]!);
    for (const [lon, lat] of points.slice(1)) await app.tap('ring-edit-input-layer', lon, lat);
    await app.click('ring-edit-confirm');
    expect(ringsOf(app).flatMap((r) => r.vertexIds.map(String))).toContain('v-180/-50');
    expectSound(app);
  });

  it('両側の国と境を共有する帯の形の飛び地は、右の端と左の端が同じ頂点に吸着しても、全部を共有する', async () => {
    const line = (lat: number): LonLat[] => [-180, -90, 0, 90].map((lon) => [lon, lat]);
    const app = await open([
      cap(), face('N', { at: line(-10), side: S }, [{ at: line(-30), side: S }]), face('P', { at: line(-50), side: S }),
    ]);
    const before = ringsOf(app);
    await drawRing(app, [10, 40], band(-50, -30));
    expect(ringsOf(app).filter((r) => !before.some((b) => b.id === r.id)).map((r) => r.vertexIds.map(String).sort())).toEqual(
      [-30, -50].map((lat) => line(lat).map(([lon]) => `v${String(lon)}/${String(lat)}`).sort()));
    expect(worldLandDeg2(landAt(root(app), 'A')!)).toBeCloseTo(360 * (60 + 20), 6);
    expectSound(app);
  });

  it('右の端と左の端で同じ頂点に吸着する所では、予告も、吸着することを言う。同じ周の 2 回目は、断ることを言う', async () => {
    const line = (lat: number): LonLat[] => [-180, -90, 0, 90].map((lon) => [lon, lat]);
    const app = await open([cap(), face('N', { at: line(-10), side: S }, [{ at: line(-30), side: S }])]);
    await app.click('tool-edit.ring');
    const points = band(-50, -30);
    for (const [lon, lat] of [[10, 40], ...points.slice(0, 9)] as LonLat[]) await app.tap('ring-edit-input-layer', lon, lat);
    const hint = (): string | null => app.text('option-bar-next-step');
    await app.hover('ring-edit-input-layer', 90, -30);
    expect(hint()).toBe(ADD_STRINGS.snapAlreadyUsed);
    await app.hover('ring-edit-input-layer', ...points[9]!);
    expect(hint()).toBe(ADD_STRINGS.snapPreview('Nの名'));
    await app.tap('ring-edit-input-layer', ...points[9]!);
    expect(app.text('ring-edit-vertex-count')).toBe('10');
  });

  it('南緯 60 度より北の全部の国に、南極に近い帯の形の穴をあけられる', async () => {
    const app = await open([face('A', circle(-60, N))]);
    const [before, land] = [ringsOf(app), landAt(root(app), 'A')!];
    const points: LonLat[] = [
      [-180, -50], [-90, -50], [0, -50], [90, -50], [180, -50], [180, -30], [90, -30], [0, -30], [-90, -30], [-180, -30],
    ];
    await drawRing(app, [10, 0], points);
    expect(addedTo(app, before)).toEqual(['hole north 親=もと -50〜-50 4点', 'territory north 親=足した0 -30〜-30 4点']);
    const cut = subtractWorldLand(land, landOf(points));
    expect(cut.kind === 'ok' && sameWorldLand(landAt(root(app), 'A')!, cut.area)).toBe(true);
    expectSound(app);
  });

  it.each([['Ctrl+Z', (app: AppBench) => app.key('z', { ctrlKey: true, code: 'KeyZ' })], ['［1 つ戻す］', (app: AppBench) => app.click('ring-edit-undo')]])(
    '右の端の角の後に置いた点を %s で取り消して、帯を描き直せる', async (_, undo) => {
      const app = await open([cap()]);
      const before = ringsOf(app);
      await app.click('tool-edit.ring');
      const points = band(50, 70);
      for (const [lon, lat] of [[10, 40], ...points.slice(0, 5), [180, 80]] as LonLat[]) await app.tap('ring-edit-input-layer', lon, lat);
      await undo(app);
      for (const [lon, lat] of points.slice(4)) await app.tap('ring-edit-input-layer', lon, lat);
      await app.click('ring-edit-confirm');
      expect(ringsOf(app).filter((r) => !before.some((b) => b.id === r.id)).map((r) => r.circlingSide)).toEqual([N, N]);
      expect(worldLandDeg2(landAt(root(app), 'A')!)).toBeCloseTo(360 * (60 - 20), 6);
      expectSound(app);
    });

  it('最初の点を押した後、吸着を切ってそのすぐ横に点を置いても、右の端の角は足さない', async () => {
    const app = await open([cap()]);
    await app.click('tool-edit.ring');
    for (const [lon, lat] of [[10, 40], [-150, 50], [-60, 55], [30, 50], [120, 55], [-150, 50]] as LonLat[]) await app.tap('ring-edit-input-layer', lon, lat);
    expect(app.text('ring-edit-vertex-count')).toBe('4');
    await tapWithoutSnap(app, [-149.8, 50.2]);
    expect(app.text('ring-edit-vertex-count')).toBe('5');
  });

  it('重なりを解決して確定したときも知らせる', async () => {
    const app = await open([cap(), face('N', box(-60, -45, -30, -20))]);
    await drawRing(app, [10, 40], band(-50, -30));
    expect(app.has('conflict-dialog')).toBe(true);
    act(() => { fireEvent.click(document.querySelector('[data-testid="conflict-dialog"] [data-testid^="policy-"]')!); });
    await app.flush();
    await app.click('conflict-apply');
    expect(app.has('conflict-dialog')).toBe(false);
    expect(said()).toContain(APP_STRINGS.addedEndsJoined);
    expectSound(app);
  });

  it('左右の端が普通の輪のまま記録された国では、今までどおり普通の穴になる', async () => {
    const app = await open([face('A', { at: [[-180, -50], [-90, -50], [0, -50], [90, -50], [180, -50], [180, -90], [90, -90], [0, -90], [-90, -90], [-180, -90]] })]);
    const before = ringsOf(app);
    await drawRing(app, [10, -55], [[-90, -60], [0, -60], [90, -60], [180, -60], [180, -80], [90, -80], [0, -80], [-90, -80], [-180, -80], [-180, -60]]);
    expect(addedTo(app, before)).toEqual(['hole 普通 親=もと -80〜-60 10点']);
    expect(said()).not.toContain(APP_STRINGS.addedEndsJoined);
  });

  it('右の端の手前で止めた穴は、描いたままにする', async () => {
    const app = await open([cap()]);
    const before = ringsOf(app);
    await drawRing(app, [10, 40], band(50, 70).map(([lon, lat]): LonLat => [lon === 180 ? 165 : lon, lat]));
    expect(addedTo(app, before)).toEqual(['hole 普通 親=もと 50〜70 10点']);
    expect(said()).not.toContain(APP_STRINGS.addedEndsJoined);
  });
});
