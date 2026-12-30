// 記録された世界を一周する輪（技術方針 §6.27）の面積と内外の値、平面の多角形を前提にする計算がこの輪を
// 拒否すること、輪を作り直す処理が極の側を保つこと。
import { describe, expect, it } from 'vitest';

import { parentExisting } from '../affiliation/decision';
import { MSG_AFFILIATION_WORLD_CIRCLING } from '../affiliation/messages';
import { buildAffiliationProposal } from '../affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { aggregate, history } from '../deletion/fixtures';
import { checkDrillable, DRILL_REJECT } from '../drill/drill-geometry';
import { deleteLeafVertex } from '../editing/edit-ops';
import { createLeafFeature, FEATURE_KIND, withLeafShape, type LeafFeature } from '../feature';
import { createGeoParams } from '../geo/geo-params';
import { buildForest } from '../hierarchy/forest';
import { leafShapePieces, resolveFeatureArea, resolveLeafShape, resolveShapePieces, SHAPE_RESOLUTION_FAILURE } from '../hierarchy/resolve-shape';
import { validateHierarchy } from '../hierarchy/validate';
import { createIdGeneratorState } from '../id-generator';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { KNIFE_LINE_KIND } from '../knife/knife-line';
import { checkSplittable, executeSplit, SPLIT_REJECT } from '../knife/split-geometry';
import { walkMergedLand } from '../merge/result-series';
import { checkConsistency } from '../persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import { isPointInSolidFill } from '../ring-edit/auto-mode';
import { RING_ADD_MODE } from '../ring-edit/auto-mode';
import { addRing } from '../ring-edit/commands';
import { createHoleRing, createShape, createTerritoryRing, type PoleSide } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { worldAreaDeg2 } from './world-ring';
import { circlingRingFlaws, resolveWorldArea, shapeAreaKm2 } from './recorded-shape';
import { worldOverlapDeg2 } from './world-land';

type Points = readonly (readonly [number, number])[];
const GEO = createGeoParams(40_000, 0.003);
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
const CIRCLE_60: Points = [[0, 60], [120, 60], [-120, 60]];
const box = (west: number, south: number, east: number, north: number): Points =>
  [[west, south], [east, south], [east, north], [west, north]];

function face(id: string, outer: Points, side?: PoleSide, hole?: { readonly points: Points; readonly side?: PoleSide }, parent?: string) {
  const make = (prefix: string, points: Points): Vertex[] =>
    points.map(([lon, lat], i) => createVertex(asVertexId(`${prefix}${String(i)}`), { lon, lat }));
  const outerVertices = make(`${id}-o`, outer);
  const holeVertices = hole === undefined ? [] : make(`${id}-h`, hole.points);
  const rings = [
    createTerritoryRing(asRingId(`${id}-outer`), outerVertices.map((v) => v.id), undefined, side),
    ...(hole === undefined ? [] : [createHoleRing(asRingId(`${id}-hole`), holeVertices.map((v) => v.id), asRingId(`${id}-outer`), hole.side)]),
  ];
  const vertices = [...outerVertices, ...holeVertices];
  const feature = createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 1), COLOR, createShape(rings),
    parent === undefined ? {} : { parentId: asFeatureId(parent) });
  return { feature, vertices, store: createVertexStore(vertices) };
}
type Face = ReturnType<typeof face>;
const areaOf = ({ feature, vertices }: Face): number => {
  const byId = new Map(vertices.map((v) => [v.id, v.coordinate]));
  return shapeAreaKm2(feature.shape, (id) => byId.get(id), GEO);
};
const storeOf = (...faces: Face[]) => createVertexStore(faces.flatMap((f) => f.vertices));
const idPorts = () => {
  let n = 0;
  return { nextVertexId: () => asVertexId(`nv${String((n += 1))}`), nextRingId: () => asRingId(`nr${String((n += 1))}`) };
};

describe('面積', () => {
  it('北緯 60 度の円は、1 点で書いても 3 点で書いても同じ広さになる', () => {
    // 惑星の全面積の (1 − sin 60°) / 2 に近い値（扁平率 0.003 のぶんだけ違う）。
    expect(areaOf(face('A', [[30, 60]], 'north'))).toBeCloseTo(34_269_101, -1);
    expect(areaOf(face('A', CIRCLE_60, 'north'))).toBeCloseTo(34_269_101, -1);
  });

  it('側が逆なら残りの全部で、一周の穴は引く', () => {
    const north = areaOf(face('A', CIRCLE_60, 'north'));
    const south = areaOf(face('A', CIRCLE_60, 'south'));
    const world = areaOf(face('A', [[0, 0]], 'north')) * 2;
    expect((north + south) / world).toBeCloseTo(1, 9);
    const ringed = areaOf(face('A', [[0, 0]], 'north', { points: CIRCLE_60, side: 'north' }));
    expect(ringed).toBeCloseTo(world / 2 - north, 3);
  });

  it('点が 0 個の外周は世界の全部で、頂点の引けない輪は 0', () => {
    const world = areaOf(face('A', [[0, 0]], 'north')) * 2;
    expect(areaOf(face('A', [], 'north'))).toBeCloseTo(world, 0);
    const lost = face('A', [[0, 60]], 'north');
    expect(shapeAreaKm2(lost.feature.shape, () => undefined, GEO)).toBe(0);
  });

  it('一周と記録してあるのに一周しない輪は 0', () => {
    expect(areaOf(face('A', box(0, 0, 10, 10), 'north'))).toBe(0);
  });
});

describe('内外', () => {
  const inside = (f: Face, lon: number, lat: number): boolean => isPointInSolidFill(f.feature.shape, f.store, { lon, lat });

  it('極の側だけが内側になる', () => {
    const north = face('A', CIRCLE_60, 'north');
    expect([inside(north, 30, 80), inside(north, -179, 61), inside(north, 30, 90), inside(north, 30, 50)]).toEqual([true, true, true, false]);
    const south = face('A', CIRCLE_60, 'south');
    expect([inside(south, 30, 80), inside(south, 30, 50)]).toEqual([false, true]);
    expect(inside(face('A', [[30, 60]], 'north'), -100, 70)).toBe(true);
  });

  it('一周の穴の中は外側になる', () => {
    const ringed = face('A', [[0, 10]], 'north', { points: [[0, 50]], side: 'north' });
    expect([inside(ringed, 100, 30), inside(ringed, 100, 70), inside(ringed, 100, 0)]).toEqual([true, false, false]);
  });
});

describe('輪の傷', () => {
  const flaws = (points: Points, side: PoleSide = 'north') => {
    const { feature, vertices } = face('A', points, side);
    return circlingRingFlaws(feature.shape.rings[0]!, vertices.map((v) => v.coordinate));
  };

  it('正しい一周の輪には無く、一周しない輪は undefined', () => {
    for (const points of [[[30, 60]], CIRCLE_60] as Points[]) {
      expect(flaws(points)).toEqual({ zeroLength: 0, collinear: 0, crossings: 0 });
    }
    expect(flaws(box(0, 0, 10, 10))).toBeUndefined();
  });

  it('自分の周の中の交差と、隣の周との交差を数える', () => {
    expect(flaws([[0, 60], [60, 50], [30, 50], [50, 60], [120, 60], [-120, 60]])!.crossings).toBeGreaterThan(0);
    // 東へ 1 周を越えて伸びた岬が、次の周の海岸線とだけ交わる。1 周分の海岸線は自分と交わらない。
    expect(flaws([[0, 60], [20, 40], [120, 60], [-120, 60], [-60, 50], [25, 50], [-60, 55]])!.crossings).toBeGreaterThan(0);
  });

  it('続いた同じ点を数える', () => {
    expect(flaws([[0, 60], [0, 60], [120, 60], [-120, 60]])!.zeroLength).toBe(1);
  });
});

describe('土地の重なり', () => {
  const overlap = (a: Face, b: Face) =>
    worldOverlapDeg2(resolveWorldArea(a.feature.shape, a.store)!, resolveWorldArea(b.feature.shape, b.store)!);
  const north = face('A', CIRCLE_60, 'north');

  it('重なった広さを返し、接するだけなら 0', () => {
    expect(overlap(north, face('B', box(10, 50, 20, 70)))).toBeCloseTo(100, 6);
    expect(overlap(north, face('B', box(10, 50, 20, 60)))).toBe(0);
    expect(overlap(north, face('B', CIRCLE_60, 'south'))).toBe(0);
  });
});

describe('まだ計算できない所は断る', () => {
  const north = face('A', CIRCLE_60, 'north');
  const south = face('B', box(10, 40, 20, 50));

  it('平らな多角形へは直さず、理由を分けて返す', () => {
    expect(resolveLeafShape(north.feature.shape, north.store)).toBeUndefined();
    expect(resolveShapePieces(leafShapePieces(north.feature.shape)!, north.store)).toBeUndefined();
    expect(resolveShapePieces(leafShapePieces(south.feature.shape)!, south.store)).toHaveLength(1);
    const parent = aggregate('N');
    const child = (f: Face) => face(String(f.feature.id), f === north ? CIRCLE_60 : box(10, 40, 20, 50), f === north ? 'north' : undefined, undefined, 'N');
    const children = [child(north), child(south)];
    const forest = buildForest([parent, ...children.map((c) => c.feature)]);
    for (const id of ['A', 'N']) {
      const got = resolveFeatureArea(forest, storeOf(...children), asFeatureId(id));
      expect(got.status === 'failed' && got.reason.kind).toBe(SHAPE_RESOLUTION_FAILURE.WorldCircling);
    }
  });

  it('一周の下位領域を持つ記録を、形の壊れとは報告しない', () => {
    const [a, b] = [face('A', CIRCLE_60, 'north', undefined, 'N'), face('B', box(10, 40, 20, 50), undefined, undefined, 'N')];
    const report = checkConsistency({
      histories: [
        history('N', [{ year: 0, features: [aggregate('N')], vertices: [] }]),
        history('A', [{ year: 0, features: [a.feature], vertices: a.vertices }]),
        history('B', [{ year: 0, features: [b.feature], vertices: b.vertices }]),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    }, CAL);
    expect(report.inconsistencies).toEqual([]);
    const hierarchy = validateHierarchy([aggregate('N'), a.feature, b.feature], { vertexStore: storeOf(a, b) });
    expect(hierarchy.violations).toEqual([]);
  });

  it('分割は、極へ向かう経線の決まらない輪があるときだけ断る', () => {
    const line = { kind: KNIFE_LINE_KIND.Closed, points: box(0, 70, 10, 80).map(([lon, lat]) => ({ lon, lat })) };
    expect(checkSplittable(north.feature, north.store, line).status).toBe('splittable');
    const isle = face('C', [[10, 90], [20, 90], [20, -90], [10, -90]]);
    const unreadable = withLeafShape(north.feature, createShape([...north.feature.shape.rings, ...isle.feature.shape.rings]));
    const store = storeOf(north, isle);
    const split = checkSplittable(unreadable, store, line);
    expect('reason' in split && split.reason).toBe(SPLIT_REJECT.WorldCircling);
    expect(executeSplit(unreadable, store, line)).toBeUndefined();
  });

  it('穴あけは、極へ向かう経線の決まらない輪があるときだけ断る', () => {
    const region = box(0, 70, 10, 80).map(([lon, lat]) => ({ lon, lat }));
    expect(checkDrillable(north.feature, north.store, region).status).toBe('drillable-circling');
    const isle = face('C', [[10, 90], [20, 90], [20, -90], [10, -90]]);
    const unreadable = withLeafShape(north.feature, createShape([...north.feature.shape.rings, ...isle.feature.shape.rings]));
    const drill = checkDrillable(unreadable, storeOf(north, isle), region);
    expect('reason' in drill && drill.reason).toBe(DRILL_REJECT.WorldCircling);
  });

  const affiliate = (child: Face, parent: Face) =>
    buildAffiliationProposal([child.feature, parent.feature], child.feature.id, parentExisting(parent.feature.id), {
      idState: createIdGeneratorState(0, 0), now: () => 1, vertexStore: storeOf(child, parent),
    });

  it('所属変更は、極へ向かう経線の決まらない下位領域のときだけ断る', () => {
    const unreadable = affiliate(face('B', [[10, 90], [20, 90], [20, -90], [10, -90]]), north);
    expect(unreadable.status === 'rejected' && unreadable.message).toBe(MSG_AFFILIATION_WORLD_CIRCLING);
    for (const [child, parent, land] of [
      [south, north, 360 * 30], [north, south, 100],
      [face('B', box(10, 70, 20, 80)), north, 360 * 30 - 100],
      [face('B', [[30, 75]], 'north'), north, 360 * 15],
    ] as const) {
      const built = affiliate(child, parent);
      if (built.status === 'rejected') throw new Error(built.message);
      const domain = built.proposal.nextFeatures.find((f): f is LeafFeature => f.kind === FEATURE_KIND.Leaf && f.directDomain === true)!;
      const store = createVertexStore([...storeOf(child, parent).byId.values(), ...built.proposal.newVertices]);
      expect(worldAreaDeg2(resolveWorldArea(domain.shape, store)!)).toBeCloseTo(land, 6);
    }
  });
});

describe('輪を作り直しても、極の側を保つ', () => {
  it('頂点の削除は、一周の輪からも、同じ地物の普通の穴からもできる', () => {
    const withLake = face('A', CIRCLE_60, 'north', { points: box(0, 70, 10, 80) });
    const countsAfter = (ring: string, vertex: string) => {
      const cut = deleteLeafVertex(withLake.feature, asRingId(ring), asVertexId(vertex));
      return (cut?.kind === 'feature' ? cut.feature as LeafFeature : undefined)?.shape.rings.map((r) => [r.vertexIds.length, r.circlingSide]);
    };
    expect(countsAfter('A-outer', 'A-o0')).toEqual([[2, 'north'], [4, undefined]]);
    expect(countsAfter('A-hole', 'A-h0')).toEqual([[3, 'north'], [3, undefined]]);
  });

  it('結果地物の輪の番号の付け替え', () => {
    const ringed = face('A', [[0, 10]], 'north', { points: [[0, 50]], side: 'north' });
    const walked = walkMergedLand({
      times: [timePointYear(0)],
      landsAt: () => [{ featureId: ringed.feature.id, leaves: [{ feature: ringed.feature, store: ringed.store }], childOnly: [] }],
      reusable: () => () => true,
      ids: idPorts,
    });
    const rings = walked.kind === 'ok' ? walked.steps[0]?.land?.shape.rings : undefined;
    expect(rings?.map((r) => [String(r.id), r.kind, r.circlingSide])).toEqual([['nr1', 'territory', 'north'], ['nr2', 'hole', 'north']]);
  });

  it('穴を追加するとき、極の側の点を一周の輪の中と読む', () => {
    const north = face('A', CIRCLE_60, 'north');
    const added = addRing(north.feature, RING_ADD_MODE.Hole, box(0, 70, 10, 80).map(([lon, lat]) => ({ lon, lat })), north.store, idPorts());
    expect(added.status).toBe('ok');
    const outside = addRing(north.feature, RING_ADD_MODE.Hole, box(0, 20, 10, 30).map(([lon, lat]) => ({ lon, lat })), north.store, idPorts());
    expect(outside.status).toBe('rejected');
  });
});

describe('resolveWorldArea が、続けて読む同じ土地に同じ面を返す', () => {
  const read = (f: Face) => resolveWorldArea(f.feature.shape, f.store);
  /** 頂点の体も輪も作り直した、同じ土地。 */
  const cap = (lat: number, side: PoleSide = 'north', id = 'A') =>
    face(id, [[0, lat], [120, lat], [-120, lat]], side, { points: box(0, 80, 10, 85) });

  it('番号が違っても、輪の種類・並び・座標が全部同じなら同じ面を返す', () => {
    expect(read(cap(60, 'north', 'B'))).toBe(read(cap(60)));
  });

  it('座標・始点・極の側・穴のどれかが違えば別の面を返す', () => {
    const base = read(cap(60));
    const others = [
      cap(60.0000001),
      face('A', [[120, 60], [-120, 60], [0, 60]], 'north', { points: box(0, 80, 10, 85) }),
      face('A', CIRCLE_60, 'north', { points: box(0, 80, 10, 84) }),
      face('A', CIRCLE_60, 'north'),
      face('A', CIRCLE_60, 'south'),
    ];
    for (const other of others) {
      const area = read(other);
      expect(area).not.toBe(base);
      expect(area).not.toEqual(base);
    }
    expect(read(face('A', CIRCLE_60, 'south'))).not.toEqual(read(face('A', CIRCLE_60, 'north')));
  });

  it('覚えるのは最近の 8 面だけ', () => {
    const first = read(cap(60));
    for (let i = 1; i <= 7; i += 1) read(cap(60 + i));
    expect(read(cap(60))).toBe(first);
    for (let i = 1; i <= 8; i += 1) read(cap(50 + i));
    expect(read(cap(60))).not.toBe(first);
  });
});
