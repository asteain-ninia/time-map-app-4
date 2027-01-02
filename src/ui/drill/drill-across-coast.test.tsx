// 海岸線や穴の縁をまたぐ範囲の穴あけ。土地の所だけが新しい地物になる。画面と同じ組み立てと束ね（`createDrillBootstrap`）で
// 確定し、くり抜いた土地と残りが元の土地を分け合うこと、境の頂点を共有すること、隣とほかの年の扱いが閉じた線の分割と同じことを
// 確かめる。
//
//   npx vitest run src/ui/drill/drill-across-coast.test.tsx

import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { DRILL_REJECT, DRILL_STATUS, toEditProposal } from '../../domain/drill/index';
import { FEATURE_KIND, type LeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { continuousCorners } from '../../domain/world-ring/pole-corner';
import { sameWorldLand, worldCommonDeg2 } from '../../domain/world-ring/world-land';
import { ordinaryRing, worldAreaDeg2, type WorldArea } from '../../domain/world-ring/world-ring';

import type { DomainRoot } from '../consistency-context';
import { F, Y, hist, issues, project, reopen, starts } from '../fixtures-vanish-shape';
import {
  box, circle, expectSound, face, idAt, kindsOf, landAt, N, oneYear, piecesAt, PLAIN, type Face, type Kinds, type LonLat, type RingSpec,
} from '../fixtures-world-circling';
import { featureByIdAt } from '../live-lookup';
import { createDrillBootstrap } from '../tool-bootstraps';
import { drillOnScreen } from '../../test-support/screen-proposals';

/** `target` から範囲をくり抜いて確定した結果。拒否された場合はその理由。新しい地物の番号は NEW1。 */
function outcome(root: DomainRoot, region: readonly LonLat[], year = 1000, target = 'A') {
  let n = 0;
  const { ids, resolveFeature, resolveStore, startProcess } =
    createDrillBootstrap(() => root, () => Y(year), (prefix) => `${prefix === 'f' ? 'NEW' : `${prefix}-n`}${String((n += 1))}`, () => true);
  const next = { ...ids, nextFeatureId: () => asFeatureId('NEW1'), nextVertexId: () => asVertexId(`n${String((n += 1))}`), nextRingId: () => asRingId(`nr${String((n += 1))}`) };
  const feature = resolveFeature(F(target)) as LeafFeature;
  const drilled = drillOnScreen(root, {
    target: feature,
    store: resolveStore(),
    region: continuousCorners(region.map(([lon, lat]) => createCoordinate(lon, lat))),
    editBaseTime: Y(year),
    newProperties: { attributes: createBasicAttributes('新', 0, 9999), color: feature.color },
    ids: next,
  });
  return drilled.status === DRILL_STATUS.Rejected ? { reason: drilled.reason } : startProcess(toEditProposal(drilled.proposal, Y(year)));
}
function drilled(...args: Parameters<typeof outcome>) {
  const result = outcome(...args);
  if ('reason' in result || result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result).slice(0, 400));
  return result;
}
const drawn = (region: readonly LonLat[]): WorldArea =>
  [{ outer: ordinaryRing(region.map(([lon, lat]) => createCoordinate(lon, lat))), holes: [] }];
const sameEntries = (root: DomainRoot, before: DomainRoot, id: string, from: number): void => {
  const [now, was] = [root, before].map((r) => r.histories.find(({ featureId }) => featureId === F(id))!.series.entries.filter(({ start }) => start.year >= from));
  expect(now).toEqual(was);
};

const SQUARE = box(0, 0, 20, 20);
const LAKE = box(5, 5, 10, 10);
const ISLE = box(40, 0, 50, 10);
const CAP = circle(60, N);
const WORLD: RingSpec = { at: [], side: N };

/** 名前・面・範囲・くり抜かれる土地の広さ（度の 2 乗）・地物ごとの輪。 */
const CASES: readonly (readonly [string, Face, readonly LonLat[], number, Kinds])[] = [
  ['海の側をおおまかに囲む', face('A', SQUARE), [[15, 5], [30, 2], [30, 18], [15, 15]], 55, [[PLAIN], [PLAIN]]],
  ['角を囲む', face('A', SQUARE), box(15, 15, 30, 30).at, 25, [[PLAIN], [PLAIN]]],
  ['端から端まで帯に囲み、残りが 2 つになる', face('A', SQUARE), box(-5, 5, 25, 10).at, 100, [[PLAIN, PLAIN], [PLAIN]]],
  ['湖に重なる', face('A', SQUARE, [LAKE]), box(3, 6, 8, 9).at, 6, [[PLAIN, PLAIN], [PLAIN]]],
  ['湖を囲む', face('A', SQUARE, [LAKE]), box(3, 3, 12, 12).at, 56, [[PLAIN, PLAIN], [PLAIN, PLAIN]]],
  ['湖と海岸線の両方をまたぐ', face('A', SQUARE, [LAKE]), box(-5, 6, 7, 9).at, 15, [[PLAIN], [PLAIN]]],
  ['湖の中の島と湖の岸を囲む', face('A', SQUARE, [LAKE], [box(6, 6, 8, 8)]), box(5.5, 5.5, 12, 9).at, 11, [[PLAIN, PLAIN], [PLAIN, PLAIN]]],
  ['飛び地の全部を囲む', face('A', SQUARE, [], [ISLE]), box(35, -5, 55, 15).at, 100, [[PLAIN], [PLAIN]]],
  ['飛び地とちょうど同じ範囲', face('A', SQUARE, [], [ISLE]), ISLE.at, 100, [[PLAIN], [PLAIN]]],
  ['離れた 2 つの土地にかかる', face('A', SQUARE, [], [ISLE]), box(15, 2, 45, 6).at, 40, [[PLAIN, PLAIN], [PLAIN, PLAIN]]],
  ['日付変更線をまたぐ面の海岸', face('A', { at: [[170, 0], [-170, 0], [-170, 20], [170, 20]] }), box(-175, 5, -160, 15).at, 50, [[PLAIN], [PLAIN]]],
  ['日付変更線をまたぐ面を、1 周ずれた経度で', face('A', { at: [[170, 0], [-170, 0], [-170, 20], [170, 20]] }), box(-195, 5, -185, 15).at, 50, [[PLAIN], [PLAIN]]],
  ['東西の端が離れた広い面の、両方の端', face('A', { at: [[-175, 0], [-60, 0], [60, 0], [175, 0], [175, 20], [60, 20], [-60, 20], [-175, 20]] }), box(170, 5, 190, 15).at, 100, [[PLAIN], [PLAIN, PLAIN]]],
  ['一周の海岸線をまたぐ', face('A', CAP), box(10, 50, 30, 70).at, 200, [[N], [PLAIN]]],
  ['一周の面の海の側から極まで', face('A', CAP), box(10, 50, 30, 90).at, 600, [[PLAIN], [PLAIN]]],
  ['一周する穴をまたぐ', face('A', circle(40, N), [CAP]), box(10, 50, 30, 70).at, 200, [[N, N], [PLAIN]]],
  ['一周の面の湖に重なる', face('A', CAP, [box(50, 65, 60, 75)]), box(40, 68, 55, 72).at, 40, [[N, PLAIN], [PLAIN]]],
  ['世界の全部の湖に重なる', face('A', WORLD, [LAKE]), box(0, 6, 8, 9).at, 15, [[N, PLAIN], [PLAIN]]],
  ['世界の全部の湖を囲む', face('A', WORLD, [LAKE]), box(3, 3, 12, 12).at, 56, [[N, PLAIN], [PLAIN, PLAIN]]],
];

describe('海岸線や穴の縁をまたぐ範囲は、土地の所だけをくり抜く', () => {
  it.each(CASES)('%s', (_, a, region, area, kinds) => {
    const before = project([oneYear(a)]);
    const { state: root, command } = drilled(before, region);
    expectSound(root, before, 'A');
    expect(kindsOf(root, 'A')).toEqual(kinds);
    const made = landAt(root, 'NEW1')!;
    expect(worldAreaDeg2(made)).toBeCloseTo(area, 4);
    expect(worldCommonDeg2(made, drawn(region))).toBeCloseTo(area, 4);
    const again = reopen(root);
    for (const id of ['A', 'NEW1']) expect(sameWorldLand(landAt(again, id)!, landAt(root, id)!)).toBe(true);
    expect(command.undo(root).state).toBe(before);
  });

  it('境に接する範囲が丸めで 1 目盛りはみ出しても、くり抜ける（B648）', () => {
    const before = project([oneYear(face('A', { at: [[0, 0], [1.0078125, 3.0078125], [-2.9921875, 5.0078125], [-4, 2]] }))]);
    const region: readonly LonLat[] = [[0.50390625, 1.50390625], [-1, 2.50390625], [-1.5, 1.50390625]];
    const { state: root } = drilled(before, region);
    expectSound(root, before, 'A');
    expect(sameWorldLand(landAt(root, 'NEW1')!, drawn(region))).toBe(true);
  });
});

describe('乱数の面と範囲', () => {
  const RING: Readonly<Record<string, (star: (lon: number, lat: number, size: number) => RingSpec) => Face>> = {
    普通の面: (star) => face('A', star(20, 0, 24)),
    穴と飛び地のある面: (star) => face('A', star(20, 0, 24), [star(20, 0, 7)], [star(60, 5, 9)]),
    一周の面: (star) => face('A', { at: [[-150.5, 41.25], [-20.75, 46.5], [95.125, 43]], side: N }, [star(20, 58, 6)]),
    世界の全部: (star) => face('A', WORLD, [star(20, 0, 12)]),
  };
  it.each(Object.entries(RING))('%s: 土地を分け合い、境と記録が壊れない', (_, make) => {
    let seed = 20261226;
    const random = (): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return seed / 0x80000000;
    };
    const star = (lon: number, lat: number, size: number): RingSpec => ({
      at: Array.from({ length: 6 }, (_corner, i) => {
        const [turn, far] = [((i + random() * 0.6) / 6) * 2 * Math.PI, size * (0.5 + random() / 2)];
        return [Math.round((lon + far * Math.cos(turn)) * 1e7) / 1e7, Math.round((lat + far * Math.sin(turn)) * 1e7) / 1e7] as const;
      }),
    });
    let across = 0;
    for (let i = 0; i < 40; i += 1) {
      const a = make(star);
      const before = project([oneYear(a)]);
      const corners = a.vertices.map(({ coordinate }) => coordinate);
      const near = corners[Math.floor(random() * corners.length)]!;
      const region = star(near.lon, near.lat, 4 + random() * 12).at;
      const land = worldCommonDeg2(landAt(before, 'A')!, drawn(region))!;
      const { state: root, command } = drilled(before, region);
      expectSound(root, before, 'A');
      expect(worldAreaDeg2(landAt(root, 'NEW1')!)).toBeCloseTo(land, 4);
      expect(worldCommonDeg2(landAt(root, 'NEW1')!, drawn(region))).toBeCloseTo(land, 4);
      for (const id of ['A', 'NEW1']) expect(sameWorldLand(landAt(reopen(root), id)!, landAt(root, id)!)).toBe(true);
      expect(command.undo(root).state).toBe(before);
      if (land < worldAreaDeg2(drawn(region)) - 1) across += 1;
    }
    expect(across).toBeGreaterThan(20);
  });
});

describe('くり抜けない範囲は理由を言う', () => {
  it.each([
    ['海の中', face('A', SQUARE), box(30, 0, 40, 10).at, DRILL_REJECT.NoLand],
    ['外から海岸線に接する', face('A', SQUARE), box(20, 5, 30, 10).at, DRILL_REJECT.NoLand],
    ['外から斜めの海岸線に、丸めた点で接する', face('A', { at: [[0, 0], [10, 0], [13, 7]] }), [[3, 7 / 13 * 3], [6.1, Math.round((7 / 13) * 6.1 * 1e7) / 1e7], [0, 9]], DRILL_REJECT.NoLand],
    ['湖の中', face('A', SQUARE, [LAKE]), box(6, 6, 9, 9).at, DRILL_REJECT.NoLand],
    ['湖とちょうど同じ範囲', face('A', SQUARE, [LAKE]), LAKE.at, DRILL_REJECT.NoLand],
    ['面の全部を覆う', face('A', SQUARE), box(-5, -5, 25, 25).at, DRILL_REJECT.WholeLand],
    ['面とちょうど同じ範囲', face('A', SQUARE), SQUARE.at, DRILL_REJECT.WholeLand],
    ['飛び地も含めて全部を覆う', face('A', SQUARE, [LAKE], [ISLE]), box(-5, -5, 55, 25).at, DRILL_REJECT.WholeLand],
    ['一周の面の海の中', face('A', CAP), box(10, 0, 30, 10).at, DRILL_REJECT.NoLand],
    ['世界の全部の湖の中', face('A', WORLD, [LAKE]), box(6, 6, 9, 9).at, DRILL_REJECT.NoLand],
  ] as const)('%s', (_, a, region, reason) => {
    expect(outcome(project([oneYear(a)]), region)).toEqual({ reason });
  });
});

describe('隣の面と、ほかの年', () => {
  it('緯線を一周する面で、湖の岸に沿って陸へ出る範囲をくり抜ける（B845）', () => {
    const lake = box(20, 20, 40, 40);
    const before = project([face('A', circle(0, N), [lake]), face('B', lake)].map(({ feature, vertices }) =>
      hist(String(feature.id), [1000, 1500].map((year) => ({ year, features: [feature], vertices })))));
    const { state } = drilled(before, box(30, 20, 50, 30).at);
    expectSound(state, before, 'A');
    const again = reopen(state);
    expect(sameWorldLand(landAt(again, 'NEW1')!, drawn(box(40, 20, 50, 30).at))).toBe(true);
    for (const at of [[30, 20], [40, 30]] as const) {
      const shared = idAt(again, 'B', at);
      expect(shared).toBeDefined();
      expect(idAt(again, 'A', at)).toBe(shared);
    }
    expect(idAt(again, 'NEW1', [40, 30])).toBe(idAt(again, 'B', [40, 30]));
    expect(piecesAt(again, 'A', 1500)).toEqual(['A']);
    for (const id of ['A', 'B']) expect(sameWorldLand(landAt(again, id, 1500)!, landAt(before, id)!)).toBe(true);
  });

  const REGION: readonly LonLat[] = [[15, 5], [30, 2], [30, 18], [15, 15]];
  /** 海岸線の上にできる 2 つの交点。 */
  const CUTS = [[20, 4], [20, 16]] as const;
  const next = face('B', box(20, 0, 40, 20));
  const later = (id: string, f: Face, after: Face) =>
    hist(id, [{ year: 900, end: 1500, features: [f.feature], vertices: f.vertices }, { year: 1500, features: [after.feature], vertices: after.vertices }]);

  it('隣の面の土地は変えず、交点を隣の辺へも、錨を増やさずに同じ頂点で入れる', () => {
    const before = project([hist('A', [{ year: 900, features: [face('A', SQUARE).feature], vertices: face('A', SQUARE).vertices }]), oneYear(next)]);
    const { state: root } = drilled(before, REGION, 1200);
    expect(starts(root, 'B')).toEqual(starts(before, 'B'));
    for (const cut of CUTS) {
      expect(idAt(root, 'NEW1', cut, 1200)).toBeDefined();
      for (const [id, year] of [['A', 1200], ['B', 1200], ['B', 1000], ['A', 950]] as const) expect(idAt(root, id, cut, year)).toBe(idAt(root, 'NEW1', cut, 1200));
    }
    expect(sameWorldLand(landAt(root, 'B', 1200)!, landAt(before, 'B', 1200)!)).toBe(true);
    expect(sameWorldLand(landAt(root, 'A', 950)!, landAt(before, 'A', 950)!)).toBe(true);
    expect(issues(root)).toEqual([]);
  });

  it('より新しい年に形の違う隣の歴史の錨は、書き換えない', () => {
    const away = face('B', { at: [[20, 0], [40, 0], [40, 20], [20, 20], [23, 10]] });
    const before = project([oneYear(face('A', SQUARE)), later('B', next, away)]);
    const { state: root } = drilled(before, REGION);
    sameEntries(root, before, 'B', 1500);
    expect(idAt(root, 'B', CUTS[0])).toBe(idAt(root, 'NEW1', CUTS[0]));
  });

  it('より新しい年の自分の錨が同じ形なら、新しい地物はその年で終わり、後の年の土地は変わらない', () => {
    const a = face('A', SQUARE);
    const before = project([later('A', a, a), oneYear(next)]);
    const { state: root } = drilled(before, REGION);
    expect(starts(root, 'NEW1')).toEqual(['1000-1500']);
    expect(sameWorldLand(landAt(root, 'A', 1500)!, landAt(before, 'A', 1500)!)).toBe(true);
    expect(piecesAt(root, 'A', 1500)).toEqual(['A']);
    expect(issues(root)).toEqual([]);
  });

  it('より新しい年の自分の錨の形が違えば、土地の中の穴あけと同じく、重なりの解決で聞く', () => {
    const before = project([later('A', face('A', SQUARE), face('A', box(0, 0, 25, 20)))]);
    for (const region of [REGION, box(5, 5, 10, 10).at]) {
      const result = outcome(before, region);
      expect('status' in result && result.status).toBe(PROCESS_STATUS.ConflictsPending);
    }
  });

  it('範囲が隣の面にかかっても、くり抜くのは対象の土地だけ', () => {
    const before = project([oneYear(face('A', SQUARE)), oneYear(next)]);
    const { state: root } = drilled(before, REGION);
    expect(featureByIdAt(root, Y(1000), F('NEW1'))?.kind).toBe(FEATURE_KIND.Leaf);
    expect(worldCommonDeg2(landAt(root, 'NEW1')!, landAt(before, 'B')!)).toBeCloseTo(0, 6);
    expectSound(root, before, 'A');
  });
});
