// 世界を一周する輪を持つ地物の、地図に描く面（技術方針 §6.27）。集約地物は下位領域の和になる。
import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { aggregate } from '../deletion/fixtures';
import { buildDisplayDecisions, createDisplayShapeCache, resolveDisplayShapes } from '../display';
import { createLeafFeature, type Feature } from '../feature';
import { POINT_LOCATION } from '../geometry/predicates';
import { buildForest } from '../hierarchy/forest';
import { SHAPE_RESOLUTION_FAILURE } from '../hierarchy/resolve-shape';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing, type PoleSide } from '../ring';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { resolveFeatureWorldArea, wholeWorldOfFrame } from './feature-world-area';
import { locateInWorldArea, ordinaryRing, WHOLE_WORLD_RING, WORLD_RING_KIND, type WorldArea } from './world-ring';

type Points = readonly (readonly [number, number])[];
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
const CIRCLE_60: Points = [[0, 60], [120, 60], [-120, 60]];
const box = (west: number, south: number, east: number, north: number): Points =>
  [[west, south], [east, south], [east, north], [west, north]];
const { Inside, Outside } = POINT_LOCATION;

interface Face { readonly feature: Feature; readonly vertices: readonly Vertex[] }
function face(id: string, points: Points, side?: PoleSide, parent?: string): Face {
  const vertices = points.map(([lon, lat], i) => createVertex(asVertexId(`${id}${String(i)}`), { lon, lat }));
  const shape = createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id), undefined, side)]);
  return {
    vertices,
    feature: createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 1), COLOR, shape,
      parent === undefined ? {} : { parentId: asFeatureId(parent) }),
  };
}
const forestOf = (faces: readonly Face[], ...rest: Feature[]) => buildForest([...rest, ...faces.map((f) => f.feature)]);
const storeOf = (faces: readonly Face[]) => createVertexStore(faces.flatMap((f) => f.vertices));
const areaOf = (id: string, faces: readonly Face[], ...rest: Feature[]): WorldArea | undefined =>
  resolveFeatureWorldArea(forestOf(faces, ...rest), storeOf(faces), asFeatureId(id));
const locate = (area: WorldArea, lon: number, lat: number) => locateInWorldArea(createCoordinate(lon, lat), area);
const latsOf = (area: WorldArea): number[] => area[0]!.outer.points.map((p) => p.lat);

describe('一周の面を下に持つ集約地物の面', () => {
  it('一周の面と、それに接する普通の下位領域を足し、間の境は残らない', () => {
    const area = areaOf('N', [face('A', CIRCLE_60, 'north', 'N'), face('B', [[0, 60], [0, 40], [120, 40], [120, 60]], undefined, 'N')],
      aggregate('N'))!;
    expect(area).toHaveLength(1);
    expect(area[0]!.outer.kind).toBe(WORLD_RING_KIND.Circling);
    expect(area[0]!.holes).toEqual([]);
    expect([locate(area, 60, 60), locate(area, 60, 50), locate(area, -60, 50), locate(area, -60, 89)])
      .toEqual([Inside, Inside, Outside, Inside]);
  });

  it('離れた普通の下位領域と、下の下の地物も入る', () => {
    const faces = [face('A', CIRCLE_60, 'north', 'M'), face('B', box(170, 0, 190, 10), undefined, 'M'), face('C', box(0, 0, 10, 10), undefined, 'N')];
    const area = areaOf('N', faces, aggregate('M', 'N'), aggregate('N'))!;
    expect(area).toHaveLength(3);
    expect([locate(area, -175, 5), locate(area, 5, 5), locate(area, 20, 5), locate(area, 20, 70)]).toEqual([Inside, Inside, Outside, Inside]);
  });

  it('普通の下位領域が、並ぶと世界を一周するときも、海岸線は外側の円だけになる', () => {
    const around = [-180, -120, -60, 0, 60, 120].map((west, i) => face(`P${String(i)}`, box(west, 40, west + 60, 60), undefined, 'N'));
    const faces = [face('A', CIRCLE_60, 'north', 'N'), ...around];
    const area = areaOf('N', faces, aggregate('N'))!;
    expect(area).toHaveLength(1);
    expect(area[0]!.holes).toEqual([]);
    expect(new Set(latsOf(area))).toEqual(new Set([40]));
    // 普通の下位領域だけの輪を、別の集約地物を通して足しても同じになる。
    const nested = [faces[0]!, ...around.map((_, i) => face(`P${String(i)}`, box(-180 + i * 60, 40, -120 + i * 60, 60), undefined, 'M'))];
    const viaM = areaOf('N', nested, aggregate('M', 'N'), aggregate('N'))!;
    expect(new Set(latsOf(viaM))).toEqual(new Set([40]));
  });

  it('地図の上の端まで描いた普通の下位領域も足せる', () => {
    const edge: Points = [[0, 70], [90, 70], [180, 70], [180, 90], [90, 90], [0, 90]];
    const area = areaOf('N', [face('A', [[5, -60]], 'south', 'N'), face('B', edge, undefined, 'N')], aggregate('N'))!;
    expect(area).toHaveLength(2);
    expect([locate(area, 90, 80), locate(area, -90, 80), locate(area, -90, -80)]).toEqual([Inside, Outside, Inside]);
  });

  it('自分の形を持ったまま下位領域が付いた地物は、自分の形も足す', () => {
    const area = areaOf('A', [face('A', CIRCLE_60, 'north'), face('B', box(0, 0, 10, 10), undefined, 'A')])!;
    expect([locate(area, 5, 5), locate(area, 5, 80)]).toEqual([Inside, Inside]);
  });

  it('世界の全部が土地になる和は、点が 0 個の外周 1 つになる', () => {
    const halves = [face('A', [[0, 0]], 'north', 'N'), face('B', [[0, 0]], 'south', 'N')];
    expect(areaOf('N', halves, aggregate('N'))).toEqual([{ outer: WHOLE_WORLD_RING, holes: [] }]);
    const alone = [face('A', [], 'north', 'N'), face('B', box(0, 0, 10, 10), undefined, 'N')];
    expect(areaOf('N', alone, aggregate('N'))).toEqual([{ outer: WHOLE_WORLD_RING, holes: [] }]);
  });

  it('普通の面の和の外周が地図の四角と同じ広さなら、世界の全部に替える', () => {
    const at = (points: Points) => points.map(([lon, lat]) => createCoordinate(lon, lat));
    const frame = at([[-173, -90], [-53, -90], [67, -90], [187, -90], [187, 90], [67, 90], [-53, 90], [-173, 90]]);
    const [lake, island] = [at(box(0, 0, 30, 30)), at(box(10, 10, 20, 20))];
    expect(wholeWorldOfFrame([[island], [frame, lake]])).toEqual([
      { outer: ordinaryRing(island), holes: [] }, { outer: WHOLE_WORLD_RING, holes: [ordinaryRing(lake)] },
    ]);
    // 四角の片が先頭にあっても替える。
    expect(wholeWorldOfFrame([[frame, lake], [island]])).toEqual([
      { outer: WHOLE_WORLD_RING, holes: [ordinaryRing(lake)] }, { outer: ordinaryRing(island), holes: [] },
    ]);
    expect(wholeWorldOfFrame([[at(box(-180, -90, 179, 90))]])).toBeUndefined();
    expect(wholeWorldOfFrame([])).toBeUndefined();
  });

  it('読めない輪は、求めない', () => {
    expect(areaOf('A', [face('A', box(0, 0, 10, 10), 'north')])).toBeUndefined();
  });
});

describe('表示の形への組み込み', () => {
  const shown = (faces: readonly Face[], rest: readonly Feature[], cache = createDisplayShapeCache()) => {
    const forest = forestOf(faces, ...rest);
    const decisions = buildDisplayDecisions({ forest, globalThreshold: 0 });
    const store = storeOf(faces);
    return { cached: resolveDisplayShapes(forest, store, decisions, cache), plain: resolveDisplayShapes(forest, store, decisions) };
  };

  it('一周の面は world を持ち、shape は極までの範囲になる。普通の面は world を持たない', () => {
    const { cached, plain } = shown([face('A', CIRCLE_60, 'north'), face('B', box(0, 0, 10, 10))], []);
    expect(cached).toEqual(plain);
    expect(cached.failures).toEqual([]);
    const [a, b] = cached.shapes;
    expect(Math.max(...a!.shape.flat(2).map((p) => p.lat))).toBe(90);
    expect(a!.world).toBeDefined();
    expect('world' in b!).toBe(false);
  });

  it('変わらない面は、同じ参照を返す', () => {
    const cache = createDisplayShapeCache();
    const faces = [face('A', CIRCLE_60, 'north', 'N'), face('B', box(0, 0, 10, 10), undefined, 'N')];
    const rest = [aggregate('N')];
    const forest = forestOf(faces, ...rest);
    const first = resolveDisplayShapes(forest, storeOf(faces), buildDisplayDecisions({ forest, globalThreshold: 0 }), cache).shapes[0]!;
    const again = resolveDisplayShapes(buildForest([...forest.byId.values()]), storeOf(faces), buildDisplayDecisions({ forest, globalThreshold: 0 }), cache).shapes[0]!;
    expect(again.world).toBe(first.world);
    expect(again.shape).toBe(first.shape);
  });

  it('求められない面は、断りの理由つきで描く対象から外す', () => {
    const { cached } = shown([face('A', box(0, 0, 10, 10), 'north')], []);
    expect(cached.shapes).toEqual([]);
    expect(cached.failures.map((f) => f.reason.kind)).toEqual([SHAPE_RESOLUTION_FAILURE.WorldCircling]);
  });
});
