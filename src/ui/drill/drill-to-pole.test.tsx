// 海岸線から北極・南極まで届く範囲の穴あけ（技術方針 §6.27）。画面と同じ組み立てと束ねで確定し、くり抜いた面と残りの面が元の土地を
// 分け合うこと、境の頂点を共有すること、整合性の検査が何も言わないことを確かめる。
//
//   npx vitest run src/ui/drill/drill-to-pole.test.tsx

import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { DRILL_REJECT, DRILL_STATUS, toEditProposal } from '../../domain/drill/index';
import type { LeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { getVertex } from '../../domain/vertex';
import { continuousCorners } from '../../domain/world-ring/pole-corner';
import { sameWorldLand, worldCommonDeg2, worldOverlapDeg2 } from '../../domain/world-ring/world-land';
import { ordinaryRing, worldAreaDeg2, type WorldArea } from '../../domain/world-ring/world-ring';

import { applyToEnd } from '../../test-support/apply-to-end';
import { createLiveDrillBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { F, Y, aggOf, hist, issues, project, reopen } from '../fixtures-vanish-shape';
import { box, circle, expectSound, face, idAt, kindsOf, landAt, N, oneYear, piecesAt, PLAIN, S, type Face, type Kinds, type LonLat, type RingSpec } from '../fixtures-world-circling';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { drillOnScreen } from '../../test-support/screen-proposals';

/**
 * `target` から範囲をくり抜いて確定した結果。拒否されたらその理由を返す。新しい地物の番号は `made`。重なりは `keep`
 * を残して解決する。
 */
function outcome(root: DomainRoot, region: readonly LonLat[], year = 1000, target = 'A', made = 'NEW1', keep?: string) {
  let n = 0;
  const ids = {
    nextFeatureId: () => asFeatureId(made),
    nextVertexId: () => asVertexId(`${made}-v${String((n += 1))}`),
    nextRingId: () => asRingId(`${made}-r${String((n += 1))}`),
  };
  const feature = featureByIdAt(root, Y(year), F(target)) as LeafFeature;
  const drilled = drillOnScreen(root, {
    target: feature,
    store: verticesAt(root, Y(year)),
    region: continuousCorners(region.map(([lon, lat]) => createCoordinate(lon, lat))),
    editBaseTime: Y(year),
    newProperties: { attributes: createBasicAttributes('新', 0, 9999), color: feature.color },
    ids,
  });
  if (drilled.status === DRILL_STATUS.Rejected) return { reason: drilled.reason };
  const binding = createLiveDrillBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId });
  const proposal = toEditProposal(drilled.proposal, Y(year));
  const result = binding.startProcess(proposal);
  if (keep === undefined || result.status !== PROCESS_STATUS.ConflictsPending) return result;
  return applyToEnd(binding, proposal)(result.conflicts.map(({ id, a, b }) => {
    const [kept, cut] = String(a.featureId) === keep ? [a, b] : [b, a];
    return { conflictId: id, priorityFeatureId: kept.featureId, adjustFeatureId: cut.featureId };
  }));
}
function drilled(...args: Parameters<typeof outcome>) {
  const result = outcome(...args);
  if ('reason' in result || result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result).slice(0, 400));
  return result;
}
const drill = (...args: Parameters<typeof outcome>): DomainRoot => drilled(...args).state;
const landOf = (region: readonly LonLat[]): WorldArea =>
  [{ outer: ordinaryRing(region.map(([lon, lat]) => createCoordinate(lon, lat))), holes: [] }];

/** 極へ届く国境の経度（極の点と、その隣の極でない頂点の経線）。 */
const meridians = (root: DomainRoot, id: string, year = 1000): string[] => {
  const store = verticesAt(root, Y(year));
  const { rings } = (featureByIdAt(root, Y(year), F(id)) as LeafFeature).shape;
  return rings.flatMap(({ vertexIds }) => vertexIds.flatMap((v, i) => {
    const at = getVertex(store, v)!.coordinate;
    const beside = [vertexIds.at(i - 1)!, vertexIds[(i + 1) % vertexIds.length]!].map((o) => getVertex(store, o)!.coordinate);
    if (Math.abs(at.lat) !== 90 || beside.every(({ lat }) => Math.abs(lat) === 90)) return [];
    for (const { lon, lat } of beside) if (Math.abs(lat) !== 90) expect(lon).toBe(at.lon);
    return [`${String(at.lon)}/${String(v)}`];
  })).sort();
};
/** くり抜いた面の、極へ届く国境のうち元の面の国境でないものは、残りの面も同じ極の頂点を参照する。 */
const expectBordersShared = (root: DomainRoot): void => {
  const [kept, made] = ['A', 'NEW1'].map((id) => meridians(root, id));
  const lonOf = (at: string): string => at.split('/')[0]!;
  const both = made!.filter((at) => kept!.some((other) => lonOf(other) === lonOf(at)));
  expect(both.length).toBeGreaterThan(0);
  expect(kept).toEqual(expect.arrayContaining(both));
};
const flip = (points: readonly LonLat[]): LonLat[] => points.map(([lon, lat]) => [lon, -lat] as const);
const mirrored = (ring: RingSpec): RingSpec => ({ at: flip(ring.at), ...(ring.side === undefined ? {} : { side: ring.side === N ? S : N }) });

const CAP = circle(60, N);
const ONE: RingSpec = { at: [[77, 60]], side: N };
const TWO: RingSpec = { at: [[0, 60], [100, 60]], side: N };
const WEDGE = box(10, 60, 30, 90).at;
/** 途中に極の点を置いた、幅 200 度の範囲。 */
const HALF = [[-100, 60], [0, 60], [100, 60], [100, 90], [0, 90], [-100, 90]] as const;
const WIDE: RingSpec = { at: [[-120, 60], [0, 60], [120, 60], [120, 90], [0, 90], [-120, 90]] };

type Case = readonly [name: string, outer: RingSpec, holes: readonly RingSpec[], region: readonly LonLat[], kinds: Kinds];
const CASES: readonly Case[] = [
  ['3 点の輪の、頂点の間', CAP, [], WEDGE, [[PLAIN], [PLAIN]]],
  ['3 点の輪の、頂点から', CAP, [], box(0, 60, 10, 90).at, [[PLAIN], [PLAIN]]],
  ['3 点の輪の、頂点をはさんで', CAP, [], box(100, 60, 140, 90).at, [[PLAIN], [PLAIN]]],
  ['経度 180 度をまたいで', CAP, [], box(170, 60, 190, 90).at, [[PLAIN], [PLAIN]]],
  ['1 点の円の、頂点の無い所', ONE, [], WEDGE, [[PLAIN], [PLAIN]]],
  ['1 点の円の、頂点をはさんで', ONE, [], box(70, 60, 90, 90).at, [[PLAIN], [PLAIN]]],
  ['1 点の円の、頂点の真裏から', ONE, [], box(-103, 60, -80, 90).at, [[PLAIN], [PLAIN]]],
  ['2 点の輪の、短いほうの辺', TWO, [], WEDGE, [[PLAIN], [PLAIN]]],
  ['2 点の輪の、長いほうの辺', TWO, [], box(-170, 60, -150, 90).at, [[PLAIN], [PLAIN]]],
  ['幅が半周を超える範囲', CAP, [], HALF, [[PLAIN], [PLAIN]]],
  ['極の点が 1 つの範囲', CAP, [], [[10, 60], [30, 60], [170, 90]], [[PLAIN], [PLAIN]]],
  ['極の線の途中で折れない、曲がった縁', CAP, [], [[10, 60], [30, 60], [50, 75], [50, 90], [-5, 90], [-5, 80]], [[PLAIN], [PLAIN]]],
  ['海岸線に 1 点で接して極まで', CAP, [], [[20, 60], [30, 70], [30, 90], [10, 90], [10, 70]], [[N, PLAIN], [PLAIN]]],
  ['離れた所に普通の穴がある面', CAP, [box(50, 65, 60, 75)], WEDGE, [[PLAIN, PLAIN], [PLAIN]]],
  ['離れた所に、極に触れる穴がある面', CAP, [box(100, 70, 110, 90)], WEDGE, [[PLAIN, PLAIN], [PLAIN]]],
  ['極に触れる穴に、辺で接する範囲', CAP, [box(30, 70, 50, 90)], WEDGE, [[PLAIN], [PLAIN]]],
  ['普通の穴の縁から極まで', CAP, [box(10, 65, 30, 75)], box(10, 75, 30, 90).at, [[N, PLAIN], [PLAIN]]],
  ['斜めの海岸線', { at: [[0, 50], [70, 61], [-120, 55]], side: N }, [], [[0, 50], [70, 61], [70, 90], [0, 90]], [[PLAIN], [PLAIN]]],
  ['極に触れる普通の面の、海岸線から極まで', WIDE, [], WEDGE, [[PLAIN, PLAIN], [PLAIN]]],
  ['極に触れる普通の面の、頂点をはさんで', WIDE, [], box(-10, 60, 10, 90).at, [[PLAIN, PLAIN], [PLAIN]]],
  ['極に触れる普通の面の、横の端から', WIDE, [], box(-120, 60, -100, 90).at, [[PLAIN], [PLAIN]]],
  ['極に触れる普通の面の、幅が半周を超える範囲', WIDE, [], HALF, [[PLAIN, PLAIN], [PLAIN]]],
  ['極に触れる普通の面の、土地の中から極まで', WIDE, [], box(10, 70, 30, 90).at, [[PLAIN], [PLAIN]]],
];
const BOTH = CASES.flatMap(([name, outer, holes, region, kinds]): Case[] => [
  [`北極: ${name}`, outer, holes, region, kinds],
  [`南極: ${name}`, mirrored(outer), holes.map(mirrored), flip(region), kinds.map((rings) => rings.map((side) => (side === undefined ? side : S)))],
]);

describe('海岸線から極まで届く範囲をくり抜く', () => {
  it.each(BOTH)('%s: 重ならず、合わせると元の土地になり、元に戻せる', (_, outer, holes, region, kinds) => {
    const before = project([oneYear(face('A', outer, holes))]);
    const { state: root, command } = drilled(before, region);
    expectSound(root, before, 'A');
    expect(sameWorldLand(landAt(root, 'NEW1')!, landOf(region))).toBe(true);
    expect(kindsOf(root, 'A')).toEqual(kinds);
    expect(worldAreaDeg2(landAt(root, 'A')!) + worldAreaDeg2(landAt(root, 'NEW1')!)).toBeCloseTo(worldAreaDeg2(landAt(before, 'A')!), 6);
    expectBordersShared(root);
    const again = reopen(root);
    for (const id of ['A', 'NEW1']) expect(sameWorldLand(landAt(again, id)!, landAt(root, id)!)).toBe(true);
    expect(command.undo(root).state.histories).toEqual(before.histories);
  });
});

describe('海岸線や穴の縁をまたいで極まで届く範囲は、土地の所だけをくり抜く', () => {
  it.each([
    ['海岸線をまたいで面の外から極まで', face('A', CAP), box(10, 50, 30, 90).at, 600],
    ['極に触れる穴と重なる範囲', face('A', CAP, [box(20, 70, 50, 90)]), WEDGE, 400],
    ['極に触れる普通の面の外から極まで', face('A', WIDE), box(10, 50, 30, 90).at, 600],
    ['一周の穴の向こうの極まで', face('A', circle(40, N), [CAP]), box(10, 40, 30, 90).at, 400],
  ] as const)('%s', (_, target, region, area) => {
    const before = project([oneYear(target)]);
    const root = drill(before, region);
    expectSound(root, before, 'A');
    expect(worldAreaDeg2(landAt(root, 'NEW1')!)).toBeCloseTo(area, 4);
    expect(worldCommonDeg2(landAt(root, 'NEW1')!, landOf(region))).toBeCloseTo(area, 4);
  });
});

describe('隣の面と、ほかの年', () => {
  const FAR = box(-170, 60, -150, 90).at;
  const NEXT: readonly (readonly [string, Face, Face, Face, readonly LonLat[]])[] = [
    ['3 点の輪、隣は普通の面', face('A', CAP), face('B', box(0, 40, 120, 60)), face('B', box(0, 40, 120, 55)), WEDGE],
    ['3 点の輪、隣は反対の極の側', face('A', CAP), face('B', circle(60, S)), face('B', circle(55, S)), WEDGE],
    ['1 点の円、隣は反対の極の側', face('A', ONE), face('B', { at: ONE.at, side: S }), face('B', { at: [[77, 55]], side: S }), FAR],
    ['2 点の輪の短いほうの辺、隣は普通の面', face('A', TWO), face('B', box(0, 40, 100, 60)), face('B', box(0, 40, 100, 55)), WEDGE],
    ['2 点の輪の長いほうの辺、隣は反対の極の側', face('A', TWO), face('B', { at: TWO.at, side: S }), face('B', { at: [[0, 55], [100, 55]], side: S }), FAR],
    ['極に触れる普通の面、隣は普通の面', face('A', WIDE), face('B', box(0, 40, 120, 60)), face('B', box(0, 40, 120, 55)), WEDGE],
    ['極に触れる普通の面、隣は反対の極の側', face('A', WIDE), face('B', { at: [[-120, 60], [0, 60], [120, 60]], side: S }), face('B', circle(55, S)), WEDGE],
  ];
  it.each(NEXT)('%s: 同じ形の年には同じ頂点が入り、離れた形の年は変わらない', (_, target, next, away, region) => {
    const cuts = region.filter(([, lat]) => lat === 60);
    for (const after of [next, away]) {
      for (const own of [
        oneYear(target),
        hist('A', [1000, 1500].map((year) => ({ year, features: [target.feature], vertices: target.vertices }))),
      ]) {
        const before = project([own, hist('B', [
          { year: 1000, end: 1500, features: [next.feature], vertices: next.vertices },
          { year: 1500, features: [after.feature], vertices: after.vertices },
        ])]);
        const root = drill(before, region);
        expectSound(root, before, 'A');
        expectBordersShared(root);
        for (const year of [1000, 1500]) {
          const lands = piecesAt(root, 'A', year).map((piece) => landAt(root, piece, year)!);
          expect(sameWorldLand(lands.flat(), landAt(before, 'A', year)!)).toBe(true);
          expect(sameWorldLand(landAt(root, 'B', year)!, landAt(before, 'B', year)!)).toBe(true);
          for (const cut of cuts) {
            expect(idAt(root, 'A', cut)).toBeDefined();
            expect(idAt(root, 'B', cut, year)).toBe(year === 1000 || after === next ? idAt(root, 'A', cut) : undefined);
          }
        }
        if (after === away) expect(root.histories[1]!.series.entries.at(-1)).toBe(before.histories[1]!.series.entries[1]);
      }
    }
  });

  it('極に触れる穴を埋める隣の面に沿う範囲は、隣の頂点を共有する', () => {
    const hole = box(30, 60.5, 50, 90);
    const before = project([oneYear(face('A', CAP, [hole])), oneYear(face('B', hole))]);
    const root = drill(before, [[10, 60], [30, 60], [30, 90], [10, 90]]);
    expectSound(root, before, 'A');
    for (const at of [[30, 60.5], [30, 90]] as const) expect(idAt(root, 'NEW1', at)).toBe(idAt(root, 'B', at));
    expect(idAt(root, 'A', [10, 90])).toBe(idAt(root, 'NEW1', [10, 90]));
    expect(idAt(root, 'A', [50, 90])).toBe(idAt(root, 'B', [50, 90]));
  });

  it('くり抜いた残りから、もう 1 度、極まで届く範囲をくり抜ける', () => {
    const before = project([oneYear(face('A', CAP))]);
    const once = drill(before, WEDGE);
    const { reason } = { reason: undefined, ...outcome(once, WEDGE) };
    expect(reason).toBe(DRILL_REJECT.NoLand);
    const twice = drill(once, box(30, 60, 80, 90).at, 1000, 'A', 'NEW2');
    expect(issues(twice)).toEqual([]);
    expect(sameWorldLand(['A', 'NEW1', 'NEW2'].flatMap((id) => landAt(twice, id)!), landAt(before, 'A')!)).toBe(true);
    expect(idAt(twice, 'NEW2', [30, 90])).toBe(idAt(twice, 'NEW1', [30, 90]));
  });

  /** 1000 年からずっと先まで、500 年ごとに形の変わる面。 */
  const changing = (rings: readonly RingSpec[]): DomainRoot => {
    const faces = rings.map((ring) => face('A', ring));
    return project([hist('A', faces.map((f, i) => ({
      year: 1000 + i * 500, ...(i < faces.length - 1 ? { end: 1500 + i * 500 } : {}), features: [f.feature], vertices: f.vertices,
    })))]);
  };
  const entryAt = (root: DomainRoot, year: number) => root.histories[0]!.series.entries.find((e) => e.start.year === year);

  it('途中の年にくり抜くと、普通の面と同じく、次の歴史の錨までの形だけが変わる', () => {
    const before = changing([circle(50, N), CAP, CAP]);
    const root = drill(before, WEDGE, 1500);
    for (const year of [1000, 2000]) {
      expect(entryAt(root, year)).toBe(entryAt(before, year));
      expect(featureByIdAt(root, Y(year), F('NEW1'))).toBeUndefined();
    }
    expect(sameWorldLand(landAt(root, 'NEW1', 1500)!, landOf(WEDGE))).toBe(true);
    expect(sameWorldLand(['A', 'NEW1'].flatMap((id) => landAt(root, id, 1500)!), landAt(before, 'A', 1500)!)).toBe(true);
    expect(idAt(root, 'A', [30, 90], 1500)).toBe(idAt(root, 'NEW1', [30, 90], 1500));
    expect(issues(root)).toEqual([]);
  });

  it.each(['A', 'NEW1'])('新しい年の形が違って重なるとき、%s を残して解決できる', (keep) => {
    const before = changing([circle(50, N), CAP, circle(65, N)]);
    expect(outcome(before, WEDGE, 1500)).toMatchObject({ status: PROCESS_STATUS.ConflictsPending });
    const root = drill(before, WEDGE, 1500, 'A', 'NEW1', keep);
    expect(entryAt(root, 1000)).toBe(entryAt(before, 1000));
    const [a, made] = ['A', 'NEW1'].map((id) => landAt(root, id, 2000)!);
    expect(worldOverlapDeg2(a!, made!)).toBeCloseTo(0, 6);
    expect(worldAreaDeg2(a!) + worldAreaDeg2(made!)).toBeCloseTo(360 * 25 + 20 * 5, 6);
    expect(issues(root)).toEqual([]);
  });

  it('上位領域の下位領域からくり抜くと、新しい地物も同じ上位領域に入る', () => {
    const before = project([hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]), oneYear(face('A', CAP, [], [], { parent: 'P' }))]);
    const root = drill(before, WEDGE);
    expect(featureByIdAt(root, Y(1000), F('NEW1'))?.parentId).toBe(F('P'));
    expect(issues(root)).toEqual([]);
  });
});

describe('決まった種の乱数で作った面と範囲', () => {
  it('海岸線に沿って極まで届く範囲は、重ならず、合わせると元の土地になり、開き直しても同じ', () => {
    let seed = 20261227;
    const random = (): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 2 ** 32;
    };
    const at = (from: number, to: number): number => Math.round((from + (to - from) * random()) * 1e4) / 1e4;
    for (let i = 0; i < 200; i += 1) {
      const sign = random() < 0.5 ? -1 : 1;
      const n = 3 + Math.floor(random() * 4);
      const coast = Array.from({ length: n }, (_, k) => [at((k * 360) / n - 180, ((k + 0.45) * 360) / n - 180), at(30, 60)] as const);
      // 海岸線の上の、隣り合う 2 つの頂点の間（端を含む）の点。
      const on = (k: number, t: number): LonLat => {
        const [a, b] = [coast[k % n]!, coast[(k + 1) % n]!];
        const lon = Math.round((a[0] + (b[0] + (k + 1 >= n ? 360 : 0) - a[0]) * t) * 1e4) / 1e4;
        const end = b[0] + (k + 1 >= n ? 360 : 0);
        return [lon, Math.round((a[1] + ((b[1] - a[1]) * (lon - a[0])) / (end - a[0])) * 1e7) / 1e7];
      };
      const k = Math.floor(random() * (n - 1));
      const west = random() < 0.3 ? on(k, 0) : on(k, at(0.05, 0.45));
      const east = random() < 0.3 ? on(k, 1) : random() < 0.5 ? on(k, at(0.55, 0.95)) : on(k + 1, at(0.05, 0.45));
      const middle = east[0] > coast[k + 1]![0] ? [on(k, 1)] : [];
      const bent = random() < 0.4 ? [[east[0] + at(-3, 3), at(62, 85)] as const] : [];
      const region = [west, ...middle, east, ...bent, [at(-180, 180), 90] as const].map(([lon, lat]) => [lon, lat * sign] as const);
      const before = project([oneYear(face('A', { at: coast.map(([lon, lat]) => [lon, lat * sign] as const), side: sign > 0 ? N : S }))]);
      const root = drill(before, region);
      expectSound(root, before, 'A');
      expectBordersShared(root);
    }
  }, 60_000);
});
