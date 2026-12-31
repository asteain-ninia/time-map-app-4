// 世界を一周する輪郭が関わる穴あけ（技術方針 §6.27）。画面と同じ組み立てと束ねで確定し、穴のあいた元の地物と新しい地物の
// 土地の和が元の土地になること、穴の縁と隣の頂点を共有すること、整合性の検査が何も言わないことを確かめる。
//
//   npx vitest run src/ui/drill/drill-world-circling.test.tsx

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { DRILL_REJECT, DRILL_STATUS, toEditProposal } from '../../domain/drill/index';
import { referencedVertexIds, type LeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createVertexStore } from '../../domain/vertex';
import { isCalculable, sameWorldLand } from '../../domain/world-ring/world-land';
import { ordinaryRing, worldAreaDeg2, type WorldArea } from '../../domain/world-ring/world-ring';

import { createLiveDrillBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { F, Y, aggOf, hist, issues, leafOf, project, reopen, starts, verts } from '../fixtures-vanish-shape';
import {
  ACROSS_SLANT, ALMOST_ALONG_COAST, ALONG_COAST, bandWithMiddles, box, circle, coastNeighbour, expectSound, face, idAt, kindsOf, landAt, N, oneYear, piecesAt, PLAIN, S, seamToSeam, seamToSeamWithMiddles, slantedBand, type Face, type Kinds, type LonLat, type RingSpec,
} from '../fixtures-world-circling';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { createDrillBootstrap, createSharedIdMint } from '../tool-bootstraps';
import { DRILL_FLOW, useDrillTool } from './useDrillTool';
import { drillOnScreen } from '../../test-support/screen-proposals';

/**
 * `target` から範囲をくり抜いて、穴あけの判定結果と、判定に通れば確定手続きの結果を返す。新しい地物の番号は
 * NEW1。
 */
function tryDrill(root: DomainRoot, target: string, region: readonly LonLat[], year = 1000) {
  let n = 0;
  const ids = {
    nextFeatureId: () => asFeatureId('NEW1'),
    nextVertexId: () => asVertexId(`new-v${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r${String((n += 1))}`),
  };
  const feature = featureByIdAt(root, Y(year), F(target)) as LeafFeature;
  const drilled = drillOnScreen(root, {
    target: feature,
    store: verticesAt(root, Y(year)),
    region: region.map(([lon, lat]) => createCoordinate(lon, lat)),
    editBaseTime: Y(year),
    newProperties: { attributes: createBasicAttributes('新', 0, 9999), color: feature.color },
    ids,
  });
  if (drilled.status === DRILL_STATUS.Rejected) return { reason: drilled.reason };
  return createLiveDrillBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId })
    .startProcess(toEditProposal(drilled.proposal, Y(year)));
}
function drill(...args: Parameters<typeof tryDrill>): DomainRoot {
  const result = tryDrill(...args);
  if ('reason' in result || result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result).slice(0, 400));
  return result.state;
}
const drawn = (region: readonly LonLat[]): WorldArea =>
  [{ outer: ordinaryRing(region.map(([lon, lat]) => createCoordinate(lon, lat))), holes: [] }];

describe('普通の輪の両端が重なる面の穴あけ（B665）', () => {
  it('穴をあける帯に同じ形の錨があっても、海岸線と両端を一緒に切れる', () => {
    const a = seamToSeam(-85);
    const before = project([hist('A', [1000, 1500].map((year) => ({ year, features: [a.feature], vertices: a.vertices })))]);
    const root = reopen(drill(before, 'A', box(170, -75, 190, -65).at, 1200));
    expect(issues(root)).toEqual([]);
    expect(piecesAt(root, 'A', 1200)).toHaveLength(2);
    expect(piecesAt(root, 'A', 1500)).toEqual(['A']);
    for (const year of [1000, 1200, 1500]) {
      const pieces = piecesAt(root, 'A', year).flatMap((id) => landAt(root, id, year)!);
      expect(sameWorldLand(pieces, landAt(before, 'A', year)!)).toBe(true);
    }
  });

  it.each([[170, 180], [-180, -170]])('東西の端に沿う切り口の途中に置いた頂点も、両側で共有する（%i〜%i 度）', (west, east) => {
    const a = seamToSeam(-85);
    const later = project([hist('A', [1000, 1500].map((year) => ({ year, features: [a.feature], vertices: a.vertices })))]);
    const shared = project([oneYear(a), oneYear(coastNeighbour(true))]);
    const region: readonly LonLat[] = west === 170
      ? [[west, -82], [east, -82], [east, -78], [east, -74], [west, -74]]
      : [[west, -82], [east, -82], [east, -74], [west, -74], [west, -78]];
    for (const before of [later, shared]) {
      const root = reopen(drill(before, 'A', region));
      expectSound(root, before, 'A');
      const middle = idAt(root, 'A', [-180, -78]);
      expect(middle).toBeDefined();
      expect(idAt(root, 'NEW1', [-180, -78])).toBe(middle);
    }
  });

  it.each([[170, 180], [-180, -170]])('元から東西の端にある頂点を切り口が通っても、両側で共有する（%i〜%i 度）', (west, east) => {
    const a = seamToSeamWithMiddles();
    const before = project([hist('A', [1000, 1500].map((year) => ({ year, features: [a.feature], vertices: a.vertices })))]);
    const root = reopen(drill(before, 'A', box(west, -82, east, -74).at, 1200));
    expect(issues(root)).toEqual([]);
    const middle = idAt(root, 'A', [-180, -78], 1200);
    expect(middle).toBeDefined();
    expect(idAt(root, 'NEW1', [-180, -78], 1200)).toBe(middle);
    expect(referencedVertexIds(featureByIdAt(root, Y(1500), F('A'))!)).toEqual(referencedVertexIds(a.feature));
  });

  it.each([
    ['両側', [-72], [-72]], ['東側だけ', [-72], []], ['西側だけ', [], [-80]],
  ] as const)('途中の頂点が%sにある帯に、より新しい歴史の錨より前の年で穴をあけられる（B1056）', (_, east, west) => {
    const a = bandWithMiddles(east, west);
    const before = project([hist('A', [1000, 1600].map((year) => ({ year, features: [a.feature], vertices: a.vertices })))]);
    for (const region of [box(-125, -78, -105, -69).at, box(-125, -88, -105, -60).at, box(150, -78, 250, -55).at]) {
      const root = reopen(drill(before, 'A', region, 1300));
      expect(issues(root)).toEqual([]);
      expect(piecesAt(root, 'A', 1300)).toHaveLength(2);
      const lands = piecesAt(root, 'A', 1300).flatMap((id) => landAt(root, id, 1300)!);
      expect(sameWorldLand(lands, landAt(before, 'A', 1300)!)).toBe(true);
      const later = referencedVertexIds(featureByIdAt(root, Y(1600), F('A'))!);
      expect(later.length).toBeGreaterThanOrEqual(a.vertices.length);
      expect(new Set(later).size).toBe(later.length);
      expect(sameWorldLand(landAt(root, 'A', 1600)!, landAt(before, 'A', 1600)!)).toBe(true);
    }
  });

  it.each(ACROSS_SLANT)('両端の頂点を、より新しい歴史の錨か隣が使っていても、斜めの海岸線をまたぐ%sをくり抜ける（B1056）', (_, region) => {
    const a = slantedBand();
    const alone = reopen(drill(project([oneYear(a)]), 'A', region));
    const later = project([hist('A', [1000, 1600].map((year) => ({ year, features: [a.feature], vertices: a.vertices })))]);
    const shared = project([oneYear(a), oneYear(coastNeighbour(true, a))]);
    for (const [before, year] of [[later, 1300], [shared, 1000]] as const) {
      const root = reopen(drill(before, 'A', region, year));
      expect(issues(root)).toEqual([]);
      // 両端の頂点を使うものが無いときと、同じ土地に分かれる。
      for (const id of ['A', 'NEW1']) expect(sameWorldLand(landAt(root, id, year)!, landAt(alone, id)!)).toBe(true);
    }
    const kept = reopen(drill(later, 'A', region, 1300));
    const ids = referencedVertexIds(featureByIdAt(kept, Y(1600), F('A'))!);
    expect(new Set(ids).size).toBe(ids.length);
    expect(sameWorldLand(landAt(kept, 'A', 1600)!, landAt(later, 'A', 1600)!)).toBe(true);
    // 隣は土地を変えず、海岸線の切り口を、両側の片と同じ頂点で持つ。
    const root = reopen(drill(shared, 'A', region));
    expectSound(root, shared, 'A');
    const idsOf = (r: DomainRoot, id: string) => referencedVertexIds(featureByIdAt(r, Y(1000), F(id))!);
    const cuts = idsOf(root, 'C').filter((id) => !idsOf(shared, 'C').includes(id));
    expect(cuts).toHaveLength(2);
    for (const id of ['A', 'NEW1']) expect(idsOf(root, id)).toEqual(expect.arrayContaining(cuts));
  });

  it.each([[[1000], 1000], [[1000, 1600], 1300]] as const)(
    '海岸線にほぼ重なる辺を持つ範囲をくり抜くと、2 つの形が切り口を同じ頂点で持つ（歴史の錨 %j、%i 年。B1056）', (years, year) => {
      const { band, loop, cut } = ALMOST_ALONG_COAST;
      const before = project([hist('A', years.map((at) => ({ year: at, features: [band.feature], vertices: band.vertices })))]);
      const root = reopen(drill(before, 'A', loop, year));
      expect(issues(root)).toEqual([]);
      expect(piecesAt(root, 'A', year)).toHaveLength(2);
      expect(sameWorldLand(piecesAt(root, 'A', year).flatMap((id) => landAt(root, id, year)!), landAt(before, 'A', year)!)).toBe(true);
      const shared = idAt(root, 'A', cut, year);
      expect(shared).toBeDefined();
      expect(idAt(root, 'NEW1', cut, year)).toBe(shared);
      for (const later of years.filter((at) => at > year)) {
        expect(sameWorldLand(landAt(root, 'A', later)!, landAt(before, 'A', later)!)).toBe(true);
      }
    });

  it('東西の端の辺が途中だけ重なる帯を、北から南まで切り抜ける', () => {
    const points = ([[-180, -70], [-90, -70], [0, -70], [90, -70], [-180, -71], [-180, -84], [90, -85], [0, -85], [-90, -85], [-180, -85]] as const)
      .map(([lon, lat], i) => [String(i), lon, lat] as const);
    const before = project([oneYear({ feature: leafOf('A', points.map(([id]) => id)), vertices: verts(points) })]);
    const root = reopen(drill(before, 'A', box(-170, -88, -160, -65).at));
    expectSound(root, before, 'A');
    expect(piecesAt(root, 'A').map((id) => worldAreaDeg2(landAt(root, id)!)).sort()).toEqual([150, 5160]);
  });

  it.each([[-180, -170], [170, 180]])('隣と両端を共有し、片側だけを切り欠くと、切り口の南端を共有する（%i〜%i 度）', (west, east) => {
    const before = project([oneYear(seamToSeam(-90)), oneYear(coastNeighbour(true))]);
    const root = reopen(drill(before, 'A', box(west, -75, east, -70).at));
    expectSound(root, before, 'A');
    const corner = idAt(root, 'A', [-180, -75]);
    expect(corner).toBeDefined();
    expect(idAt(root, 'NEW1', [-180, -75])).toBe(corner);
  });

  it.each([false, true])('東西の端と海岸線を一緒に切ると、隣も切り口を共有する（両端を共有 %s）', (both) => {
    const before = project([oneYear(seamToSeam(-90)), oneYear(coastNeighbour(both))]);
    const root = reopen(drill(before, 'A', box(170, -75, 190, -65).at));
    expectSound(root, before, 'A');
    for (const lon of both ? [170, -170] : [170]) {
      const corner = idAt(root, 'C', [lon, -70]);
      expect(corner).toBeDefined();
      for (const id of ['A', 'NEW1']) expect(idAt(root, id, [lon, -70])).toBe(corner);
    }
    const ids = referencedVertexIds(featureByIdAt(root, Y(1000), F('NEW1'))!);
    expect(ids).toEqual(expect.arrayContaining(both ? ['0', '4'] : ['4']));
  });

  it.each([false, true])('帯の内側で東西をまたいで穴をあけても、別の年の境を保つ（両端を共有 %s）', (both) => {
    const c = coastNeighbour(both);
    const before = project([oneYear(seamToSeam(-85)), hist('C', [1000, 1500].map((year) =>
      ({ year, features: [c.feature], vertices: c.vertices })))]);
    const root = reopen(drill(before, 'A', box(170, -81, 190, -78).at, 1200));
    expect(issues(root)).toEqual([]);
    expect(starts(root, 'C')).toEqual(['1000', '1500']);
    for (const year of [1000, 1200, 1500]) {
      const ids = (id: string) => referencedVertexIds(featureByIdAt(root, Y(year), F(id))!);
      expect(ids('A')).toEqual(expect.arrayContaining(ids('C').slice(0, both ? 5 : 2)));
      const pieces = piecesAt(root, 'A', year).flatMap((id) => landAt(root, id, year)!);
      expect(sameWorldLand(pieces, landAt(before, 'A', year)!)).toBe(true);
    }
  });

  it.each([box(120, -75, 145, -65), box(0, -88, 1, -87)])('両端とも隣と共有したまま穴をあける（%j）', ({ at }) => {
    const before = project([oneYear(seamToSeam(-90)), oneYear(coastNeighbour(true))]);
    const root = reopen(drill(before, 'A', at));
    expectSound(root, before, 'A');
    for (const id of ['A', 'C']) {
      expect(referencedVertexIds(featureByIdAt(root, Y(1000), F(id))!)).toEqual(expect.arrayContaining(['0', '4']));
    }
  });

  it.each([box(120, -75, 145, -65), box(0, -88, 1, -87)])('切り口から離れた東端も隣と共有し続ける（%j）', ({ at }) => {
    const before = project([oneYear(seamToSeam(-90)), oneYear(coastNeighbour(false))]);
    expect(issues(before)).toEqual([]);
    const root = reopen(drill(before, 'A', at));
    expectSound(root, before, 'A');
    const corner = idAt(root, 'C', [-180, -70]);
    expect(corner).toBeDefined();
    expect(idAt(root, 'A', [-180, -70])).toBe(corner);
  });

  it.each([[-180, -170], [170, 180], [-180, -90], [90, 180]])('経度 %i 度から %i 度まで海岸線を切り欠くと、東西の端にある切り口の頂点を共有する', (west, east) => {
    const before = project([oneYear(seamToSeam(-90))]);
    const root = drill(before, 'A', box(west, -75, east, -70).at);
    expectSound(root, before, 'A');
    const corner = idAt(root, 'A', [-180, -70]);
    expect(corner).toBeDefined();
    expect(idAt(root, 'NEW1', [-180, -70])).toBe(corner);
  });

  it.each([
    ['南極まで届く面の中', -90, box(0, -88, 1, -87).at],
    ['帯の東西の端をまたぐ範囲', -85, box(170, -81, 190, -78).at],
    ['東西の端と海岸線をまたぐ範囲', -90, box(170, -75, 190, -65).at],
  ] as const)('%s', (_, south, region) => {
    const before = project([oneYear(seamToSeam(south))]);
    const root = drill(before, 'A', region);
    expectSound(root, before, 'A');
    expect(kindsOf(root, 'A').flat()).toContain(S);
  });
});

const CAP = circle(60, N);
const ONE: RingSpec = { at: [[77, 60]], side: N };
const TWO: RingSpec = { at: [[0, 60], [100, 60]], side: N };
const BAND = [circle(40, N), [circle(60, N)]] as const;
const INSIDE = box(10, 65, 30, 75).at;
const TOUCHING = box(10, 60, 30, 70).at;
/** 経度 `west` から東へちょうど 1 周し、同じ経線を通って戻る範囲。東西の端は重なる。 */
const oneTurn = (west: number, from: number, to: number): LonLat[] => {
  const lons = [0, 90, 180, 270, 360].map((step) => west + step);
  return [...lons.map((lon) => [lon, from] as const), ...lons.reverse().map((lon) => [lon, to] as const)];
};

describe('世界を一周する輪郭を持つ面の穴あけ', () => {
  const CASES: readonly (readonly [string, Face, readonly LonLat[], Kinds])[] = [
    ['土地の中の範囲', face('A', CAP), INSIDE, [[N, PLAIN], [PLAIN]]],
    ['経度 180 度をまたぐ範囲', face('A', CAP), [[170, 65], [-170, 65], [-170, 75], [170, 75]], [[N, PLAIN], [PLAIN]]],
    ['1 周ずれた経度で描いた範囲', face('A', CAP), INSIDE.map(([lon, lat]) => [lon + 360, lat] as const), [[N, PLAIN], [PLAIN]]],
    ['幅が半周を超える範囲', face('A', CAP), [[-150, 65], [-50, 65], [50, 65], [150, 65], [150, 75], [50, 75], [-50, 75], [-150, 75]], [[N, PLAIN], [PLAIN]]],
    ['極のすぐ手前までの範囲', face('A', CAP), box(10, 65, 30, 89.999999).at, [[N, PLAIN], [PLAIN]]],
    ['描いた点が極にある範囲', face('A', CAP), box(10, 70, 30, 90).at, [[N, PLAIN], [PLAIN]]],
    ['目盛りの外の点を持つ範囲', face('A', CAP), [[10.00000003, 65], [30, 65.00000004], [20.12345678901, 75]], [[N, PLAIN], [PLAIN]]],
    ['南極側の面', face('A', circle(-60, S)), box(10, -75, 30, -65).at, [[S, PLAIN], [PLAIN]]],
    ['頂点が西回りに並ぶ面', face('A', { at: [[0, 60], [-120, 60], [120, 60]], side: N }), TOUCHING, [[N], [PLAIN]]],
    ['1 点の円の中', face('A', ONE), INSIDE, [[N, PLAIN], [PLAIN]]],
    ['2 点の輪の中', face('A', TWO), INSIDE, [[N, PLAIN], [PLAIN]]],
    ['海岸線に辺で接する範囲', face('A', CAP), TOUCHING, [[N], [PLAIN]]],
    ['海岸線に 1 点で接する範囲', face('A', CAP), [[20, 60], [30, 70], [10, 70]], [[N, PLAIN], [PLAIN]]],
    ['海岸線の頂点に接する範囲', face('A', CAP), [[0, 60], [30, 70], [10, 70]], [[N, PLAIN], [PLAIN]]],
    ['海岸線の頂点をはさんで接する範囲', face('A', CAP), box(100, 60, 140, 70).at, [[N], [PLAIN]]],
    ['1 点の円に接する範囲', face('A', ONE), TOUCHING, [[N], [PLAIN]]],
    ['1 点の円の頂点をはさんで接する範囲', face('A', ONE), box(70, 60, 90, 70).at, [[N], [PLAIN]]],
    ['2 点の輪の短いほうの辺に接する範囲', face('A', TWO), TOUCHING, [[N], [PLAIN]]],
    ['2 点の輪の長いほうの辺に接する範囲', face('A', TWO), box(-170, 60, -150, 70).at, [[N], [PLAIN]]],
    ['2 点の輪の両方の辺に接する範囲', face('A', TWO), box(50, 60, 170, 70).at, [[N], [PLAIN]]],
    ['南極側の 2 点の輪に接する範囲', face('A', { at: [[0, -60], [100, -60]], side: S }), box(-170, -70, -150, -60).at, [[S], [PLAIN]]],
    ['両側が一周する土地の中', face('A', ...BAND), box(10, 45, 30, 55).at, [[N, N, PLAIN], [PLAIN]]],
    ['両側が一周する土地の片側に接する範囲', face('A', ...BAND), box(10, 50, 30, 60).at, [[N, N], [PLAIN]]],
    ['両側が一周する土地の両側に接する範囲', face('A', ...BAND), box(10, 40, 30, 60).at, [[PLAIN], [PLAIN]]],
    ['離れた所に普通の穴がある面', face('A', CAP, [box(50, 65, 60, 75)]), INSIDE, [[N, PLAIN, PLAIN], [PLAIN]]],
    ['普通の穴に辺で接する範囲', face('A', CAP, [box(30, 65, 40, 75)]), INSIDE, [[N, PLAIN], [PLAIN]]],
    ['飛び地のある面の、一周の土地の中', face('A', CAP, [], [box(10, 20, 30, 40)]), INSIDE, [[N, PLAIN, PLAIN], [PLAIN]]],
    ['飛び地の中', face('A', CAP, [], [box(10, 20, 30, 40)]), box(15, 25, 25, 35).at, [[N, PLAIN, PLAIN], [PLAIN]]],
    ['穴の中の島の中', face('A', CAP, [box(10, 65, 40, 80)], [box(15, 68, 35, 78)]), box(20, 70, 30, 75).at, [[N, PLAIN, PLAIN, PLAIN], [PLAIN]]],
  ];
  it.each(CASES)('%s: 重ならず、合わせると元の土地になる', (_, a, region, kinds) => {
    const before = project([oneYear(a)]);
    const root = drill(before, 'A', region);
    expect(kindsOf(root, 'A')).toEqual(kinds);
    expectSound(root, before, 'A');
    expect(sameWorldLand(landAt(root, 'NEW1')!, drawn(region))).toBe(true);
  });

  it.each([10, 15, 170])('極の経度 %d を押した範囲は、両隣の頂点からまっすぐ極へ届く範囲と同じ', (lon) => {
    const before = project([oneYear(face('A', CAP))]);
    const root = drill(before, 'A', [[10, 70], [20, 70], [lon, 90]]);
    expect(kindsOf(root, 'A')).toEqual([[N, PLAIN], [PLAIN]]);
    expectSound(root, before, 'A');
    expect(sameWorldLand(landAt(root, 'NEW1')!, drawn(box(10, 70, 20, 90).at))).toBe(true);
  });

  it('地図のクリックで一周の面を穴あけの対象に選べ、描いていない面は選べない', () => {
    const root = project([oneYear(face('A', ...BAND))]);
    const pick = (lon: number, lat: number, drawnOnMap = true) =>
      createDrillBootstrap(() => root, () => Y(1000), createSharedIdMint(() => root), () => drawnOnMap).featureAtPoint(createCoordinate(lon, lat));
    expect([pick(20, 50), pick(-179, 50), pick(20, 70), pick(20, 30)]).toEqual(['A', 'A', null, null]);
    expect(pick(20, 50, false)).toBeNull();
  });

  it('輪の番号と、範囲に接しない海岸線の頂点は変わらない', () => {
    const before = project([oneYear(face('A', CAP))]);
    const root = drill(before, 'A', INSIDE);
    const [was, now] = [before, root].map((r) => (featureByIdAt(r, Y(1000), F('A')) as LeafFeature).shape.rings[0]!);
    expect(now!.id).toBe(was!.id);
    expect([...now!.vertexIds].sort()).toEqual([...was!.vertexIds].sort());
    for (const at of INSIDE) expect(idAt(root, 'A', at)).toBe(idAt(root, 'NEW1', at));
  });

  it('上位領域の下位領域に穴をあけると、新しい地物も同じ上位領域に入る', () => {
    const a = face('A', CAP, [], [], { parent: 'P' });
    const before = project([hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]), oneYear(a)]);
    const root = drill(before, 'A', INSIDE);
    expect(featureByIdAt(root, Y(1000), F('NEW1'))?.parentId).toBe(F('P'));
    expect(issues(root)).toEqual([]);
  });

  const LOOP: readonly LonLat[] = [[0, 70], [120, 70], [240, 70]];
  it.each([
    ['世界を一周する範囲', face('A', CAP), LOOP, DRILL_REJECT.RegionCirclesWorld],
    ['世界を一周する西回りの範囲', face('A', CAP), [...LOOP].reverse(), DRILL_REJECT.RegionCirclesWorld],
    ['南極側で世界を一周する範囲', face('A', circle(-60, S)), LOOP.map(([lon, lat]) => [lon, -lat] as const), DRILL_REJECT.RegionCirclesWorld],
    ['幅がちょうど 1 周で、海岸線から極まで届く（面の全部の）範囲', face('A', CAP), oneTurn(-180, 60, 90), DRILL_REJECT.WholeLand],
    ['1 周よりわずかに長い範囲', face('A', CAP), [[-180, 70], [-60, 70], [60, 70], [180.001, 70], [180.001, 80], [60, 80], [-60, 80], [-180, 80]], DRILL_REJECT.SelfIntersecting],
    ['1 周より長く、自分の土地に重なる範囲', face('A', CAP),
      [...[0, 100, 200, 300, 400].map((lon) => [lon, 65] as const), ...[400, 300, 200, 100, 0].map((lon) => [lon, 75] as const)], DRILL_REJECT.SelfIntersecting],
    ['ちょうど 180 度の辺を持つ範囲', face('A', CAP), [[0, 65], [180, 65], [90, 75]], DRILL_REJECT.DrawnLongEdge],
    ['幅がちょうど 180 度の範囲', face('A', CAP), [[-90, 70], [90, 70], [90, 80], [-90, 80]], DRILL_REJECT.DrawnLongEdge],
    ['一周の穴の中の範囲', face('A', ...BAND), INSIDE, DRILL_REJECT.NoLand],
  ] as const)('%sは、理由を言って断る', (_, a, region, reason) => {
    expect(tryDrill(project([oneYear(a)]), 'A', region)).toEqual({ reason });
  });
});

describe('［穴あけを確定］を押した所での断り', () => {
  const confirm = (target: Face, region: readonly LonLat[]) => {
    const store = createVertexStore(target.vertices);
    const { result } = renderHook(() => useDrillTool({
      resolveFeature: () => target.feature,
      resolveStore: () => store,
      anchorTime: () => Y(1000),
      ids: { nextFeatureId: () => asFeatureId('N'), nextVertexId: () => asVertexId('n'), nextRingId: () => asRingId('n') },
      startProcess: () => { throw new Error('保存まで進まない'); },
      onCommitted: () => undefined,
    }));
    act(() => { result.current.start(); });
    act(() => { result.current.handleClick(createCoordinate(0, 0), target.feature.id); });
    for (const [lon, lat] of region) act(() => { result.current.handleClick(createCoordinate(lon, lat), null); });
    act(() => { result.current.confirmRegion(); });
    return result.current;
  };

  it.each([
    ['東回り', [[0, 70], [120, 70], [-120, 70]]], ['西回り', [[0, 70], [-120, 70], [120, 70]]],
  ] as const)('%sで世界を一周する範囲は、名前の入力へ進まず、点を残して、代わりの方法を言う', (_, region) => {
    const drill = confirm(face('A', CAP), region);
    expect(drill.flow).toBe(DRILL_FLOW.DrawingRegion);
    expect(drill.region).toHaveLength(3);
    expect(drill.message).toContain('分割ツールで、世界を一周する分断線');
  });

  it('世界を一周しない範囲は、今までどおり名前の入力へ進む', () => {
    for (const region of [INSIDE, oneTurn(-180, 70, 80)]) {
      const drill = confirm(face('A', CAP), region);
      expect([drill.flow, drill.message]).toEqual([DRILL_FLOW.EnteringProperties, null]);
    }
  });
});

describe('普通の面の穴あけとの対応', () => {
  /** 一周の面の海岸線は、普通の面の南の辺と同じ緯度にある。 */
  const wide: RingSpec = { at: [[-90, 60], [0, 60], [90, 60], [90, 85], [0, 85], [-90, 85]] };
  const HOLE = box(15, 65, 25, 75);
  const ISLES = [box(12, 20, 20, 30), box(-60, 20, -50, 30)];
  const SLANTED: readonly LonLat[] = [[0, 50], [70, 61]];
  /** 地物ごとの輪の数。断りは理由。 */
  const outcome = (f: Face, region: readonly LonLat[]): unknown => {
    const result = tryDrill(project([oneYear(f)]), 'A', region);
    if ('reason' in result) return result.reason;
    return result.status === PROCESS_STATUS.Committed ? kindsOf(result.state, 'A').map((rings) => rings.length) : result.status;
  };
  it.each([
    ['土地の中', INSIDE, [], []],
    ['海岸線に辺で接する', TOUCHING, [], []],
    ['海岸線に 1 点で接する', [[20, 60], [30, 70], [10, 70]], [], []],
    ['海岸線に 2 点で接する', [[10, 60], [20, 65], [30, 60], [30, 75], [10, 75]], [], []],
    ['海岸線をまたぐ', box(10, 50, 30, 70).at, [], []],
    ['頂点は全部中で、辺だけが穴を横切る', [[10, 70], [30, 70], [30, 72], [10, 72]], [HOLE], []],
    ['海岸線を 0.00001 度だけはみ出す', [[20, 59.99999], [30, 70], [10, 70]], [], []],
    ['普通の穴を囲む', box(10, 62, 30, 80).at, [HOLE], []],
    ['普通の穴に重なる', box(10, 62, 20, 80).at, [HOLE], []],
    ['普通の穴の中', box(17, 67, 23, 73).at, [HOLE], []],
    ['普通の穴に接する', box(5, 65, 15, 75).at, [HOLE], []],
    ['普通の穴と海岸線の両方に接する', box(15, 60, 25, 65).at, [HOLE], []],
    ['飛び地の中', box(14, 22, 18, 28).at, [], ISLES],
    ['飛び地の全部', ISLES[0]!.at, [], ISLES],
    ['飛び地をはみ出す', box(10, 22, 18, 28).at, [], ISLES],
    ['2 つの飛び地を囲む', box(-70, 10, 30, 40).at, [], ISLES],
    ['海の中', box(10, 0, 30, 10).at, [], []],
    ['2 点', [[10, 65], [30, 65]], [], []],
    ['一直線', [[10, 65], [20, 65], [30, 65]], [], []],
    ['同じ点が続く', [[10, 65], [10, 65], [30, 65], [20, 75]], [], []],
    ['自分と交わる', [[10, 65], [30, 75], [30, 65], [10, 75]], [], []],
    ['自分に 1 点で触れる', [[10, 65], [20, 70], [30, 65], [30, 75], [20, 70], [10, 75]], [], []],
  ] as const)('%s: 輪の数・断りの理由が普通の面と同じ', (_, region, holes, more) => {
    expect(outcome(face('A', CAP, holes, more), region)).toEqual(outcome(face('A', wide, holes, more), region));
  });

  it('斜めの海岸線の途中へ丸めた点で接する範囲は、どの場所でも穴をあけられる', () => {
    const a = face('A', { at: [...SLANTED, [-120, 55]], side: N });
    const before = project([oneYear(a)]);
    for (let i = 1; i < 60; i += 1) {
      const at = (lon: number): LonLat => [lon, Math.round((50 + (11 * lon) / 70) * 1e7) / 1e7];
      const [west, east] = [at(i), at(i + 5)];
      const root = drill(before, 'A', [west, east, [i + 5, 70], [i, 70]]);
      expectSound(root, before, 'A');
    }
  });

  const later = (id: string, now: Face, after: Face) => hist(id, [
    { year: 1000, end: 1500, features: [now.feature], vertices: now.vertices },
    { year: 1500, features: [after.feature], vertices: after.vertices },
  ]);
  it('より新しい年の歴史の錨の形が同じとき・違うときの扱いが、普通の面と同じ', () => {
    const moved = { plain: face('A', { ...wide, at: wide.at.map(([lon, lat]) => [lon, lat === 60 ? 55 : lat]) }), circling: face('A', circle(55, N)) };
    const statusOf = (now: Face, after: Face) => {
      const result = tryDrill(project([later('A', now, after)]), 'A', TOUCHING);
      if ('reason' in result) return [result.reason];
      return result.status === PROCESS_STATUS.Committed ? [result.status, starts(result.state, 'A'), starts(result.state, 'NEW1')] : [result.status];
    };
    const [plain, circling] = [face('A', wide), face('A', CAP)];
    expect(statusOf(circling, circling)).toEqual(statusOf(plain, plain));
    expect(statusOf(circling, moved.circling)).toEqual(statusOf(plain, moved.plain));
  });
});

describe('幅がちょうど 1 周の範囲', () => {
  const FACES: readonly (readonly [string, RingSpec])[] = [
    ['3 点の輪', CAP], ['1 点の円', ONE], ['2 点の輪', TWO],
    ['南極側の 3 点の輪', circle(-60, S)], ['南極側の 1 点の円', { at: [[77, -60]], side: S }], ['南極側の 2 点の輪', { at: [[0, -60], [100, -60]], side: S }],
  ];
  const CASES = FACES.flatMap(([name, coast]) => [-180, 0].flatMap((west) => ([[70, 80], [70, 90], [60, 70]] as const).map(
    ([from, to]) => [name, west, from, to, coast] as const,
  )));
  /** 地物ごとの、一周する輪の数。くり抜く帯の両側に一周の輪ができ、普通の輪はできない。 */
  const ringCounts = (root: DomainRoot): number[] => kindsOf(root, 'A').map((rings) => {
    expect(rings).not.toContain(PLAIN);
    return rings.length;
  });
  it.each(CASES)('%s、始まりの経度 %d、緯度 %d〜%d', (_, west, from, to, coast) => {
    const sign = coast.side === S ? -1 : 1;
    const before = project([oneYear(face('A', coast))]);
    const region = oneTurn(west, from, to).map(([lon, lat]) => [lon, lat * sign] as const);
    const root = drill(before, 'A', region);
    expect(ringCounts(root)).toEqual(to === 90 ? [2, 1] : from === 60 ? [1, 2] : [3, 2]);
    expectSound(root, before, 'A');
    expect(isCalculable(landAt(root, 'A')!) && isCalculable(landAt(root, 'NEW1')!)).toBe(true);
    for (const id of ['A', 'NEW1']) expect(sameWorldLand(landAt(reopen(root), id)!, landAt(root, id)!)).toBe(true);
    // 内側の縁の頂点は、くり抜いた面と残りの面が共有する。
    for (const edge of [from, to].filter((lat) => lat !== 60 && lat !== 90)) {
      for (const lon of [-180, -90, 0, 90]) {
        expect(idAt(root, 'NEW1', [lon, edge * sign])).toBeDefined();
        expect(idAt(root, 'A', [lon, edge * sign])).toBe(idAt(root, 'NEW1', [lon, edge * sign]));
      }
    }
  });

  it('東西の端の緯度がずれて、端の一部だけが重なる範囲も、土地は正しい', () => {
    const before = project([oneYear(face('A', CAP))]);
    const root = drill(before, 'A', [[-180, 70], [-60, 70], [60, 70], [180, 72], [180, 80], [60, 80], [-60, 80], [-180, 80]]);
    expect(ringCounts(root)).toEqual([3, 2]);
    expectSound(root, before, 'A');
  });

  const BAND_ONE = face('A', { at: [[7, 40]], side: N }, [ONE]);
  const NEIGHBOURS: readonly (readonly [string, Face, Face, Face, number, number, number])[] = [
    ['3 点の輪の南の隣', face('A', CAP), face('B', circle(30, N), [circle(60, N)]), face('B', circle(30, N), [circle(55, N)]), 60, 60, 70],
    ['1 点の円の南の隣', face('A', ONE), face('B', { at: [[7, 30]], side: N }, [ONE]), face('B', { at: [[7, 30]], side: N }, [{ at: [[77, 55]], side: N }]), 60, 60, 70],
    ['南の隣が普通の面', face('A', CAP), face('B', box(0, 40, 120, 60)), face('B', box(0, 40, 120, 55)), 60, 60, 70],
    ['一周の穴の中の面', face('A', ...BAND), face('B', CAP), face('B', circle(65, N)), 60, 50, 60],
    ['1 点の一周の穴の中の面', BAND_ONE, face('B', ONE), face('B', { at: [[77, 65]], side: N }), 60, 50, 60],
  ];
  it.each(NEIGHBOURS)('%s: 接する海岸線の切り口が、同じ形の年にだけ入る', (_, target, next, away, coast, from, to) => {
    for (const after of [next, away]) {
      const before = project([
        hist('A', [1000, 1500].map((year) => ({ year, features: [target.feature], vertices: target.vertices }))),
        hist('B', [{ year: 1000, end: 1500, features: [next.feature], vertices: next.vertices }, { year: 1500, features: [after.feature], vertices: after.vertices }]),
      ]);
      const root = drill(before, 'A', oneTurn(-180, from, to));
      expectSound(root, before, 'A');
      for (const year of [1000, 1500]) {
        const lands = piecesAt(root, 'A', year).map((piece) => landAt(root, piece, year)!);
        expect(sameWorldLand(lands.flat(), landAt(before, 'A', year)!)).toBe(true);
        expect(sameWorldLand(landAt(root, 'B', year)!, landAt(before, 'B', year)!)).toBe(true);
        // 経度 90 度の切り口は、どの隣の辺の途中にも乗る。
        expect(idAt(root, 'NEW1', [90, coast])).toBeDefined();
        expect(idAt(root, 'B', [90, coast], year)).toBe(year === 1000 || after === next ? idAt(root, 'NEW1', [90, coast]) : undefined);
      }
    }
  });
});

describe('海岸線を共有する隣の面', () => {
  const FAR = box(-170, 60, -150, 70).at;
  /** 1500 年の隣は、同じ形のままか、別の頂点で離れた形。 */
  const CASES: readonly (readonly [string, Face, Face, Face, readonly LonLat[]])[] = [
    ['3 点の輪に穴をあけ、隣は普通の面', face('A', CAP), face('B', box(0, 40, 120, 60)), face('B', box(0, 40, 120, 55)), TOUCHING],
    ['3 点の輪に穴をあけ、隣は反対の極の側', face('A', CAP), face('B', circle(60, S)), face('B', circle(55, S)), TOUCHING],
    ['1 点の円に穴をあけ、隣は反対の極の側', face('A', ONE), face('B', { at: ONE.at, side: S }), face('B', { at: [[77, 55]], side: S }), FAR],
    ['2 点の輪に短いほうの辺で穴をあけ、隣は普通の面', face('A', TWO), face('B', box(0, 40, 100, 60)), face('B', box(0, 40, 100, 55)), TOUCHING],
    ['2 点の輪に長いほうの辺で穴をあけ、隣は反対の極の側', face('A', TWO), face('B', { at: TWO.at, side: S }), face('B', { at: [[0, 55], [100, 55]], side: S }), FAR],
    ['普通の面に穴をあけ、隣は 2 点の輪', face('A', box(0, 40, 100, 60)), face('B', TWO), face('B', { at: [[0, 65], [100, 65]], side: N }), box(10, 50, 30, 60).at],
  ];
  it.each(CASES)('%s: 同じ形の年には同じ頂点が入り、離れた形の年は変わらない', (_, target, next, away, region) => {
    const cuts = region.filter(([, lat]) => lat === 60);
    expect(cuts).toHaveLength(2);
    for (const after of [next, away]) {
      for (const own of [
        oneYear(target),
        hist('A', [1000, 1500].map((year) => ({ year, features: [target.feature], vertices: target.vertices }))),
      ]) {
        const before = project([own, hist('B', [
          { year: 1000, end: 1500, features: [next.feature], vertices: next.vertices },
          { year: 1500, features: [after.feature], vertices: after.vertices },
        ])]);
        const root = drill(before, 'A', region);
        expectSound(root, before, 'A');
        for (const year of [1000, 1500]) {
          const lands = piecesAt(root, 'A', year).map((piece) => landAt(root, piece, year)!);
          expect(sameWorldLand(lands.flat(), landAt(before, 'A', year)!)).toBe(true);
          expect(sameWorldLand(landAt(root, 'B', year)!, landAt(before, 'B', year)!)).toBe(true);
          for (const cut of cuts) {
            expect(idAt(root, 'A', cut)).toBeDefined();
            expect(idAt(root, 'B', cut, year)).toBe(year === 1000 || after === next ? idAt(root, 'A', cut) : undefined);
            for (const piece of piecesAt(root, 'A', year)) expect(idAt(root, piece, cut, year)).toBe(idAt(root, 'A', cut));
          }
        }
      }
    }
  });

  it.each([1000, 1100])('1 点の輪の、角の真裏の点に接する範囲は、%d 年からの隣にもその点を入れる', (start) => {
    const cap: RingSpec = { at: [[0, 70]], side: N };
    const a = face('A', circle(40, N), [cap]);
    const h = face('H', cap);
    const before = project([oneYear(a), hist('H', [{ year: start, features: [h.feature], vertices: h.vertices }])]);
    const root = drill(before, 'A', [[180, 70], [170, 60], [190, 60]]);
    expect(issues(root)).toEqual([]);
    const at = [-180, 70] as const;
    expect(idAt(root, 'H', at, start)).toBeDefined();
    expect(idAt(root, 'H', at, start)).toBe(idAt(root, 'A', at, start));
    expect(idAt(root, 'NEW1', at, start)).toBe(idAt(root, 'A', at, start));
    expect(sameWorldLand(landAt(root, 'H', start)!, landAt(before, 'H', start)!)).toBe(true);
  });
});

describe('斜めの海岸線に沿う範囲（B660）', () => {
  it.each(ALONG_COAST)('%sをくり抜ける', (_, a, region) => {
    const before = project([oneYear(a)]);
    const root = drill(before, 'A', region);
    expectSound(root, before, 'A');
    expect(sameWorldLand(landAt(root, 'NEW1')!, drawn(region))).toBe(true);
  });
});

describe('決まった種の乱数で作った一周の面と範囲', () => {
  it('重ならず、合わせると元の土地になり、開き直しても同じ', () => {
    let seed = 20261226;
    const random = (): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 2 ** 32;
    };
    const at = (from: number, to: number): number => Math.round((from + (to - from) * random()) * 1e4) / 1e4;
    for (let i = 0; i < 300; i += 1) {
      const south = random() < 0.5;
      const lat = (v: number): number => (south ? -v : v);
      const n = 1 + Math.floor(random() * 6);
      const lons = Array.from({ length: n }, (_, k) => at((k * 360) / n - 180, ((k + 0.45) * 360) / n - 180));
      if (random() < 0.5) lons.reverse();
      const coast = lons.map((lon) => [lon, lat(at(30, 60))] as const);
      const side = south ? S : N;
      const west = at(-360, 360);
      const width = at(2, 150);
      // 海岸線に、頂点の 1 点か、隣り合う 2 つの頂点を結ぶ辺で接する範囲も作る。
      const kind = (['inside', 'corner', 'edge'] as const)[Math.floor(random() * 3)]!;
      const [a, b] = [coast[0]!, coast[1 % n]!];
      const region: readonly LonLat[] =
        kind === 'corner' ? [a, [a[0] + 20, lat(at(62, 85))], [a[0] - 20, lat(at(62, 85))]]
        : kind === 'edge' && n > 2 ? [a, b, [b[0], lat(at(62, 85))], [a[0], lat(at(62, 85))]]
        : [[west, lat(at(61, 70))], [west + width, lat(at(61, 70))], [west + width * 0.7, lat(at(75, 89))], [west + 1, lat(at(72, 89))]];
      const before = project([oneYear(face('A', { at: coast, side }))]);
      const root = drill(before, 'A', region);
      expectSound(root, before, 'A');
      expect(isCalculable(landAt(root, 'A')!)).toBe(true);
    }
  }, 60_000);
});
