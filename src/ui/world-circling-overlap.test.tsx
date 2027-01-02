// 世界を一周する輪郭を持つ面情報（技術方針 §6.27）の、重なりの検出と解決。画面と同じ束ねで確定し、残す側の土地が
// 変わらず、削る側が重なりの分だけ減ることを、土地を計算し直して確かめる。
//
//   npx vitest run src/ui/world-circling-overlap.test.tsx

import { describe, expect, it } from 'vitest';

import { ADD_TOOL_KIND, CONFIRM_STATUS, PARENT_TOP_LEVEL, assembleAddProposal, confirmShape, placeVertex, startSession } from '../domain/add/index';
import { PROCESS_STATUS, createEditProposal, type Conflict, type ProcessResult } from '../domain/consistency/index';
import { FEATURE_KIND, referencedVertexIds, withLeafShape, type LeafFeature } from '../domain/feature';
import type { WorldCoordinate } from '../domain/coordinate';
import { storedCoordinate, unwrapRing } from '../domain/geo/seam';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { liesMidSegment } from '../domain/knife/split-geometry';
import { checkConsistency, type Inconsistency } from '../domain/persistence/index';
import { createShape, createTerritoryRing, withRingVertexIds, type PoleSide, type Ring } from '../domain/ring';
import { createVertexStore, getVertex, type VertexStore } from '../domain/vertex';
import { resolveWorldArea } from '../domain/world-ring/recorded-shape';
import { sameWorldLand, worldOverlapDeg2 } from '../domain/world-ring/world-land';
import { circlingCourse, circlingRing, worldAreaDeg2, type WorldArea } from '../domain/world-ring/world-ring';
import { applyToEnd } from '../test-support/apply-to-end';

import { buildConflictPreview, PREVIEW_COLORS } from './conflict/preview';
import { createLiveAddBinding, createLiveEditBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { applyResolutionAt } from './consistency-resolution';
import { buildRepairRows } from './file-ops/repair-flow';
import { conflictShapesFor, subtractRepairPeriods } from './file-ops/repair-overlap-subtract';
import { Y, aggOf, calendar, hist, issues, leafOf, preSave, project, reopen, verts } from './fixtures-vanish-shape';
import { featureByIdAt, featuresAt, verticesAt } from './live-lookup';
import { aggregateMoveAt } from './map/aggregate-move';
import { longEdgeViolationsIntroduced, RING_BREAK } from './ring-hierarchy-gate';
import { UI_COMMAND_LABEL } from './shell/command-result';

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
  const path = ring.circlingSide === undefined ? unwrapRing([...points, points[0]!]) : circlingCourse(circlingRing(points, ring.circlingSide))!;
  return path.slice(1).some((b, i) => {
    const a = path[i]!;
    return [-720, -360, 0, 360, 720].some((turn) => liesMidSegment({ lon: p.lon + turn, lat: p.lat }, a, b));
  });
};

/** その年の、ほかの面の境の途中に乗っているのに、その面が参照していない頂点。 */
function looseVertices(root: DomainRoot, year: number): string[] {
  const store = verticesAt(root, Y(year));
  const faces = featuresAt(root, Y(year)).filter((f): f is LeafFeature => f.kind === FEATURE_KIND.Leaf);
  const cited = new Set(faces.flatMap((f) => [...referencedVertexIds(f)]));
  return faces.flatMap((f) => [...cited]
    .filter((id) => !referencedVertexIds(f).includes(id) &&
      f.shape.rings.some((ring) => liesOnRing(getVertex(store, id)!.coordinate, ring, store)))
    .map((id) => {
      const { lon, lat } = getVertex(store, id)!.coordinate;
      return `${String(f.id)} (${String(lon)}, ${String(lat)})`;
    }));
}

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
const addKeeping = (root: DomainRoot, f: Face, keep: string): DomainRoot => addKeepingAll(root, f, [keep]);
/** {@link addKeeping} の、残す面が 2 つ以上のもの。先に書いた面を先に残す。 */
function addKeepingAll(root: DomainRoot, f: Face, keep: readonly string[]): DomainRoot {
  const { binding, proposal, first } = begin(root, f);
  let result: ProcessResult<DomainRoot> = first;
  expect(result.status).toBe(PROCESS_STATUS.ConflictsPending);
  if (result.status === PROCESS_STATUS.ConflictsPending) {
    result = applyToEnd(binding, proposal)(result.conflicts.map(({ id, a, b }) => {
      const rank = (id: string): number => (keep.includes(id) ? keep.indexOf(id) : keep.length);
      const [kept, cut] = rank(String(a.featureId)) <= rank(String(b.featureId)) ? [a, b] : [b, a];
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

/** 国 P を南へ 30 度、東へ `dLon` 度動かし、`order` の前にある面ほど残す。 */
const moveCountry = (root: DomainRoot, order: readonly string[], dLon = 0): DomainRoot => {
  const country = featureByIdAt(root, Y(1000), asFeatureId('P'))!;
  const store = verticesAt(root, Y(1000));
  const renames = new Map([...aggregateMoveAt(root, Y(1000), country.id)!.plan.movingVertexIds].map((id) => [id, asVertexId(`m-${id}`)]));
  const binding = createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.FeatureMove);
  const proposal = createEditProposal(country.id, Y(1000), {
    feature: country, movedVertexRenames: renames, movedLonDeg: dLon,
    vertices: [...renames].map(([id, moved]) => {
      const { lon, lat } = getVertex(store, id)!.coordinate;
      return { ...getVertex(store, id)!, id: moved, coordinate: storedCoordinate({ lon: lon + dLon, lat: lat - 30 }) };
    }),
  });
  const first = binding.startProcess(proposal);
  if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(JSON.stringify(first).slice(0, 400));
  const result = applyToEnd(binding, proposal)(first.conflicts.map(({ id, a, b }) => {
    const [kept, cut] = order.indexOf(String(a.featureId)) < order.indexOf(String(b.featureId)) ? [a, b] : [b, a];
    return { conflictId: id, priorityFeatureId: kept.featureId, adjustFeatureId: cut.featureId };
  }));
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result).slice(0, 400));
  return result.state;
};

describe('一周の輪を持つ面を動かして隣に削らせる（B1078）', () => {
  const sea = face('A', [
    ...[-180, -90, 0, 90, 180].map((lon) => [lon, 0] as const), ...[180, 90, 0, -90, -180].map((lon) => [lon, 20] as const),
  ]);
  const coast = [[-140, 47], [-20, 50], [120, 52]] as const;

  it.each([0, 40, -100])('東へ %i 度動かしても、描いた向きによらず同じ土地で確定する', (dLon) => {
    const lands = [coast, [...coast].reverse()].map((points) => {
      const cap = face('R', points, 'north');
      const root = project([
        hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
        oneYear(sea), oneYear({ ...cap, feature: { ...cap.feature, parentId: asFeatureId('P') } }),
      ]);
      const after = moveCountry(root, ['A', 'R'], dLon);
      expect(issues(after)).toEqual([]);
      const saved = reopen(after);
      expect(preSave(saved)).toEqual([]);
      const moved = landOf(face('M', points.map(([lon, lat]) => [((lon + dLon + 540) % 360) - 180, lat - 30] as const), 'north'));
      const land = landAt(saved, 'R')!;
      expect(worldOverlapDeg2(land, landOf(sea))).toBe(0);
      expect(sameWorldLand(landAt(saved, 'A')!, landOf(sea))).toBe(true);
      expect(worldAreaDeg2(land)).toBeCloseTo(worldAreaDeg2(moved) - worldOverlapDeg2(moved, landOf(sea))!, 4);
      return land;
    });
    expect(sameWorldLand(lands[0]!, lands[1]!)).toBe(true);
  });
});

describe('東西の端が重なる普通の輪郭から重なりを取り除く（B665）', () => {
  // 東端も -180 度と書かれた記録。頂点の番号だけが西端と異なる。
  const band = (north: number, south: number) => face('A', [
    [-180, north], [-90, north], [0, north], [90, north], [-180, north],
    [-180, south], [90, south], [0, south], [-90, south], [-180, south],
  ]);

  it('帯から両端をまたぐ四角を引くと、一周の外周と一周の穴が残る', () => {
    const old = band(-30, -50);
    const kept = face('B', box(170, -45, -170, -20));
    const root = addKeeping(project([oneYear(old)]), kept, 'B');
    expectSettled(root, kept, old);
    const area = landAt(reopen(root), 'A')!;
    expect(worldAreaDeg2(area)).toBeCloseTo(360 * 20 - 20 * 15, 6);
    expect(area).toMatchObject([{ outer: { kind: 'circling' }, holes: [{ kind: 'circling' }] }]);
  });

  it('南極までの面から一周の面を引くと、両端をまたぐ普通の輪郭が残る', () => {
    const old = band(-70, -90);
    const kept = face('B', [[0, -60], [120, -80], [-120, -65]], 'south');
    const root = addKeeping(project([oneYear(old)]), kept, 'B');
    expectSettled(root, kept, old);
    const area = landAt(reopen(root), 'A')!;
    // 南緯 70 度との交点は経度 60 度と 200 度。残る三角形の高さは 10 度。
    expect(worldAreaDeg2(area)).toBeCloseTo((200 - 60) * 10 / 2, 6);
    expect(area).toMatchObject([{ outer: { kind: 'ordinary' }, holes: [] }]);
    const remaining = featureByIdAt(root, Y(1000), old.feature.id)!;
    expect(referencedVertexIds(remaining)).toContain(asVertexId('A4'));
    expect(referencedVertexIds(remaining)).not.toContain(asVertexId('A0'));
  });

  describe('両端の途中の頂点が残る台形（B1095）', () => {
    for (const side of ['south', 'north'] as const) {
      for (const direction of [1, -1]) {
        const y = side === 'south' ? -1 : 1;
        const point = (lon: number, lat: number) => [direction * lon, y * lat] as const;
        it(`${side}・東西 ${String(direction)}・東西の辺の途中だけが重なる帯を削れる`, () => {
          const old = face('A', [
            point(-180, 70), point(-90, 70), point(0, 70), point(90, 70), point(-180, 69),
            point(-180, 88), point(90, 88), point(0, 88), point(-90, 88), point(-180, 87),
          ]);
          const kept = face('B', [point(0, 60), point(-120, 80), point(120, 80)], side);
          const root = addKeeping(project([oneYear(old)]), kept, 'B');
          expectSettled(root, kept, old);
          // 高さ 10 度の台形に、片側だけ張り出した三角形が加わる。
          expect(worldAreaDeg2(landAt(reopen(root), 'A')!)).toBeCloseTo((240 + 120) * 10 / 2 + 90 * 1 / 2, 6);
        });

        it.each([
          // 東端の表記、元の輪の始点、元の輪の逆順、一周の輪の西と東の折れ点
          [-180, 0, false, 120, 120],
          [180, 0, false, 120, 120],
          [-180, 4, true, 120, 120],
          [180, 4, true, 120, 120],
          [-180, 1, false, 110, 140],
          [180, 1, false, 110, 140],
          [-180, 7, true, 110, 140],
          [180, 7, true, 110, 140],
        ] as const)(`${side}・東西 ${String(direction)}・東端 %i・始点 %i・逆順 %s・西 %i・東 %i`, (end, start, reverse, west, east) => {
          const coast = [-180, -90, 0, 90, end];
          const points = [...coast.map((x) => point(x, 70)), ...coast.reverse().map((x) => point(x, 90))];
          const rotated = [...points.slice(start), ...points.slice(0, start)];
          const old = face('A', reverse ? rotated.reverse() : rotated);
          const kept = face('B', [point(0, 60), point(-west, 80), point(east, 80)], side);
          const root = addKeeping(project([oneYear(old)]), kept, 'B');
          expectSettled(root, kept, old);
          const area = landAt(reopen(root), 'A')!;
          expect(area).toMatchObject([{ outer: { kind: 'ordinary' }, holes: [] }]);
          // 重なるのは中央の高さ 20 の長方形、両脇の台形、端の高さ 10 の長方形。
          const width = west + east;
          const overlap = width / 2 * 20 + width / 2 * 15 + (360 - width) * 10;
          expect(worldAreaDeg2(area)).toBeCloseTo(360 * 20 - overlap, 6);
          const ids = referencedVertexIds(featureByIdAt(root, Y(1000), old.feature.id)!);
          for (const [id, lon, lat] of old.points) {
            if (Math.abs(lon) === 90 && lat === y * 70) expect(ids).toContain(id);
          }
        });
      }
    }

    it.each([
      [179, 1000], [180, 1000], [185, 1000], [179, 1200], [180, 1200], [185, 1200],
    ])('つないだ辺が共有頂点への追従で %i 度になる（%i 年）', (span, year) => {
      const old = band(-70, -90);
      const kept = face('B', [[0, -60], [-120, -80], [120, -80]], 'south');
      const before = project([oneYear(old)]);
      const { first } = begin(before, kept);
      if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(first.status);
      const conflict = first.conflicts[0]!;
      const trim = applyResolutionAt(access(before), Y(1000));
      const trimmed = trim(first.trialState, conflict, {
        conflictId: conflict.id, priorityFeatureId: kept.feature.id, adjustFeatureId: old.feature.id,
      })!;
      const feature = featureByIdAt(trimmed, Y(1000), old.feature.id)!;
      const store = verticesAt(trimmed, Y(1000));
      // B と共有した東経 120 度から西経 120 度への辺で、西経側だけが東へ動いた形を、確定の直前の検査に渡す。
      const vertices = referencedVertexIds(feature).map((id) => {
        const v = getVertex(store, id)!;
        return id === asVertexId('B1') ? { ...v, coordinate: { lon: 120 + span - 360, lat: -80 } } : v;
      });
      const followed = project([hist('A', [{ year, features: [feature], vertices }])]);
      const violations = longEdgeViolationsIntroduced(before, followed, { joinedRingAt: trim.joinedRingAt });
      expect(violations.map((v) => v.breaks)).toEqual(span < 180 ? [] : [RING_BREAK.LongEdge]);
    });

    it('元の頂点が 1 つしか残らない輪も、つないだ後に辺が 2 本とも反対回りになれば断る', () => {
      const old = band(-70, -90);
      const kept = face('B', [[0, -60], [100, -60], [140, -80], [-140, -80], [-100, -60]], 'south');
      const before = project([oneYear(old)]);
      const { first } = begin(before, kept);
      if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(first.status);
      const conflict = first.conflicts[0]!;
      const trim = applyResolutionAt(access(before), Y(1000));
      const trimmed = trim(first.trialState, conflict, {
        conflictId: conflict.id, priorityFeatureId: kept.feature.id, adjustFeatureId: old.feature.id,
      })!;
      const feature = featureByIdAt(trimmed, Y(1000), old.feature.id)!;
      const store = verticesAt(trimmed, Y(1000));
      expect(referencedVertexIds(feature).filter((id) => old.points.some(([v]) => v === id))).toHaveLength(1);
      const check = (moves: Readonly<Record<string, number>>) => {
        const vertices = referencedVertexIds(feature).map((id) => {
          const v = getVertex(store, id)!;
          return id in moves ? { ...v, coordinate: { lon: moves[id]!, lat: -80 } } : v;
        });
        const followed = project([hist('A', [{ year: 1000, features: [feature], vertices }])]);
        return longEdgeViolationsIntroduced(before, followed, { joinedRingAt: trim.joinedRingAt }).map((v) => v.breaks);
      };
      expect(check({})).toEqual([]);
      // 西経 120 度から東経 55 度へ西回りに 185 度、そこから西経 120 度へ東回りに 185 度。
      expect(check({ B3: 55, B2: -120 })).toEqual([RING_BREAK.LongEdge]);
    });

    it.each([90, 95])('元の輪の途中の点を東へ %i 度動かして本当に長くなる辺は断る', (delta) => {
      const old = band(-70, -90);
      const moved = face('A', old.points.map(([id, lon, lat]) => [id === 'A3' ? lon + delta - 360 : lon, lat]));
      const violations = longEdgeViolationsIntroduced(project([oneYear(old)]), project([oneYear(moved)]), { movedLonDeg: delta });
      expect(violations.map((v) => v.breaks)).toEqual([RING_BREAK.LongEdge]);
    });
  });

  it.each([-82, -79])('より新しい年の形が、共有した頂点への追従だけで変わる（その年の角の緯度 %i）', (lat) => {
    const placed = (dy: number) => face('A', [
      [-180, -70], [-90, -70], [0, -70], [90, -70], [-180, -69],
      [-180, -88], [90, -88], [0, -88], [-90, -88], [-180, -87],
    ].map(([lon, y]) => [lon!, y! + dy] as const));
    const keptAt = (y: number) => face('B', [[0, -60], [-120, -80], [-180, y], [120, -80]], 'south');
    const entry = ({ feature, points }: Face, year: number) => ({ year, features: [feature], vertices: verts(points) });
    const start = project([hist('A', [entry(placed(100), 1000)]), hist('B', [entry(keptAt(-81), 1000), entry(keptAt(lat), 1200)])]);
    const moved = placed(0);
    const binding = createLiveEditBinding(access(start), UI_COMMAND_LABEL.Edit);
    const proposal = createEditProposal(moved.feature.id, Y(1000), {
      feature: moved.feature, vertices: verts(moved.points), sharedCandidateIds: new Map(),
    });
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(first.status);
    const result = applyToEnd(binding, proposal)(first.conflicts.map(({ id }) => ({
      conflictId: id, priorityFeatureId: asFeatureId('B'), adjustFeatureId: asFeatureId('A'),
    })));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result).slice(0, 400));
    expect(issues(result.state)).toEqual([]);
    const saved = reopen(result.state);
    for (const year of [1000, 1200]) {
      expect(worldOverlapDeg2(landAt(saved, 'A', year)!, landAt(saved, 'B', year)!)).toBe(0);
      expect(sameWorldLand(landAt(saved, 'B', year)!, landOf(keptAt(year === 1000 ? -81 : lat)))).toBe(true);
    }
  });

  it('面の全体を動かして頂点の番号が全部替わっても、残す面が無くなった年の形は動かしたまま残る', () => {
    const placed = (dy: number, prefix: string) => {
      const points = band(-70 + dy, -88 + dy).points.map(([id, lon, lat], i) => [`${prefix}${id}`, lon, i === 4 || i === 9 ? lat + 1 : lat] as const);
      return { feature: leafOf('A', points.map(([id]) => id)), points };
    };
    const [old, moved] = [placed(30, ''), placed(0, 'm')];
    const kept = face('B', [[0, -60], [-120, -80], [-180, -81], [120, -80]], 'south');
    const start = project([oneYear(old), hist('B', [{ year: 1000, end: 1200, features: [kept.feature], vertices: verts(kept.points) }])]);
    const binding = createLiveEditBinding(access(start), UI_COMMAND_LABEL.Edit);
    const proposal = createEditProposal(moved.feature.id, Y(1000), {
      feature: moved.feature, vertices: verts(moved.points), sharedCandidateIds: new Map(),
      movedVertexRenames: new Map(moved.points.map(([id], i) => [asVertexId(old.points[i]![0]), asVertexId(id)])),
    });
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(first.status);
    const result = applyToEnd(binding, proposal)(first.conflicts.map(({ id }) => ({
      conflictId: id, priorityFeatureId: asFeatureId('B'), adjustFeatureId: asFeatureId('A'),
    })));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result).slice(0, 400));
    const saved = reopen(result.state);
    expect(worldOverlapDeg2(landAt(saved, 'A')!, landAt(saved, 'B')!)).toBe(0);
    expect(landAt(saved, 'B', 1200)).toBeUndefined();
    expect(sameWorldLand(landAt(saved, 'A', 1200)!, landOf(moved))).toBe(true);
  });

  it.each([0, 200])('隣の頂点に吸着させて面の全体を動かしても、より新しい年の正しい形を断らない（経度の移動量 %i 度）', (movedLonDeg) => {
    const placed = (dy: number, prefix: string): Points => ([
      [-180, -70], [-40, -70], [0, -70], [90, -70], [-180, -69],
      [-180, -88], [90, -88], [0, -88], [-90, -88], [-180, -87],
    ] as const).map(([lon, lat], i) => [`${prefix}${String(i)}`, dy === 0 ? lon : ((lon - movedLonDeg + 540) % 360) - 180, lat + dy]);
    const old = placed(30, 'A');
    const feature = leafOf('A', old.map(([id]) => id));
    // 掴んだ A0 は番号を保ったまま離した先の座標になり、ほかの頂点は新しい番号になる（画面の確定と同じ
    // 形）。
    const moved = placed(0, 'm').map(([id, lon, lat], i) => [i === 0 ? 'A0' : id, lon, lat] as const);
    const neighbour = face('C', box(-180, -70, -170, -60));
    const kept = (lat: number) => face('B', [[0, -60], [-120, -80], [-180, lat], [120, -80]], 'south');
    const entry = (f: Face, year: number) => ({ year, features: [f.feature], vertices: verts(f.points) });
    const start = project([
      oneYear({ feature, points: old }), oneYear(neighbour), hist('B', [entry(kept(-81), 1000), entry(kept(-82), 1200)]),
    ]);
    const binding = createLiveEditBinding(access(start), UI_COMMAND_LABEL.Edit);
    const proposal = createEditProposal(feature.id, Y(1000), {
      feature, vertices: verts(moved), sharedCandidateIds: new Map(), movedLonDeg,
      sharePair: { dragged: asVertexId('A0'), target: asVertexId('C0') },
      movedVertexRenames: new Map(old.slice(1).map(([id], i) => [asVertexId(id), asVertexId(moved[i + 1]![0])])),
    });
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(JSON.stringify(first).slice(0, 400));
    const result = applyToEnd(binding, proposal)(first.conflicts.map(({ id }) => ({
      conflictId: id, priorityFeatureId: asFeatureId('B'), adjustFeatureId: asFeatureId('A'),
    })));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result).slice(0, 400));
    expect(issues(result.state)).toEqual([]);
    const saved = reopen(result.state);
    for (const [year, lat] of [[1000, -81], [1200, -82]] as const) {
      expect(worldOverlapDeg2(landAt(saved, 'A', year)!, landAt(saved, 'B', year)!)).toBe(0);
      expect(sameWorldLand(landAt(saved, 'B', year)!, landOf(kept(lat)))).toBe(true);
    }
  });

  it.each([false, true])('一周の面も別の面で削り、より新しい年に切り口が変わる（上位領域 %s、B1130）', (grouped) => {
    const entry = ({ feature, points }: Face, year: number) => ({
      year, features: [grouped ? { ...feature, parentId: asFeatureId('P') } : feature], vertices: verts(points),
    });
    const other = face('C', box(-10, -68, 10, -58));
    const root = project([
      ...(grouped ? [hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }])] : []),
      hist('A', [entry(band(-70, -90), 1000), entry(band(-75, -90), 1500)]),
      hist('C', [entry(other, 1000)]),
    ]);
    expect(issues(root)).toEqual([]);
    const added = face('B', [[0, -60], [-120, -80], [120, -80]], 'south');
    const after = addKeepingAll(root, added, ['C', 'B']);
    expect(issues(after)).toEqual([]);
    const saved = reopen(after);
    for (const [year, width, height] of [[1000, 240, 10], [1500, 180, 5]] as const) {
      const area = landAt(saved, 'A', year)!;
      // 経度 ±10 度の切り口は緯度が 3 分の 1 度単位になり、記録の目盛りに丸まる。
      expect(worldAreaDeg2(area)).toBeCloseTo((width + 120) * height / 2, 5);
      expect(worldOverlapDeg2(area, landAt(saved, 'B', year)!)).toBe(0);
      expect(sameWorldLand(landAt(saved, 'C', year)!, landOf(other))).toBe(true);
      if (grouped) expect(featureByIdAt(saved, Y(year), asFeatureId('P'))?.kind).toBe(FEATURE_KIND.Aggregate);
    }
  });

  describe('途中で一周の輪や 2 つの輪になってから、1 つの輪につながる（B1131）', () => {
    const wide = band(20, 0);
    const notch = face('B1', box(20, 15, 30, 25));
    const slab = face('B2', box(-10, -5, 10, 25));

    it.each([
      ['切り欠きを先に', 5],
      ['南北を貫く四角を先に', 25],
    ] as const)('国を動かして 2 つの下位領域で別々に削っても確定する: %s', (_, west) => {
      const placed = (f: Face) => ({
        points: f.points.map(([id, lon, lat]) => [id, lon, lat + 30] as const), feature: { ...f.feature, parentId: asFeatureId('P') },
      });
      const low = band(18, 0);
      // C が片方の下位領域の角を削るので、帯は 1 つずつ削られ、C に削られるほうが後になる。
      const other = face('C', box(west, 20, west + 10, 25));
      const root = project([
        hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
        hist('A', [wide, low].map((f, i) => ({ year: 1000 + 500 * i, features: [f.feature], vertices: verts(f.points) }))),
        ...[notch, slab].map((f) => oneYear(placed(f))),
        oneYear(other),
      ]);
      expect(issues(root)).toEqual([]);
      const after = moveCountry(root, ['C', 'B1', 'B2', 'A']);
      expect(issues(after)).toEqual([]);
      const saved = reopen(after);
      expect(preSave(saved)).toEqual([]);
      for (const [year, height, cut] of [[1000, 20, 10 * 5], [1500, 18, 10 * 3]] as const) {
        const area = landAt(saved, 'A', year)!;
        expect(area).toMatchObject([{ outer: { kind: 'ordinary' }, holes: [] }]);
        expect(worldAreaDeg2(area)).toBeCloseTo(340 * height - cut, 6);
        for (const id of ['B1', 'B2']) expect(worldOverlapDeg2(area, landAt(saved, id, year)!)).toBe(0);
        expect(sameWorldLand(landAt(saved, 'C', year)!, landOf(other))).toBe(true);
      }
    });

    it.each(['B1', 'B2'].flatMap((first) => [1000, 1200].flatMap((year) => [179, 180, 185].map((span) => [first, year, span] as const))),
    )('%s から 1 つずつ削った輪の辺が %i 年に %i 度になる', (first, year, span) => {
      const before = project([oneYear(wide)]);
      const { first: pending } = begin(project([oneYear(notch), oneYear(slab)]), wide);
      if (pending.status !== PROCESS_STATUS.ConflictsPending) throw new Error(pending.status);
      const trim = applyResolutionAt(access(before), Y(1000));
      const partnerOf = ({ a, b }: Conflict) => (a.featureId === wide.feature.id ? b.featureId : a.featureId);
      const ordered = [...pending.conflicts].sort((c) => (String(partnerOf(c)) === first ? -1 : 1));
      expect(ordered.map((c) => String(partnerOf(c)))[0]).toBe(first);
      const trimmed = ordered.reduce((state, conflict) => trim(state, conflict, {
        conflictId: conflict.id, priorityFeatureId: partnerOf(conflict), adjustFeatureId: wide.feature.id,
      })!, pending.trialState);
      const feature = featureByIdAt(trimmed, Y(1000), wide.feature.id)!;
      const store = verticesAt(trimmed, Y(1000));
      // 西経 90 度の角から西経 10 度の切り口へ向かう辺の、切り口の側だけが東へ動いた形。
      const vertices = referencedVertexIds(feature).map((id) => {
        const v = getVertex(store, id)!;
        return v.coordinate.lon === -10 && v.coordinate.lat === 0 ? { ...v, coordinate: { lon: span - 90, lat: 0 } } : v;
      });
      expect(vertices.filter(({ coordinate }) => coordinate.lon === span - 90 && coordinate.lat === 0).length).toBeGreaterThan(0);
      const followed = project([hist('A', [{ year, features: [feature], vertices }])]);
      const violations = longEdgeViolationsIntroduced(before, followed, { joinedRingAt: trim.joinedRingAt });
      expect(violations.map((v) => v.breaks)).toEqual(span < 180 ? [] : [RING_BREAK.LongEdge]);
    });
  });

  it('帯の中央を南北に取り除くと、両端はそれぞれ元の頂点を使う', () => {
    const old = band(-30, -50);
    const kept = face('B', box(-10, -55, 10, -20));
    const root = addKeeping(project([oneYear(old)]), kept, 'B');
    expectSettled(root, kept, old);
    const saved = reopen(root);
    expect(worldAreaDeg2(landAt(saved, 'A')!)).toBeCloseTo(340 * 20, 6);
    const remaining = featureByIdAt(saved, Y(1000), old.feature.id)!;
    const rings = remaining.kind === FEATURE_KIND.Leaf ? remaining.shape.rings : [];
    expect(rings).toHaveLength(2);
    expect(rings.map((ring) => ring.vertexIds)).toEqual(expect.arrayContaining([
      expect.arrayContaining(['A0', 'A1', 'A8', 'A9']),
      expect.arrayContaining(['A3', 'A4', 'A5', 'A6']),
    ]));
  });

  it('三角形の中心が東寄りでも、西側だけに元の途中の点が残れば西端を使う', () => {
    const old = face('A', [
      [-180, -70], [-170, -70], [-40, -70], [50, -70], [-180, -70],
      [-180, -90], [90, -90], [0, -90], [-90, -90], [-180, -90],
    ]);
    const kept = face('B', [[0, -60], [120, -80], [-120, -65]], 'south');
    const root = addKeeping(project([oneYear(old)]), kept, 'B');
    expectSettled(root, kept, old);
    expect(worldAreaDeg2(landAt(reopen(root), 'A')!)).toBeCloseTo((200 - 60) * 10 / 2, 6);
    const remaining = featureByIdAt(root, Y(1000), old.feature.id)!;
    expect(referencedVertexIds(remaining)).toEqual(expect.arrayContaining(['A0', 'A1']));
    expect(referencedVertexIds(remaining)).not.toContain(asVertexId('A4'));
  });

  it.each([
    ['西側を先に', [-79, -61], [45, 63]],
    ['東側を先に', [45, 63], [-79, -61]],
  ] as const)('続けて 2 回取り除いて両端がつながっても、削らない隣の面と境の頂点を共有したままにする: %s', (_, first, second) => {
    const old = face('A', [
      ...[-180, -100, -20, 60, 140, -180].map((lon) => [lon, -25] as const),
      ...[-180, 140, 60, -20, -100, -180].map((lon) => [lon, -45] as const),
    ]);
    const neighbour = (id: string, ids: readonly [string, string], [west, east]: readonly [number, number]) => {
      const north = [[`${id}2`, east, -15], [`${id}3`, west, -15]] as const;
      const own = old.points.filter(([v]) => ids.includes(v));
      const f = (year: number, top: number) => ({
        year, features: [leafOf(id, [...ids, `${id}2`, `${id}3`])], vertices: verts([...own, ...north.map(([v, lon]) => [v, lon, top] as const)]),
      });
      return hist(id, [f(1000, -15), f(1200, -10)]);
    };
    const start = project([oneYear(old), neighbour('W', ['A0', 'A1'], [-180, -100]), neighbour('E', ['A4', 'A5'], [140, -180])]);
    const shared = (root: DomainRoot, id: string, year: number): number => {
      const ids = (name: string) => referencedVertexIds(featureByIdAt(root, Y(year), asFeatureId(name))!);
      return ids(id).filter((v) => ids('A').includes(v)).length;
    };
    const root = [first, second].reduce((before, [west, east], i) => {
      const id = `B${String(i)}`;
      return addKeeping(before, face(id, box(west, -50, east, -20)), id);
    }, start);
    expect(issues(root)).toEqual([]);
    expect(worldAreaDeg2(landAt(reopen(root), 'A')!)).toBeCloseTo((360 - 36) * 20, 6);
    for (const year of [1000, 1200]) {
      for (const id of ['W', 'E']) {
        expect(shared(root, id, year), `${id} ${String(year)}`).toBe(2);
        expect(sameWorldLand(landAt(root, id, year)!, landAt(start, id, year)!)).toBe(true);
      }
    }
  });
});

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
  // 三角形の角が、一周の外周の辺から 1 目盛り未満だけ離れる。集合演算へ渡す写しを
  // 減らすと、丸めが変わって、穴が外周の切り込みになる。
  it('外周に 1 目盛り未満で接する三角形を残すと、削った面に穴が 1 本できる（B952）', () => {
    const kept = face('A', [[-76.8993861, -39.8867561], [-61.8993861, -39.8867531], [-67.4493861, -39.8867585]]);
    const added = face('B', [
      [176.1534934, -33.7148444], [110.581484, -42.70389], [20.3241354, -37.1328688],
      [-64.6413086, -29.4275725], [-89.1574635, -50.3459397],
    ], 'south');
    const root = addKeeping(project([oneYear(kept, 800)]), added, 'A');
    expectSettled(root, kept, added);
    expect(landAt(root, 'B')!.map(({ outer, holes }) => [outer.points.length, holes.map((hole) => hole.points.length)]))
      .toEqual([[7, [3]]]);
  });

  it.each([
    ['南極側の輪', face('A', [[0, -60], [120, -60], [-120, -60]], 'south'), box(10, -70, 20, -50)],
    ['西回りに頂点が並ぶ輪', face('A', [[0, 60], [-120, 60], [120, 60]], 'north'), box(10, 50, 20, 70)],
  ] as const)('%sを削っても、辺が長いとは読まない', (_, old, at) => {
    const added = face('B', at);
    expectSettled(addKeeping(project([oneYear(old)]), added, 'B'), added, old);
  });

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
    const [a, b] = ['A', 'B'].map((id) => referencedVertexIds(featureByIdAt(root, Y(1000), asFeatureId(id))!));
    expect(b!.filter((id) => a!.includes(id)).length).toBeGreaterThan(1);
    expect(looseVertices(root, 1000)).toEqual([]);
  });

  // 残した 1〜2 点の輪に角を入れると、半周以上の辺を割る点も入る。その点は、同じ境を持つほかの面の辺の途中にも乗る。
  it.each([
    ['1 点の円', [[110, 60]], [[80, 55], [-160, 55], [-40, 55]]],
    ['1 点の円と、高さの違う輪', [[110, 60]], [[80, 45], [-160, 54], [-40, 48]]],
    ['2 点の輪', [[110, 60], [-60, 60]], [[80, 55], [-160, 55], [-40, 55]]],
    ['1 点の円と 1 点の円', [[110, 60]], [[80, 55]]],
    ['1 点の円と 2 点の輪', [[110, 60]], [[80, 55], [-90, 50]]],
  ] as const)('%s を残して一周の面を足すと、割った点もまわりの面の全部が共有する', (_, points, ring) => {
    const [A, C, X] = [face('A', points, 'north'), face('C', box(-70, 30, -30, 60)), face('X', ring, 'north')];
    const before = project([oneYear(A), oneYear(C)]);
    const root = addKeepingAll(before, X, ['A', 'C']);
    const [a, c, x] = ['A', 'C', 'X'].map((id) => landAt(root, id)!);
    expect(sameWorldLand(a!, landOf(A))).toBe(true);
    expect(sameWorldLand(c!, landOf(C))).toBe(true);
    expect(sameWorldLand([...a!, ...c!, ...x!], [...landOf(A), ...landOf(C), ...landOf(X)])).toBe(true);
    expect(looseVertices(root, 1000).filter((at) => !looseVertices(before, 1000).includes(at))).toEqual([]);
    expect(issues(root)).toEqual([]);
  });

  it('辺に頂点を足して割った点は、同じ場所にある隣の角を使う', () => {
    const [A, N] = [face('A', [[0, 60], [-20, 60]], 'north'), face('N', box(175, 40, -175, 60))];
    const added = { id: asVertexId('added'), coordinate: { lon: 10, lat: 60 } };
    const [ring] = A.feature.shape.rings;
    const feature = withLeafShape(A.feature, createShape([withRingVertexIds(ring!, [asVertexId('A0'), asVertexId('A1'), added.id])]));
    const result = createLiveEditBinding(access(project([oneYear(A), oneYear(N)])), UI_COMMAND_LABEL.Edit).startProcess(
      createEditProposal(feature.id, Y(1000), {
        feature, vertices: [...verts(A.points), added],
        edgeInsert: { startVertexId: asVertexId('A1'), endVertexId: asVertexId('A0'), vertexId: added.id },
      }));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const after = featureByIdAt(result.state, Y(1000), asFeatureId('A'))!;
    expect(referencedVertexIds(after)).toEqual(['A0', 'A1', 'N3', 'added']);
  });

  it('同じ場所で割った点は、別の年に割っても同じ番号になる', () => {
    const [C, D, X] = [face('C', box(100, 30, 140, 70)), face('D', box(100, 30, 140, 70)), face('X', [[30, 50]], 'north')];
    const before = project([hist('C', [{ year: 1000, end: 1400, features: [C.feature], vertices: verts(C.points) }]), oneYear(D, 1400)]);
    const root = addKeepingAll(before, X, ['C', 'X']);
    const splitAt = (year: number): string[] => {
      const store = verticesAt(root, Y(year));
      return referencedVertexIds(featureByIdAt(root, Y(year), asFeatureId('X'))!).filter((id) => getVertex(store, id)!.coordinate.lon === -95);
    };
    expect(splitAt(1000)).toHaveLength(1);
    expect(splitAt(1400)).toEqual(splitAt(1000));
    expect(issues(root)).toEqual([]);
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

  // 先に重ねた面の、目盛りに丸めた境に沿って次の面を重ねると、共通部分は輪に書けない細い片になるが、差は書ける。
  it.each([
    ['南側・1 点', [[-80, 4]], 'south'],
    ['南側・3 点', [[-80, 4.3], [90, 4.3], [-175, 4.3]], 'south'],
    ['南側・1 点（別の緯度）', [[-80, 4.3]], 'south'],
  ] as const)('重ねた面に接する面を続けて重ねても、差が計算できれば確定する（%s）', (_, points, side) => {
    const triangles = [[[2.2, 0.7], [4.2, 7.7], [0.5, 3.8]], [[2.2, 0.7], [4.2, 7.7], [1.3, 7.1]], [[4.2, 7.7], [0.5, 3.8], [8.4, 3.3]]] as const;
    let root = project([oneYear(face('A', points, side))]);
    triangles.forEach((triangle, i) => {
      const added = face(`N${String(i)}`, triangle);
      root = addKeeping(root, added, `N${String(i)}`);
      expect(sameWorldLand(landAt(root, `N${String(i)}`)!, landOf(added))).toBe(true);
      expect(worldOverlapDeg2(landAt(root, 'A')!, landOf(added))).toBe(0);
    });
    expect(issues(root)).toEqual([]);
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

describe('1〜2 点で世界を一周する輪を残して削る', () => {
  // 角を入れると、半周以上の辺を割る点も入り、辺の端が変わる。
  it.each([
    ['1 点の輪', [[171, 43]]],
    ['2 点の輪', [[-100, 43], [100, 43]]],
  ] as const)('%s: 削った角が全部入る', (_name, ring) => {
    const old = face('P', ring, 'north');
    const root = project([hist('P', [{ year: 1000, features: [old.feature], vertices: verts(old.points) }])]);
    const after = addKeeping(root, face('N', [[-70, 14], [-35, 50], [6, 29], [60, 55], [70, 10]]), 'P');
    expect(looseVertices(after, 1000)).toEqual([]);
    expect(issues(after)).toEqual([]);
  });
});

describe('1〜2 点で世界を一周する輪の辺が、より新しい年に分かれている（B922）', () => {
  // より新しい年は、辺の途中に角が増えて 3 点以上になっている。同じ点は同じ頂点にする。
  const north = (year: number, at: readonly (readonly [number, number])[]) => {
    const points: Points = at.map(([lon, lat]) => [`p${String(lon)}/${String(lat)}`, lon, lat]);
    const feature = withLeafShape(leafOf('P', points.map(([v]) => v)),
      createShape([createTerritoryRing(asRingId('r-P'), points.map(([v]) => asVertexId(v)), undefined, 'north')]));
    return { year, features: [feature], vertices: verts(points) };
  };
  const notch = [[-50, 43], [-50, 64], [-20, 60], [-20, 43]] as const;
  it.each([
    ['2 点の輪が、同じ緯度の点で分かれている', [[-100, 43], [100, 43]], [[-100, 43], [35, 43], [100, 43]]],
    ['2 点の輪が、切り欠きで分かれている', [[-100, 43], [100, 43]], [[-100, 43], ...notch, [100, 43]]],
    ['1 点の輪が、切り欠きで分かれている', [[171, 43]], [...notch, [35, 43], [171, 43]]],
  ] as const)('%s: 削った角は、より新しい年の辺にも入る', (_name, older, newer) => {
    const root = project([hist('P', [north(1000, older), north(1350, newer)])]);
    const after = addKeeping(root, face('N', [[-70, 14], [-35, 50], [6, 29], [60, 55], [70, 10]]), 'P');
    expect(looseVertices(after, 1000)).toEqual([]);
    expect(looseVertices(after, 1350)).toEqual([]);
    expect(issues(after)).toEqual([]);
  });
});
