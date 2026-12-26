// 世界を一周する輪郭が関わる分割（技術方針 §6.27）。画面と同じ組み立てと束ねで確定し、片の土地の和が元の土地になること、
// 切り口の頂点を両側と隣が共有すること、整合性の検査が何も言わないことを確かめる。
//
//   npx vitest run src/ui/knife/split-world-circling.test.tsx

import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { createGeoParams } from '../../domain/geo/geo-params';
import { FEATURE_KIND, referencedVertexIds, withLeafShape, type LeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import {
  assembleSplitProposal,
  checkSplittable,
  createClosedKnifeLine,
  createInheritanceChoiceAt,
  createOpenKnifeLine,
  executeSplit,
  pieceAreasKm2,
  SPLIT_CHECK_STATUS,
  SPLIT_REJECT,
  toEditProposal,
} from '../../domain/knife/index';
import { createHoleRing, createShape, createTerritoryRing, type PoleSide, type Ring } from '../../domain/ring';
import { createVertexStore, getVertex, type Vertex } from '../../domain/vertex';
import { resolveWorldArea, shapeAreaKm2 } from '../../domain/world-ring/recorded-shape';
import { sameWorldLand, worldOverlapDeg2 } from '../../domain/world-ring/world-land';
import type { WorldArea } from '../../domain/world-ring/world-ring';

import { createLiveKnifeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { F, Y, aggOf, hist, issues, leafOf, preSave, project, reopen, starts, verts } from '../fixtures-vanish-shape';
import { featureByIdAt, featuresAt, verticesAt } from '../live-lookup';

type LonLat = readonly [number, number];
const EARTH = createGeoParams(40_000, 1 / 300);
interface RingSpec {
  readonly at: readonly LonLat[];
  readonly side?: PoleSide;
}
interface Face {
  readonly feature: LeafFeature;
  readonly vertices: Vertex[];
}
/** 同じ場所の角は、どの面でも同じ頂点にする。 */
const idOf = ([lon, lat]: LonLat): string => `v${String(lon)}/${String(lat)}`;
/** 輪の 1 本目は外周で、`holes` は穴、`more` は飛び地。 */
function face(id: string, outer: RingSpec, holes: readonly RingSpec[] = [], more: readonly RingSpec[] = [], opts: Parameters<typeof leafOf>[2] = {}): Face {
  const ids = (ring: RingSpec) => ring.at.map((p) => asVertexId(idOf(p)));
  const rings: Ring[] = [
    createTerritoryRing(asRingId(`r-${id}`), ids(outer), undefined, outer.side),
    ...holes.map((ring, i) => createHoleRing(asRingId(`h${String(i)}-${id}`), ids(ring), asRingId(`r-${id}`), ring.side)),
    ...more.map((ring, i) => createTerritoryRing(asRingId(`e${String(i)}-${id}`), ids(ring), undefined, ring.side)),
  ];
  return {
    feature: withLeafShape(leafOf(id, outer.at.map(idOf), opts), createShape(rings)),
    vertices: verts([outer, ...holes, ...more].flatMap(({ at }) => at).map((p) => [idOf(p), p[0], p[1]] as const)),
  };
}
const N = 'north', S = 'south';
const circle = (lat: number, side: PoleSide): RingSpec => ({ at: [[0, lat], [120, lat], [-120, lat]], side });
const box = (west: number, south: number, east: number, north: number): RingSpec =>
  ({ at: [[west, south], [east, south], [east, north], [west, north]] });
const oneYear = (f: Face) => hist(String(f.feature.id), [{ year: 1000, features: [f.feature], vertices: f.vertices }]);
const landAt = (root: DomainRoot, id: string, year = 1000): WorldArea | undefined => {
  const f = featureByIdAt(root, Y(year), F(id));
  return f?.kind === FEATURE_KIND.Leaf ? resolveWorldArea(f.shape, verticesAt(root, Y(year))) : undefined;
};
const lineOf = (points: readonly LonLat[], closed = false) =>
  (closed ? createClosedKnifeLine : createOpenKnifeLine)(points.map(([lon, lat]) => createCoordinate(lon, lat)));

/** `target` を線で分けて、確定の手続きの結果を返す。新しい地物の番号は NEW1・NEW2…。 */
function trySplit(root: DomainRoot, target: string, points: readonly LonLat[], { closed = false, inherit = 0, year = 1000 } = {}) {
  let n = 0;
  let f = 0;
  const ids = {
    nextFeatureId: () => asFeatureId(`NEW${String((f += 1))}`),
    nextVertexId: () => asVertexId(`new-v${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r${String((n += 1))}`),
  };
  const feature = featureByIdAt(root, Y(year), F(target)) as LeafFeature;
  const store = verticesAt(root, Y(year));
  const line = lineOf(points, closed);
  const check = checkSplittable(feature, store, line);
  if (check.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error(`${check.reason}: ${check.message}`);
  const proposal = assembleSplitProposal({
    target: feature,
    store: store.byId,
    result: executeSplit(feature, store, line)!,
    choice: createInheritanceChoiceAt(inherit),
    nonInherited: { attributes: createBasicAttributes('新', 0, 9999), color: feature.color },
    ids,
  });
  return createLiveKnifeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId })
    .startProcess(toEditProposal(proposal, Y(year)));
}
function split(...args: Parameters<typeof trySplit>): DomainRoot {
  const result = trySplit(...args);
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result).slice(0, 400));
  return result.state;
}
const piecesAt = (root: DomainRoot, target: string, year = 1000): string[] =>
  featuresAt(root, Y(year)).map((f) => String(f.id)).filter((id) => id === target || id.startsWith('NEW'));

/** 片が重ならず、合わせると元の土地になり、記録に食い違いが無く、開き直しても同じである。 */
function expectSound(root: DomainRoot, before: DomainRoot, target: string): void {
  const lands = piecesAt(root, target).map((id) => landAt(root, id)!);
  expect(sameWorldLand(lands.flat(), landAt(before, target)!)).toBe(true);
  lands.forEach((a, i) => lands.slice(i + 1).forEach((b) => expect(worldOverlapDeg2(a, b)).toBeCloseTo(0, 6)));
  for (const f of featuresAt(before, Y(1000))) {
    if (String(f.id) !== target) expect(sameWorldLand(landAt(root, String(f.id))!, landAt(before, String(f.id))!)).toBe(true);
  }
  expect(issues(root)).toEqual([]);
  expect(preSave(reopen(root))).toEqual([]);
}
/** 地物 `id` の輪の、場所ごとの頂点の番号。 */
const idAt = (root: DomainRoot, id: string, [lon, lat]: LonLat, year = 1000): string | undefined => {
  const store = verticesAt(root, Y(year));
  return referencedVertexIds(featureByIdAt(root, Y(year), F(id))!).map((v) => getVertex(store, v)!)
    .filter(({ coordinate }) => coordinate.lon === lon && coordinate.lat === lat).map((v) => String(v.id))[0];
};

describe('1〜2 点で一周する輪の辺を共有する、普通の面の分割（B660）', () => {
  const A = face('A', { at: [[0, 60], [100, 60]], side: N });
  it.each([
    ['短いほうの辺', face('B', box(0, 40, 100, 60)), [[50, 30], [50, 65]], [50, 60]],
    ['短いほうの辺を 2 か所', face('B', box(0, 40, 100, 60)), [[30, 30], [30, 65], [70, 65], [70, 30]], [70, 60]],
  ] as const)('%sに切り口が入っても確定する', (_, b, line, cut) => {
    const before = project([A, b].map(oneYear));
    const root = split(before, 'B', line);
    expectSound(root, before, 'B');
    expect(idAt(root, 'A', cut)).toBeDefined();
    expect(piecesAt(root, 'B').map((id) => idAt(root, id, cut)).filter((id) => id !== undefined))
      .toContain(idAt(root, 'A', cut));
  });
});

type Kinds = readonly (readonly (PoleSide | undefined)[])[];
/** 片ごとの、輪が一周する側（普通の輪は undefined。後ろに並べる）。 */
const kindsOf = (root: DomainRoot, target: string): Kinds =>
  piecesAt(root, target).map((id) => {
    const f = featureByIdAt(root, Y(1000), F(id));
    return f?.kind === FEATURE_KIND.Leaf ? f.shape.rings.map((r) => r.circlingSide).sort() : [];
  });
const PLAIN = undefined;
const CAP = circle(60, N);
const BAY: readonly LonLat[] = [[10, 50], [10, 70], [30, 70], [30, 50]];
const BAND = [circle(40, N), [circle(60, N)]] as const;

describe('世界を一周する輪郭を持つ面の分割', () => {
  const CASES: readonly (readonly [string, Face, readonly LonLat[], boolean, Kinds])[] = [
    ['海岸線の 2 点を結ぶ線', face('A', CAP), BAY, false, [[N], [PLAIN]]],
    ['経度 180 度をまたぐ線', face('A', CAP), [[170, 50], [170, 70], [-170, 70], [-170, 50]], false, [[N], [PLAIN]]],
    ['1 周ずれた経度で描いた線', face('A', CAP), BAY.map(([lon, lat]) => [lon + 360, lat] as const), false, [[N], [PLAIN]]],
    ['元の頂点を通る線', face('A', CAP), [[0, 50], [0, 70], [120, 70], [120, 50]], false, [[N], [PLAIN]]],
    ['南極側の面', face('A', circle(-60, S)), [[10, -50], [10, -70], [30, -70], [30, -50]], false, [[S], [PLAIN]]],
    ['斜めの海岸線', face('A', { at: [[0, 50], [120, 61], [-120, 55]], side: N }), [[13, 30], [17, 71], [33, 73], [41, 30]], false, [[N], [PLAIN]]],
    ['1 点の円', face('A', { at: [[77, 60]], side: N }), BAY, false, [[N], [PLAIN]]],
    ['2 点の輪の短いほうの辺', face('A', { at: [[0, 60], [100, 60]], side: N }), BAY, false, [[N], [PLAIN]]],
    ['2 点の輪の長いほうの辺', face('A', { at: [[0, 60], [100, 60]], side: N }), [[-170, 50], [-170, 70], [-150, 70], [-150, 50]], false, [[N], [PLAIN]]],
    ['2 点の輪の両方の辺にかかる線', face('A', { at: [[0, 60], [100, 60]], side: N }), [[50, 50], [50, 70], [170, 70], [170, 50]], false, [[N], [PLAIN]]],
    ['2 か所を切る線（3 片）', face('A', CAP), [...BAY, [50, 50], [50, 70], [70, 70], [70, 50]], false, [[N], [PLAIN], [PLAIN]]],
    ['両側が一周する土地を 2 か所で渡る線', face('A', ...BAND), [[10, 30], [10, 70], [100, 70], [100, 30]], false, [[PLAIN], [PLAIN]]],
    ['両側が一周する土地の海岸線の 2 点を結ぶ線', face('A', ...BAND), [[10, 30], [10, 50], [30, 50], [30, 30]], false, [[N, N], [PLAIN]]],
    ['普通の穴を通る線', face('A', CAP, [box(15, 65, 25, 75)]), [[10, 50], [10, 70], [30, 70], [30, 50]], false, [[N], [PLAIN]]],
    ['線の中に入る普通の穴', face('A', CAP, [box(15, 62, 25, 65)]), BAY, false, [[N], [PLAIN, PLAIN]]],
    ['線の外に残る普通の穴', face('A', CAP, [box(15, 72, 25, 75)]), BAY, false, [[N, PLAIN], [PLAIN]]],
    ['面の中を囲む閉じた線', face('A', CAP), [[10, 65], [30, 65], [30, 75], [10, 75]], true, [[N, PLAIN], [PLAIN]]],
    ['海岸線をまたいで囲む閉じた線', face('A', CAP), [[10, 50], [30, 50], [30, 75], [10, 75]], true, [[N], [PLAIN]]],
    ['一周の外周と、切られない飛び地', face('A', CAP, [], [box(12, 20, 20, 30), box(-60, 20, -50, 30)]), BAY, false, [[N, PLAIN], [PLAIN, PLAIN]]],
    ['切られない一周の外周と、切られる飛び地', face('A', CAP, [], [box(10, 20, 20, 30)]), [[15, 10], [15, 40]], false, [[N, PLAIN], [PLAIN]]],
  ];
  it.each(CASES)('%s: 片は重ならず、合わせると元の土地になる', (_, a, line, closed, kinds) => {
    const before = project([oneYear(a)]);
    const pieces = checkSplittable(a.feature, createVertexStore(a.vertices), lineOf(line, closed));
    const inherit = pieces.status === SPLIT_CHECK_STATUS.Splittable
      ? pieces.pieces!.findIndex(({ world }) => world!.some(({ outer }) => outer.kind === 'circling')) : -1;
    const store = createVertexStore(a.vertices);
    const areas = pieceAreasKm2(executeSplit(a.feature, store, lineOf(line, closed))!, EARTH);
    const whole = shapeAreaKm2(a.feature.shape, (id) => getVertex(store, id)?.coordinate, EARTH);
    expect(areas.reduce((sum, km2) => sum + km2, 0) / whole).toBeCloseTo(1, 6);
    const root = split(before, 'A', line, { closed, inherit: Math.max(0, inherit) });
    expect(kindsOf(root, 'A')).toEqual(kinds);
    expectSound(root, before, 'A');
  });

  it.each([
    ['3 点の輪', CAP], ['1 点の円', { at: [[77, 60]], side: N }], ['2 点の輪', { at: [[0, 60], [100, 60]], side: N }],
  ] as const)('海岸線を共有する一周の面にも、切り口の頂点が入る（%s）', (_, ring) => {
    const before = project([face('A', ring), face('B', { at: ring.at, side: S })].map(oneYear));
    for (const line of [BAY, [[-170, 50], [-170, 70], [-150, 70], [-150, 50]] as const, [[50, 50], [50, 70], [170, 70], [170, 50]] as const]) {
      const root = split(before, 'A', line);
      expectSound(root, before, 'A');
      const cut = [line[0]![0], 60] as const;
      expect(idAt(root, 'B', cut)).toBeDefined();
      for (const id of piecesAt(root, 'A')) expect(idAt(root, id, cut)).toBe(idAt(root, 'B', cut));
    }
  });

  it('海岸線を共有する普通の面にも、切り口の頂点が入る', () => {
    const before = project([face('A', CAP), face('B', box(0, 40, 120, 60))].map(oneYear));
    const root = split(before, 'A', BAY);
    expectSound(root, before, 'A');
    for (const at of [[10, 60], [30, 60]] as const) {
      expect(idAt(root, 'B', at)).toBeDefined();
      for (const id of piecesAt(root, 'A')) expect(idAt(root, id, at)).toBe(idAt(root, 'B', at));
    }
  });

  it('上位領域の下位領域を分けると、新しくできた面も同じ上位領域に入る', () => {
    const a = face('A', CAP, [], [], { parent: 'P' });
    const before = project([hist('P', [{ year: 1000, features: [aggOf('P', ['A'])], vertices: [] }]), oneYear(a)]);
    const root = split(before, 'A', BAY);
    expect(featureByIdAt(root, Y(1000), F('NEW1'))?.parentId).toBe(F('P'));
    expect(issues(root)).toEqual([]);
  });

  it.each([
    ['一周する土地を 1 回渡るだけの線', face('A', ...BAND), [[10, 30], [10, 70]], false, SPLIT_REJECT.DoesNotPierce],
    ['端が土地の中にある線', face('A', CAP), [[10, 50], [10, 70], [30, 70]], false, SPLIT_REJECT.DoesNotPierce],
    ['土地に触れない線', face('A', CAP), [[10, 10], [30, 10]], false, SPLIT_REJECT.DoesNotPierce],
    ['土地の中で自分と交わる線', face('A', CAP), [[10, 50], [30, 80], [10, 80], [30, 50]], false, SPLIT_REJECT.SelfIntersectingCut],
    ['世界を一周する閉じた線', face('A', CAP), [[0, 70], [120, 70], [240, 70]], true, SPLIT_REJECT.DrawnLongEdge],
    ['世界を一周して始点の 1 周先まで続く開いた線', face('A', CAP), [[0, 70], [120, 70], [240, 70], [360, 70]], false, SPLIT_REJECT.SelfIntersectingCut],
    ['極に着いて終わる、経線に沿う線', face('A', CAP), [[0, 50], [0, 89.999999]], false, SPLIT_REJECT.DoesNotPierce],
    ['極を越えて地図の外へ出る線', face('A', CAP), [[0, 50], [50, 95], [100, 50]], false, SPLIT_REJECT.DoesNotPierce],
  ] as const)('%sは、理由を言って断る', (_, a, line, closed, reason) => {
    const check = checkSplittable(a.feature, createVertexStore(a.vertices), lineOf(line, closed));
    expect(check.status !== SPLIT_CHECK_STATUS.Splittable && check.reason).toBe(reason);
  });
});

describe('普通の面の分割との対応', () => {
  /** 同じ線を、普通の面と、世界を一周する面にかける。一周の面の海岸線は、普通の面の南の辺と同じ緯度にある。 */
  const wide = (south: number): RingSpec =>
    ({ at: [[-90, south], [0, south], [90, south], [90, 85], [0, 85], [-90, 85]] });
  const both = (holes: readonly RingSpec[], more: readonly RingSpec[] = []) =>
    [face('A', wide(60), holes, more), face('A', CAP, holes, more)] as const;
  /** 片ごとの輪の数（外周・穴・飛び地）。断りは理由。 */
  const outcome = (f: Face, line: readonly LonLat[], closed: boolean): unknown => {
    const root = project([oneYear(f)]);
    const check = checkSplittable(f.feature, createVertexStore(f.vertices), lineOf(line, closed));
    if (check.status !== SPLIT_CHECK_STATUS.Splittable) return check.reason;
    return kindsOf(split(root, 'A', line, { closed }), 'A').map((rings) => rings.length).sort();
  };
  const TWICE: readonly LonLat[] = [...BAY, [50, 50], [50, 70], [70, 70], [70, 50]];
  const HOLE = box(15, 62, 25, 65);
  const ISLES = [box(12, 20, 20, 30), box(-60, 20, -50, 30)];
  it.each([
    ['海岸線の 2 点', BAY, false, both([])],
    ['2 か所', TWICE, false, both([])],
    ['穴が線の内側', BAY, false, both([HOLE])],
    ['穴が線の外側', BAY, false, both([box(15, 72, 25, 75)])],
    ['穴を通る', BAY, false, both([box(15, 65, 25, 75)])],
    ['穴の中の島', BAY, false, both([box(12, 62, 28, 68)], [box(15, 63, 20, 65)])],
    ['飛び地のある面', BAY, false, both([], ISLES)],
    ['飛び地のある面を 2 か所', TWICE, false, both([], ISLES)],
    ['中を囲む閉じた線', [[10, 65], [30, 65], [30, 75], [10, 75]], true, both([])],
    ['海岸線をまたぐ閉じた線', [[10, 50], [30, 50], [30, 75], [10, 75]], true, both([HOLE])],
    ['飛び地だけを囲む閉じた線', [[10, 15], [30, 15], [30, 35], [10, 35]], true, both([], ISLES)],
    ['端が土地の中', [[10, 50], [10, 70], [30, 70]], false, both([])],
    ['触れない', [[10, 10], [30, 10]], false, both([])],
    ['土地の中で自分と交わる', [[10, 50], [30, 80], [10, 80], [30, 50]], false, both([])],
    ['海岸線の上で自分と交わる', [[10, 50], [30, 70], [10, 70], [30, 50]], false, both([])],
    ['土地の外で自分と交わる', [[10, 30], [30, 70], [10, 70], [30, 30]], false, both([])],
  ] as const)('%s: 片の数・輪の数・断りの理由が普通の面と同じ', (_, line, closed, [plain, circling]) => {
    expect(outcome(circling, line, closed)).toEqual(outcome(plain, line, closed));
  });

  it.each([
    ['海から普通の穴までの線', [[20, 50], [20, 70]], both([box(15, 65, 25, 75)]), [1, 1], SPLIT_REJECT.DoesNotPierce],
    ['飛び地だけを切る線', [[15, 15], [15, 35]], both([], ISLES), [2, 3], [1, 3]],
    ['線の先に飛び地がある線', BAY, both([], [box(5, 20, 40, 30)]), [2, 3], [1, 2]],
  ] as const)('%s: 普通の面は線を延ばして切り、一周の面は描いた範囲だけで切る', (_, line, [plain, circling], extended, drawn) => {
    expect(outcome(plain, line, false)).toEqual(extended);
    expect(outcome(circling, line, false)).toEqual(drawn);
  });

  const later = (id: string, now: Face, after: Face) => hist(id, [
    { year: 1000, end: 1500, features: [now.feature], vertices: now.vertices },
    { year: 1500, features: [after.feature], vertices: after.vertices },
  ]);
  it('より新しい年の歴史の錨の形が違うとき・同じときの扱いが、普通の面と同じ', () => {
    const [plain, circling] = both([]);
    const moved = { plain: face('A', wide(55)), circling: face('A', circle(55, N)) };
    const statusOf = (now: Face, after: Face) => {
      const result = trySplit(project([later('A', now, after)]), 'A', BAY);
      return result.status === PROCESS_STATUS.Committed ? [result.status, starts(result.state, 'A'), starts(result.state, 'NEW1')] : [result.status];
    };
    for (const [a, b] of [[plain, plain], [plain, moved.plain]] as const) {
      expect(statusOf(circling, a === b ? circling : moved.circling)).toEqual(statusOf(a, b));
    }
  });
});

describe('より新しい年の歴史の錨を持つ隣の面', () => {
  const TWO: RingSpec = { at: [[0, 60], [100, 60]], side: N };
  const FAR: readonly LonLat[] = [[-170, 50], [-170, 70], [-150, 70], [-150, 50]];
  /** 1500 年の隣は、同じ形のままか、別の頂点で北へ退いた形。 */
  const CASES: readonly (readonly [string, Face, Face, Face, readonly LonLat[], LonLat])[] = [
    ['普通の面を分け、隣は 2 点の輪', face('B', box(0, 40, 100, 60)), face('A', TWO), face('A', { at: [[0, 65], [100, 65]], side: N }), [[50, 30], [50, 65]], [50, 60]],
    ['2 点の輪を短いほうの辺で分け、隣は普通の面', face('A', TWO), face('B', box(0, 40, 100, 60)), face('B', box(0, 40, 100, 55)), BAY, [10, 60]],
    ['2 点の輪を長いほうの辺で分け、隣は反対の極の側', face('A', TWO), face('C', { at: TWO.at, side: S }), face('C', { at: [[0, 55], [100, 55]], side: S }), FAR, [-170, 60]],
    ['1 点の円を分け、隣は反対の極の側', face('A', { at: [[77, 60]], side: N }), face('C', { at: [[77, 60]], side: S }), face('C', { at: [[77, 55]], side: S }), FAR, [-170, 60]],
    ['3 点の輪を分け、隣は普通の面', face('A', CAP), face('B', box(0, 40, 120, 60)), face('B', box(0, 40, 120, 55)), BAY, [10, 60]],
  ];
  it.each(CASES)('%s: 同じ形の年には同じ切り口の頂点が入り、離れた形の年は変わらない', (_, target, next, away, line, cut) => {
    const id = String(target.feature.id);
    const nextId = String(next.feature.id);
    for (const after of [next, away]) {
      for (const own of [
        oneYear(target),
        hist(id, [1000, 1500].map((year) => ({ year, features: [target.feature], vertices: target.vertices }))),
      ]) {
        const before = project([own, hist(nextId, [
          { year: 1000, end: 1500, features: [next.feature], vertices: next.vertices },
          { year: 1500, features: [after.feature], vertices: after.vertices },
        ])]);
        const root = split(before, id, line);
        expectSound(root, before, id);
        expect(idAt(root, id, cut)).toBeDefined();
        for (const year of [1000, 1500]) {
          const shared = year === 1000 || after === next;
          const lands = piecesAt(root, id, year).map((piece) => landAt(root, piece, year)!);
          expect(sameWorldLand(lands.flat(), landAt(before, id, year)!)).toBe(true);
          expect(sameWorldLand(landAt(root, nextId, year)!, landAt(before, nextId, year)!)).toBe(true);
          expect(idAt(root, nextId, cut, year)).toBe(shared ? idAt(root, id, cut) : undefined);
          for (const piece of piecesAt(root, id, year)) expect(idAt(root, piece, cut, year)).toBe(idAt(root, id, cut));
        }
      }
    }
  });
});

describe('決まった種の乱数で作った一周の面と分断線', () => {
  it('片は重ならず、合わせると元の土地になり、開き直しても同じ', () => {
    let seed = 20261226;
    const random = (): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 2 ** 32;
    };
    const at = (from: number, to: number): number => Math.round((from + (to - from) * random()) * 1e4) / 1e4;
    const counts = { split: 0, refused: 0 };
    for (let i = 0; i < 300; i += 1) {
      const south = random() < 0.5;
      const lat = (v: number): number => (south ? -v : v);
      const n = 1 + Math.floor(random() * 6);
      const lons = Array.from({ length: n }, (_, k) => at((k * 360) / n - 180, ((k + 0.45) * 360) / n - 180));
      if (random() < 0.5) lons.reverse();
      const ring: RingSpec = { at: lons.map((lon) => [lon, lat(at(30, 60))] as const), side: south ? S : N };
      const west = at(-360, 360);
      const step = at(2, 40);
      const crossings = random() < 0.5 ? 2 : 4;
      const line = Array.from({ length: crossings }, (_, k) => {
        const lon = west + k * step;
        const ends = [[lon, lat(at(5, 25))], [lon + step / 4, lat(at(62, 85))]] as const;
        return k % 2 === 0 ? ends : [ends[1], ends[0]];
      }).flat();
      const before = project([oneYear(face('A', ring))]);
      const a = featureByIdAt(before, Y(1000), F('A'))!;
      if (checkSplittable(a, verticesAt(before, Y(1000)), lineOf(line)).status !== SPLIT_CHECK_STATUS.Splittable) {
        counts.refused += 1;
        continue;
      }
      counts.split += 1;
      expectSound(split(before, 'A', line), before, 'A');
    }
    expect(counts).toEqual({ split: 300, refused: 0 });
  }, 60_000);
});
