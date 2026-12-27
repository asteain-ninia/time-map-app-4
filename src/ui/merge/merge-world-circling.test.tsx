// 世界を一周する輪郭を持つ面情報の結合（技術方針 §6.27）。画面と同じ組み立てと束ねで確定し、結果地物の土地が対象の土地の
// 和になること、境に残る元の頂点を使い回すこと、整合性の検査が何も言わないことを確かめる。
//
//   npx vitest run src/ui/merge/merge-world-circling.test.tsx

import { describe, expect, it } from 'vitest';

import { parentNone } from '../../domain/affiliation/decision';
import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { FEATURE_KIND, referencedVertexIds, withLeafShape, type LeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { PROPERTY_DECISION } from '../../domain/merge/decision';
import { MERGE_STATUS, toMergeEditProposal } from '../../domain/merge/index';
import { createHoleRing, createShape, createTerritoryRing, type PoleSide, type Ring } from '../../domain/ring';
import { createVertexStore, getVertex, type Vertex } from '../../domain/vertex';
import { resolveWorldArea } from '../../domain/world-ring/recorded-shape';
import { sameWorldLand } from '../../domain/world-ring/world-land';
import { worldAreaDeg2, type WorldArea } from '../../domain/world-ring/world-ring';

import { createLiveMergeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { F, Y, aggOf, hist, issues, leafOf, preSave, project, reopen, verts } from '../fixtures-vanish-shape';
import { featureByIdAt, featuresAt, verticesAt } from '../live-lookup';
import { mergeOnScreen } from '../../test-support/screen-proposals';

type LonLat = readonly [number, number];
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
function face(id: string, outer: RingSpec, hole?: RingSpec, opts: Parameters<typeof leafOf>[2] = {}): Face {
  const ids = (ring: RingSpec) => ring.at.map((p) => asVertexId(idOf(p)));
  const rings: Ring[] = [createTerritoryRing(asRingId(`r-${id}`), ids(outer), undefined, outer.side)];
  if (hole !== undefined) rings.push(createHoleRing(asRingId(`h-${id}`), ids(hole), asRingId(`r-${id}`), hole.side));
  return {
    feature: withLeafShape(leafOf(id, outer.at.map(idOf), opts), createShape(rings)),
    vertices: verts([...outer.at, ...(hole?.at ?? [])].map((p) => [idOf(p), p[0], p[1]] as const)),
  };
}
const circle = (lat: number, side: PoleSide): RingSpec => ({ at: [[0, lat], [120, lat], [-120, lat]], side });
const box = (west: number, south: number, east: number, north: number): RingSpec =>
  ({ at: [[west, south], [east, south], [east, north], [west, north]] });
/** 南極から北極まで届く、経度 `west`〜`east` の面。 */
const sector = (west: number, east: number): RingSpec =>
  ({ at: [[west, -90], [east, -90], [east, 0], [east, 90], [west, 90], [west, 0]] });
/** 経度 ±60 度に角を持つ緯度の円。 */
const circleWith = (lat: number, side: PoleSide): RingSpec => ({ at: [[-60, lat], [60, lat], [170, lat], [-170, lat]], side });
const landOf = (f: Face): WorldArea => resolveWorldArea(f.feature.shape, createVertexStore(f.vertices))!;
const oneYear = (f: Face) => hist(String(f.feature.id), [{ year: 1000, features: [f.feature], vertices: f.vertices }]);
const landAt = (root: DomainRoot, id: string, year = 1000): WorldArea | undefined => {
  const f = featureByIdAt(root, Y(year), F(id));
  return f?.kind === FEATURE_KIND.Leaf ? resolveWorldArea(f.shape, verticesAt(root, Y(year))) : undefined;
};

function mergeProposal(root: DomainRoot, targets: readonly string[], result: string) {
  let n = 0;
  const next = (prefix: string) => `${prefix}${String((n += 1))}`;
  const ids = {
    nextFeatureId: () => asFeatureId(result),
    nextVertexId: () => asVertexId(next('new-v')),
    nextRingId: () => asRingId(next('new-r')),
  };
  return { ids, built: mergeOnScreen(root, Y(1000), {
    features: featuresAt(root, Y(1000)),
    vertices: verticesAt(root, Y(1000)),
    targetIds: targets.map(F),
    parentDecision: parentNone,
    propertyDecision: {
      kind: PROPERTY_DECISION.New,
      properties: { attributes: createBasicAttributes('結果', 0, 9999), color: leafOf('z', ['x', 'y', 'w']).color },
    },
    ids,
  }) };
}
function merge(root: DomainRoot, targets: readonly string[], result = 'RES'): DomainRoot {
  const { ids, built } = mergeProposal(root, targets, result);
  if (built.status !== MERGE_STATUS.Proposal) throw new Error(JSON.stringify(built));
  const committed = createLiveMergeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId })
    .startProcess(toMergeEditProposal(built.proposal, Y(1000)));
  if (committed.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(committed).slice(0, 400));
  return committed.state;
}
const ringsOf = (root: DomainRoot, year = 1000) => {
  const f = featureByIdAt(root, Y(year), F('RES'));
  return f?.kind === FEATURE_KIND.Leaf ? f.shape.rings.map((r) => [r.kind, r.circlingSide]) : undefined;
};
const T = 'territory', H = 'hole', N = 'north', S = 'south', PLAIN = undefined;
const CAP = face('A', circle(60, N));

const CASES: readonly (readonly [string, readonly Face[], readonly (readonly [string, PoleSide | undefined])[]])[] = [
  ['一周の面と、辺を共有する普通の面', [CAP, face('B', box(0, 40, 120, 60))], [[T, N]]],
  ['一周の面と、辺の途中で接する普通の面', [CAP, face('B', box(10, 40, 20, 60))], [[T, N]]],
  ['一周の面と、経度 180 度をまたぐ普通の面', [CAP, face('B', box(170, 40, -170, 60))], [[T, N]]],
  ['一周の面と、離れた普通の面', [CAP, face('B', box(10, 0, 20, 10))], [[T, N], [T, PLAIN]]],
  ['南極側の一周の面と普通の面', [face('A', circle(-60, S)), face('B', box(0, -60, 120, -40))], [[T, S]]],
  ['西回りに頂点が並ぶ一周の面と普通の面', [face('A', { at: [[0, 60], [-120, 60], [120, 60]], side: N }), face('B', box(0, 40, 120, 60))], [[T, N]]],
  ['1 点の円と普通の面', [face('A', { at: [[30, 60]], side: N }), face('B', box(10, 40, 20, 60))], [[T, N]]],
  ['2 点の輪と普通の面', [face('A', { at: [[0, 60], [100, 60]], side: N }), face('B', box(170, 40, -170, 60))], [[T, N]]],
  ['極のすぐ近くの円と普通の面', [face('A', { at: [[30, 89.999999]], side: N }), face('B', box(10, 40, 20, 89.999999))], [[T, N]]],
  ['一周の面の普通の穴を埋める面', [face('A', circle(60, N), box(10, 70, 20, 80)), face('B', box(10, 70, 20, 80))], [[T, N]]],
  ['両岸のある一周の面と、極の側の面', [face('A', circle(40, N), circle(60, N)), face('B', circle(60, N))], [[T, N]]],
  ['北極側と南極側', [CAP, face('B', circle(-60, S))], [[T, N], [T, S]]],
  ['普通の面 3 枚で一周する', [face('A', box(-120, 0, 0, 10)), face('B', box(0, 0, 120, 10)), face('C', box(120, 0, -120, 10))], [[T, N], [H, N]]],
  ['普通の面 2 枚で一周する', [
    face('A', box(-120, 0, 0, 10)),
    face('B', { at: [[0, 0], [120, 0], [-120, 0], [-120, 10], [120, 10], [0, 10]] }),
  ], [[T, N], [H, N]]],
  ['赤道より北と南で世界の全部', [face('A', circle(0, N)), face('B', circle(0, S))], [[T, N]]],
  ['点の数の違う線で接する北と南', [face('A', { at: [[30, 60]], side: N }), face('B', circle(60, S))], [[T, N]]],
  ['両極の側と間の普通の面で、海が普通の穴 1 つだけになる', [
    face('A', circleWith(40, N)), face('B', circleWith(-40, S)), face('C', box(-60, -40, 60, 40)),
  ], [[T, N], [H, PLAIN]]],
  ['間の面 2 枚で、海が 2 つに分かれる', [
    face('A', circleWith(40, N)), face('B', circleWith(-40, S)), face('C', box(-60, -40, 60, 40)), face('D', box(170, -40, -170, 40)),
  ], [[T, N], [H, PLAIN], [H, PLAIN]]],
  ['海が 1 つの世界の全部と、その海を埋める面', [face('A', { at: [], side: N }, box(170, -10, -170, 10)), face('B', box(170, -10, -170, 10))], [[T, N]]],
  ['世界の全部の海の中の島', [face('A', { at: [], side: N }, box(0, 0, 40, 40)), face('B', box(10, 10, 20, 20))], [[T, N], [H, PLAIN], [T, PLAIN]]],
  ['両方の極まで届く普通の面 3 枚で世界の全部', [
    face('A', sector(-120, 0)), face('B', sector(0, 120)), face('C', sector(120, -120)),
  ], [[T, N]]],
  ['経度 180 度で分かれる、両方の極まで届く普通の面 3 枚で世界の全部', [
    face('A', sector(-180, -60)), face('B', sector(-60, 60)), face('C', sector(60, -180)),
  ], [[T, N]]],
  ['極まで届く普通の面 3 枚で極を囲む', [face('A', box(-120, 60, 0, 90)), face('B', box(0, 60, 120, 90)), face('C', box(120, 60, -120, 90))], [[T, N]]],
];

describe('世界を一周する輪郭の結合', () => {
  it.each(CASES)('%s: 結果は対象の土地の和で、境に残る元の頂点を使う', (_, faces, rings) => {
    const root = merge(project(faces.map(oneYear)), faces.map((f) => String(f.feature.id)));
    const land = landAt(root, 'RES')!;
    expect(sameWorldLand(land, faces.flatMap(landOf))).toBe(true);
    expect(worldAreaDeg2(land)).toBeCloseTo(faces.reduce((sum, f) => sum + worldAreaDeg2(landOf(f)), 0), 4);
    expect([...ringsOf(root)!].sort()).toEqual([...rings].sort());
    const store = verticesAt(root, Y(1000));
    for (const id of referencedVertexIds(featureByIdAt(root, Y(1000), F('RES'))!)) {
      const { lon, lat } = getVertex(store, id)!.coordinate;
      const original = faces.flatMap((f) => f.vertices).some((v) => v.coordinate.lon === lon && v.coordinate.lat === lat);
      expect(String(id).startsWith('v')).toBe(original);
    }
    expect(issues(root)).toEqual([]);
    expect(preSave(reopen(root))).toEqual([]);
  });

  it('結合した世界の全部の面を、さらに結合できる', () => {
    const faces = [face('A', circle(0, N)), face('B', circle(0, S), box(10, -20, 20, -10)), face('C', box(10, -20, 20, -10))];
    const first = merge(project(faces.map(oneYear)), ['A', 'B']);
    expect([...ringsOf(first)!]).toEqual([[T, N], [H, PLAIN]]);
    const again = merge(reopen(first), ['RES', 'C'], 'RES2');
    expect(landAt(again, 'RES2')).toEqual([{ outer: { kind: 'circling', points: [], poleSide: N }, holes: [] }]);
    expect(issues(again)).toEqual([]);
  });

  it('後の年にだけ世界の全部になり、その後も同じ輪の番号を使う', () => {
    const lake = box(10, -20, 20, -10);
    const [open, dry, wet] = [face('B', circle(-60, S)), face('B', circle(0, S)), face('B', circle(0, S), lake)];
    const root = merge(project([
      oneYear(face('A', circle(0, N))),
      hist('B', [
        { year: 1000, end: 1500, features: [open.feature], vertices: open.vertices },
        { year: 1500, end: 1800, features: [dry.feature], vertices: dry.vertices },
        { year: 1800, features: [wet.feature], vertices: wet.vertices },
      ]),
    ]), ['A', 'B']);
    expect([[...ringsOf(root, 1000)!].sort(), ringsOf(root, 1500), ringsOf(root, 1800)])
      .toEqual([[[T, N], [T, S]], [[T, N]], [[T, N], [H, PLAIN]]]);
    const outerAt = (year: number) => {
      const f = featureByIdAt(root, Y(year), F('RES'));
      return f?.kind === FEATURE_KIND.Leaf ? f.shape.rings[0]!.id : undefined;
    };
    expect(outerAt(1800)).toBe(outerAt(1500));
    expect(outerAt(1500)).not.toBe(outerAt(1000));
    expect(sameWorldLand(landAt(root, 'RES', 1800)!, [...landOf(face('A', circle(0, N))), ...landOf(wet)])).toBe(true);
    expect(issues(root)).toEqual([]);
    expect(preSave(reopen(root))).toEqual([]);
  });

  it('境の頂点を引く隣の面とは、結合の後も同じ頂点を共有する', () => {
    const next = face('N', box(0, 40, 120, 60));
    const root = merge(project([CAP, face('B', circle(-60, S)), next].map(oneYear)), ['A', 'B']);
    const cited = new Set(referencedVertexIds(featureByIdAt(root, Y(1000), F('RES'))!).map(String));
    expect([cited.has(idOf([0, 60])), cited.has(idOf([120, 60]))]).toEqual([true, true]);
    expect(sameWorldLand(landAt(root, 'N')!, landOf(next))).toBe(true);
    expect(issues(root)).toEqual([]);
  });

  it('後の年に形が変わる面と結合すると、その年の結果も、その年の土地の和になる', () => {
    const wide = face('A', circle(50, N));
    const b = face('B', box(10, 20, 20, 40));
    const root = merge(project([
      hist('A', [
        { year: 1000, end: 1500, features: [CAP.feature], vertices: CAP.vertices },
        { year: 1500, features: [wide.feature], vertices: wide.vertices },
      ]),
      oneYear(b),
    ]), ['A', 'B']);
    expect(sameWorldLand(landAt(root, 'RES', 1000)!, [...landOf(CAP), ...landOf(b)])).toBe(true);
    expect(sameWorldLand(landAt(root, 'RES', 1500)!, [...landOf(wide), ...landOf(b)])).toBe(true);
    expect(issues(root)).toEqual([]);
  });

  it('普通の面どうしの和が、後の年にだけ世界を一周する', () => {
    const a = face('A', box(-120, 0, 0, 10));
    const b = face('B', box(0, 0, 120, 10));
    const wide = face('B', { at: [[0, 0], [120, 0], [-120, 0], [-120, 10], [120, 10], [0, 10]] });
    const root = merge(project([
      oneYear(a),
      hist('B', [
        { year: 1000, end: 1500, features: [b.feature], vertices: b.vertices },
        { year: 1500, features: [wide.feature], vertices: wide.vertices },
      ]),
    ]), ['A', 'B']);
    expect(ringsOf(root, 1000)).toEqual([[T, PLAIN]]);
    expect(ringsOf(root, 1500)).toEqual([[T, N], [H, N]]);
    expect(sameWorldLand(landAt(root, 'RES', 1500)!, [...landOf(a), ...landOf(wide)])).toBe(true);
    expect(issues(root)).toEqual([]);
  });

  it('上位領域と普通の面を結合すると、普通の面は下位領域として続き、直轄領の一周する土地は変わらない', () => {
    const child = face('C', box(10, 70, 20, 80), undefined, { parent: 'P' });
    const domain = face('D', circle(60, N), box(10, 70, 20, 80), { parent: 'P', directDomain: true });
    const b = face('B', box(0, 40, 120, 60));
    const root = merge(project([
      hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
      oneYear(child), oneYear(domain), oneYear(b),
    ]), ['P', 'B']);
    expect(featureByIdAt(root, Y(1000), F('B'))?.parentId).toBe(F('RES'));
    for (const f of [child, domain, b]) expect(sameWorldLand(landAt(root, String(f.feature.id))!, landOf(f))).toBe(true);
    expect(issues(root)).toEqual([]);
  });

  it('上位領域どうしを結合すると、直轄領が一周する土地と普通の土地の和になる', () => {
    const child = face('C', box(10, 70, 20, 80), undefined, { parent: 'P' });
    const domain = face('D', circle(60, N), box(10, 70, 20, 80), { parent: 'P', directDomain: true });
    const b = face('B', box(0, 40, 120, 60), undefined, { parent: 'Q', directDomain: true });
    const other = face('E', box(0, 20, 120, 40), undefined, { parent: 'Q' });
    const root = merge(project([
      hist('Q', [{ year: 1000, features: [aggOf('Q')], vertices: [] }]),
      oneYear(other),
      hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
      oneYear(child), oneYear(domain), oneYear(b),
    ]), ['P', 'Q']);
    const domains = featuresAt(root, Y(1000)).filter((f) => f.kind === FEATURE_KIND.Leaf && f.directDomain === true);
    expect(domains).toHaveLength(1);
    expect(sameWorldLand(landAt(root, String(domains[0]!.id))!, [...landOf(domain), ...landOf(b)])).toBe(true);
    expect(sameWorldLand(landAt(root, 'C')!, landOf(child))).toBe(true);
    expect(issues(root)).toEqual([]);
  });
});
