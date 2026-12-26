// 世界を一周する輪郭を持つ面情報（技術方針 §6.27）の、重なりの検出と解決。画面と同じ束ねで確定し、残す側の土地が
// 変わらず、削る側が重なりの分だけ減ることを、土地を計算し直して確かめる。
//
//   npx vitest run src/ui/world-circling-overlap.test.tsx

import { describe, expect, it } from 'vitest';

import { ADD_TOOL_KIND, CONFIRM_STATUS, PARENT_TOP_LEVEL, assembleAddProposal, confirmShape, placeVertex, startSession } from '../domain/add/index';
import { PROCESS_STATUS, createEditProposal, type Conflict, type ProcessResult } from '../domain/consistency/index';
import { FEATURE_KIND, referencedVertexIds, withLeafShape, type LeafFeature } from '../domain/feature';
import type { WorldCoordinate } from '../domain/coordinate';
import { asFeatureId, asRingId, asVertexId, type VertexId } from '../domain/ids';
import { liesMidSegment } from '../domain/knife/split-geometry';
import { checkConsistency, type Inconsistency } from '../domain/persistence/index';
import { createShape, createTerritoryRing, type PoleSide, type Ring } from '../domain/ring';
import { createVertexStore, getVertex, type VertexStore } from '../domain/vertex';
import { resolveWorldArea } from '../domain/world-ring/recorded-shape';
import { sameWorldLand, worldOverlapDeg2 } from '../domain/world-ring/world-land';
import { circlingCourse, circlingRing, worldAreaDeg2, type WorldArea } from '../domain/world-ring/world-ring';
import { applyToEnd } from '../test-support/apply-to-end';

import { buildConflictPreview, PREVIEW_COLORS } from './conflict/preview';
import { createLiveAddBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { buildRepairRows } from './file-ops/repair-flow';
import { conflictShapesFor, subtractRepairPeriods } from './file-ops/repair-overlap-subtract';
import { Y, calendar, hist, issues, leafOf, preSave, project, reopen, verts } from './fixtures-vanish-shape';
import { featureByIdAt, verticesAt } from './live-lookup';

type Points = readonly (readonly [string, number, number])[];
interface Face {
  readonly feature: LeafFeature;
  readonly points: Points;
}
const face = (id: string, lonLats: readonly (readonly [number, number])[], side?: PoleSide): Face => {
  const points: Points = lonLats.map(([lon, lat], i) => [`${id}${String(i)}`, lon, lat]);
  const leaf = leafOf(id, points.map(([v]) => v));
  return {
    points,
    feature: side === undefined ? leaf : withLeafShape(leaf,
      createShape([createTerritoryRing(asRingId(`r-${id}`), points.map(([v]) => asVertexId(v)), undefined, side)])),
  };
};
const box = (west: number, south: number, east: number, north: number): readonly (readonly [number, number])[] =>
  [[west, south], [east, south], [east, north], [west, north]];
const landOf = (f: Face): WorldArea => resolveWorldArea(f.feature.shape, createVertexStore(verts(f.points)))!;
const landAt = (root: DomainRoot, id: string, year = 1000): WorldArea | undefined => {
  const f = featureByIdAt(root, Y(year), asFeatureId(id));
  return f?.kind === FEATURE_KIND.Leaf ? resolveWorldArea(f.shape, verticesAt(root, Y(year))) : undefined;
};

/** 点が輪の境の上（頂点か、辺の途中）にあるか。一周の輪は、土地の計算の並びで辺をたどる。 */
const liesOnRing = (p: WorldCoordinate, ring: Ring, store: VertexStore): boolean => {
  const points = ring.vertexIds.map((id) => getVertex(store, id)!.coordinate);
  const path = ring.circlingSide === undefined
    ? points.map((q, i) => (i === 0 ? q : { lon: q.lon + 360 * Math.round((points[i - 1]!.lon - q.lon) / 360), lat: q.lat }))
    : circlingCourse(circlingRing(points, ring.circlingSide))!;
  const closed = ring.circlingSide === undefined ? [...path, path[0]!] : path;
  return closed.slice(1).some((b, i) => {
    const a = closed[i]!;
    return [-720, -360, 0, 360, 720].some((turn) => liesMidSegment({ lon: p.lon + turn, lat: p.lat }, a, b));
  });
};

let n = 0;
const access = (root: DomainRoot) => ({
  getRoot: () => root,
  nextVertexId: () => asVertexId(`n-v-${String((n += 1))}`),
  nextRingId: () => asRingId(`n-r-${String((n += 1))}`),
});
const begin = (root: DomainRoot, f: Face) => {
  const binding = createLiveAddBinding(access(root));
  const proposal = createEditProposal(f.feature.id, Y(1000), {
    feature: f.feature, vertices: verts(f.points), sharedCandidateIds: new Map(),
  });
  return { binding, proposal, first: binding.startProcess(proposal) };
};
/** `f` を足し、出た重なりを全部 `keep` を残して解決する。 */
function addKeeping(root: DomainRoot, f: Face, keep: string): DomainRoot {
  const { binding, proposal, first } = begin(root, f);
  let result: ProcessResult<DomainRoot> = first;
  expect(result.status).toBe(PROCESS_STATUS.ConflictsPending);
  if (result.status === PROCESS_STATUS.ConflictsPending) {
    result = applyToEnd(binding, proposal)(result.conflicts.map(({ id, a, b }) => {
      const [kept, cut] = String(a.featureId) === keep ? [a, b] : [b, a];
      return { conflictId: id, priorityFeatureId: kept.featureId, adjustFeatureId: cut.featureId };
    }));
  }
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result).slice(0, 400));
  return result.state;
}
function expectSettled(root: DomainRoot, kept: Face, cut: Face): void {
  const [k, c] = [landAt(root, String(kept.feature.id))!, landAt(root, String(cut.feature.id)) ?? []];
  expect(sameWorldLand(k, landOf(kept))).toBe(true);
  expect(worldOverlapDeg2(k, c)).toBe(0);
  expect(sameWorldLand([...k, ...c], [...landOf(kept), ...landOf(cut)])).toBe(true);
  expect(worldAreaDeg2(c)).toBeCloseTo(worldAreaDeg2(landOf(cut)) - worldOverlapDeg2(landOf(kept), landOf(cut))!, 4);
  expect(issues(root)).toEqual([]);
  expect(preSave(reopen(root))).toEqual([]);
}

const OLD: readonly (readonly [string, Face])[] = [
  ['3 点の円', face('A', [[0, 60], [120, 60], [-120, 60]], 'north')],
  ['1 点の円', face('A', [[30, 60]], 'north')],
  ['2 点の輪', face('A', [[0, 60], [100, 55]], 'north')],
  ['凹凸のある輪', face('A', [[-170, 58], [-60, 65], [-50, 40], [10, 61], [100, 52], [130, 66]], 'north')],
  ['赤道より広い輪', face('A', [[0, -20], [120, -31], [-120, -25]], 'north')],
];
const NEW: readonly (readonly [string, Face])[] = [
  ['海岸線をまたぐ四角', face('B', box(10, -50, 20, 70))],
  ['経度 180 度をまたぐ四角', face('B', box(170, -50, -170, 70))],
  ['中にすっぽり入る四角', face('B', box(10, 70, 20, 80))],
  ['斜めの辺', face('B', [[-33.3, -47.7], [41.7, 71.1], [13.9, 83.3]])],
  ['極まで届く四角', face('B', box(0, -50, 90, 90))],
  ['極のすぐ近くまで届く四角', face('B', box(0, -50, 90, 89.999999))],
  ['小さい一周の輪', face('B', [[50, 75]], 'north')],
  ['交わる一周の輪', face('B', [[-150, 80], [-30, 20], [90, 80]], 'north')],
  ['南極から重なる輪', face('B', [[0, 70], [130, 75], [-110, 71]], 'south')],
];

describe('一周の輪を持つ面と重なる面を足す', () => {
  for (const [oldName, old] of OLD) {
    describe(oldName, () => {
      it.each(NEW)('%s: どちらを残しても、削る側が重なりの分だけ減る', (_, added) => {
        const root = project([hist('A', [{ year: 1000, features: [old.feature], vertices: verts(old.points) }])]);
        expectSettled(addKeeping(root, added, 'B'), added, old);
        expectSettled(addKeeping(root, added, 'A'), old, added);
      });
    });
  }
});

const oneYear = (f: Face, year = 1000) => hist(String(f.feature.id), [{ year, features: [f.feature], vertices: verts(f.points) }]);
const CAP = OLD[0]![1];
/** 面のツールで、`points` を順に押して描いた面。 */
function drawn(id: string, points: readonly (readonly [number, number])[]): Face {
  const session = points.reduce((s, [lon, lat]) => placeVertex(s, { lon, lat }), startSession(ADD_TOOL_KIND.Face));
  const confirmed = confirmShape(session);
  if (confirmed.status !== CONFIRM_STATUS.Ok) throw new Error(JSON.stringify(confirmed.rejection));
  const { attributes, color } = leafOf(id, ['x', 'y', 'z']);
  let i = 0;
  const { feature, vertices } = assembleAddProposal({
    draft: confirmed.draft,
    properties: { attributes, color },
    parent: PARENT_TOP_LEVEL,
    currentTime: Y(1000),
    ids: { nextFeatureId: () => asFeatureId(id), nextVertexId: () => asVertexId(`${id}${String((i += 1))}`) },
    nextRingId: () => asRingId(`r-${id}`),
  }).snapshot;
  if (feature.kind !== FEATURE_KIND.Leaf) throw new Error(feature.kind);
  return { feature, points: vertices.map((v) => [v.id, v.coordinate.lon, v.coordinate.lat]) };
}
/** 読み込みの修復の画面に出る、重なりの行。 */
const overlapRows = (root: DomainRoot): readonly Inconsistency[] =>
  buildRepairRows(checkConsistency(root, calendar), { project: root, calendar })
    .map((row) => row.inconsistency).filter((i) => i.timeRange !== undefined && i.featureIds.length === 2);

describe('重なりの解決のまわり', () => {
  it('切り口の頂点を、両方の面が共有する', () => {
    const added = face('B', box(10, 50, 20, 70));
    for (const keep of ['A', 'B']) {
      const root = addKeeping(project([oneYear(CAP)]), added, keep);
      const [a, b] = ['A', 'B'].map((id) => new Set(referencedVertexIds(featureByIdAt(root, Y(1000), asFeatureId(id))!)));
      expect([...a!].filter((id) => b!.has(id))).toHaveLength(keep === 'B' ? 4 : 2);
    }
  });

  // 残した面の辺の途中に乗る、削った面の頂点。1〜2 点の輪は、点を入れると半周以上の辺が残るので、割る点も入れる。
  it.each([
    ['1 点の円', [[30, 60]], box(10, 50, 20, 70)],
    ['1 点の円の真裏と両側', [[0, 60]], [[90, 70], [90, 50], [180, 50], [-90, 50], [-90, 70], [180, 70]]],
    ['1 点の円の極の側', [[0, 60]], [[-179, 50], [-60, 50], [60, 50], [178, 50], [178, 70], [60, 70], [-60, 70], [-179, 70]]],
    ['2 点の輪の短い辺', [[0, 60], [100, 60]], box(10, 50, 20, 70)],
    ['2 点の輪の長い辺', [[0, 60], [100, 60]], box(170, 50, -170, 70)],
    ['真裏どうしの 2 点の輪', [[0, 60], [180, 60]], box(-100, 50, -80, 70)],
    ['傾いた 2 点の輪', [[0, 60], [100, 55]], box(-120, 50, -110, 70)],
  ] as const)('%s を残すと、削った面の角を両方の面が共有する', (_, points, cut) => {
    const old = face('A', points, 'north');
    const added = face('B', cut);
    const root = addKeeping(project([oneYear(old)]), added, 'A');
    expectSettled(root, old, added);
    const [a, b] = ['A', 'B'].map((id) => {
      const f = featureByIdAt(root, Y(1000), asFeatureId(id));
      return f?.kind === FEATURE_KIND.Leaf ? f : undefined;
    });
    const store = verticesAt(root, Y(1000));
    const cited = new Set(referencedVertexIds(a!));
    const corners = b!.shape.rings.flatMap((ring) => ring.vertexIds);
    expect(corners.filter((id) => cited.has(id)).length).toBeGreaterThan(1);
    const loose = (ids: readonly VertexId[], face: LeafFeature) => ids.filter((id) =>
      !referencedVertexIds(face).includes(id) &&
      face.shape.rings.some((ring) => liesOnRing(getVertex(store, id)!.coordinate, ring, store)));
    expect(loose(corners, a!)).toEqual([]);
    expect(loose([...cited], b!)).toEqual([]);
  });

  it('離れているか接するだけなら、何も聞かずに確定する', () => {
    for (const lonLats of [box(10, 40, 20, 50), box(10, 50, 20, 60), box(170, 30, -170, 60)]) {
      expect(begin(project([oneYear(CAP)]), face('B', lonLats)).first.status).toBe(PROCESS_STATUS.Committed);
    }
  });

  it('後の年にだけ重なるなら、その年から削り、それより前の年の形は変えない', () => {
    const wide = face('A', [[0, 40], [120, 40], [-120, 40]], 'north');
    const added = face('B', box(10, 30, 20, 50));
    const root = project([hist('A', [
      { year: 1000, end: 1500, features: [CAP.feature], vertices: verts(CAP.points) },
      { year: 1500, features: [wide.feature], vertices: verts([['w0', 0, 40], ['w1', 120, 40], ['w2', -120, 40]]).map((v, i) => ({ ...v, id: asVertexId(`A${String(i)}`) })) },
    ])]);
    for (const keep of ['A', 'B']) {
      const after = addKeeping(root, added, keep);
      expect(sameWorldLand(landAt(after, 'A', 1000)!, landOf(CAP))).toBe(true);
      expect(sameWorldLand(landAt(after, 'B', 1000)!, landOf(added))).toBe(true);
      expect(worldOverlapDeg2(landAt(after, 'A', 1500)!, landAt(after, 'B', 1500)!)).toBe(0);
      expect(sameWorldLand([...landAt(after, 'A', 1500)!, ...landAt(after, 'B', 1500)!], [...landOf(wide), ...landOf(added)])).toBe(true);
      expect(issues(after)).toEqual([]);
    }
  });

  it('一周の面と普通の面の両方に重なるとき、両方から削る', () => {
    const south = face('S', box(0, 0, 60, 60));
    const added = face('B', box(10, 50, 20, 70));
    const root = addKeeping(project([oneYear(CAP), oneYear(south)]), added, 'B');
    const [a, s, b] = ['A', 'S', 'B'].map((id) => landAt(root, id)!);
    expect(sameWorldLand(b!, landOf(added))).toBe(true);
    for (const [x, y] of [[a, s], [a, b], [s, b]] as const) expect(worldOverlapDeg2(x!, y!)).toBe(0);
    expect(sameWorldLand([...a!, ...s!, ...b!], [...landOf(CAP), ...landOf(south), ...landOf(added)])).toBe(true);
    expect(issues(root)).toEqual([]);
  });

  // 一周の面は、画面で東回りにも西回りにも描ける。削った後の並びはいつも同じ向きになる。
  it.each([
    ['北側・東回り', [[0, 60], [120, 60], [240, 60]], [[10, 50], [20, 50], [20, 85], [10, 85]]],
    ['北側・西回り', [[0, 60], [-120, 60], [-240, 60]], [[10, 50], [20, 50], [20, 85], [10, 85]]],
    ['南側・東回り', [[0, -60], [120, -60], [240, -60]], [[10, -85], [20, -85], [20, -50], [10, -50]]],
    ['南側・西回り', [[0, -60], [-120, -60], [-240, -60]], [[10, -85], [20, -85], [20, -50], [10, -50]]],
  ] as const)('面のツールで描いた一周の面（%s）に、続けて描いた面を残して重ねる', (_, circle, square) => {
    const old = drawn('A', circle);
    const added = drawn('B', square);
    const { first } = begin(project([]), old);
    if (first.status !== PROCESS_STATUS.Committed) throw new Error(first.status);
    expectSettled(addKeeping(first.state, added, 'B'), added, old);
    expectSettled(addKeeping(first.state, added, 'A'), old, added);
  });

  it('全部覆われた面は、その年から存在しなくなる', () => {
    const root = addKeeping(project([oneYear(CAP)]), face('B', [[0, 50]], 'north'), 'B');
    expect(landAt(root, 'A')).toBeUndefined();
  });

  it('読み込みの検査が、一周の面との重なりを挙げる', () => {
    const inside = face('B', box(10, 50, 20, 70));
    expect(issues(project([oneYear(CAP), oneYear(inside)])).length).toBeGreaterThan(0);
  });

  // 後の年の形は、頂点の番号が違う・番号は同じで座標だけ違う・地物の記録が同じ物で頂点の表だけ違う、のどれでもある。
  it.each(['別の番号', '同じ番号', '同じ地物'])('一周の面の形が変わった年から、重なりが始まるか終わる（%s）', (kind) => {
    const circle = (id: string, lat: number): Face => face(id, [[0, lat], [120, lat], [-120, lat]], 'north');
    const square = face('C', box(30, 40, 50, 60));
    const later = (first: Face, lat: number): { features: LeafFeature[]; vertices: ReturnType<typeof verts> } => {
      const next = circle(kind === '別の番号' ? 'q' : 'A', lat);
      return {
        features: [kind === '同じ地物' ? first.feature : withLeafShape(first.feature, next.feature.shape)],
        vertices: verts(next.points),
      };
    };
    for (const [before, after] of [[75, 50], [50, 75]] as const) {
      const first = circle('A', before);
      const root = project([hist('A', [
        { year: 1000, features: [first.feature], vertices: verts(first.points) },
        { year: 1600, ...later(first, after) },
      ]), oneYear(square)]);
      const ranges = overlapRows(root).map((i) => [i.timeRange?.start.year, i.timeRange?.end?.year]);
      expect(ranges).toEqual([before === 75 ? [1600, undefined] : [1000, 1600]]);
    }
  });
});

// 1〜2 点の一周の輪は半周以上の辺を持つ。残した輪の辺の途中へ角と割り足す点が入っても、期間の外の記録は変わらない。
describe('読み込みの修復で重なりを取り除く', () => {
  const X = face('X', box(0, 30, 20, 60));
  it.each([
    ['1 点の円', [[-100, 50]]],
    ['2 点の輪の長い辺', [[-100, 50], [-30, 50]]],
    ['2 点の輪の短い辺', [[-60, 50], [100, 50]]],
    ['真裏どうしに近い 2 点の輪', [[-100, 50], [60, 50]]],
    ['傾いた 2 点の輪', [[-100, 50], [100, 45]]],
    ['3 点の輪', [[0, 50], [120, 50], [-120, 50]]],
  ] as const)('%s: 後の年に現れる面と重なるとき、どちらを削っても取り除ける', (_, points) => {
    const A = face('A', points, 'north');
    const root = project([oneYear(A), oneYear(X, 1100)]);
    for (const [adjust, kept, cut] of [['A', X, A], ['X', A, X]] as const) {
      const requests = overlapRows(root).map((inconsistency) => ({ inconsistency, choice: { adjust: asFeatureId(adjust) } }));
      expect(requests).toHaveLength(1);
      const result = subtractRepairPeriods(root, requests, calendar);
      if (result.kind !== 'ok') throw new Error(`${adjust}: ${result.reason}`);
      expect(sameWorldLand(landAt(result.project, 'A', 1000)!, landOf(A))).toBe(true);
      const [k, c] = [kept, cut].map((f) => landAt(result.project, String(f.feature.id), 1100)!);
      expect(sameWorldLand(k!, landOf(kept))).toBe(true);
      expect(worldOverlapDeg2(k!, c!)).toBe(0);
      expect(sameWorldLand([...k!, ...c!], [...landOf(kept), ...landOf(cut)])).toBe(true);
      expect(issues(result.project)).toEqual([]);
    }
  });
});

describe('解決の画面の下見', () => {
  const viewport = { widthCss: 200, heightCss: 200, devicePixelRatio: 1 };
  it.each(OLD)('%s: 残す面・削られた残り・重なりを、一周の輪の塗りで描く', (_, old) => {
    for (const [, added] of NEW) {
      const { first } = begin(project([oneYear(old)]), added);
      if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(first.status);
      const conflict: Conflict = first.conflicts[0]!;
      const shapes = conflictShapesFor(conflict, first.trialState);
      const preview = buildConflictPreview(conflict, shapes, {
        viewport, priorityFeatureId: asFeatureId('B'), tags: { a: '1', b: '2' },
      });
      const drawn = (fill: string) => preview.primitives.find((p) => p.kind === 'shape' && p.fill === fill);
      const rest = drawn(PREVIEW_COLORS.remaining);
      expect(rest).toBeDefined();
      expect(rest?.kind === 'shape' && rest.world !== undefined).toBe(true);
      expect(drawn(PREVIEW_COLORS.overlap)).toBeDefined();
      for (const v of [preview.camera.centerLon, preview.camera.centerLat, preview.camera.zoom]) expect(Number.isFinite(v)).toBe(true);
      expect(preview.camera.zoom).toBeGreaterThan(0);
      expect(preview.primitives.filter((p) => p.kind === 'label')).toHaveLength(2);
    }
  });
});
