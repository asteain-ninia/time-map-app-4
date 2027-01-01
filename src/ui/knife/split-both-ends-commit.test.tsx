// 幅の広い国の両端にかかる線（B552）と、国から半周より遠い位置から引き始めた線（B551）を、画面と同じ
// バインディングで確定する。プレビューに表示された断片と確定後の記録が同じ形状になること、両端で隣接する面情報が
// 切り口の頂点を共有することを確認する。
import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { createLeafFeature, referencedVertexIds, type LeafFeature } from '../../domain/feature';
import { createGeoParams } from '../../domain/geo/geo-params';
import { storedCoordinate } from '../../domain/geo/seam';
import type { GeoMultiPolygon } from '../../domain/geometry/types';
import { resolveLeafShape } from '../../domain/hierarchy/resolve-shape';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createClosedKnifeLine, createOpenKnifeLine, type KnifeLine } from '../../domain/knife/knife-line';
import { createInheritanceChoiceAt, toEditProposal } from '../../domain/knife/proposal';
import { inheritedPreview } from '../../domain/knife/split-inheritance';
import { checkSplittable, prepareSplit, largestPieceIndex, SPLIT_CHECK_STATUS } from '../../domain/knife/split-geometry';
import { detectUnsharedSeamInconsistencies } from '../../domain/persistence/consistency';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { createLiveKnifeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { calendar, hist, issues, leafOf, project, verts, Y } from '../fixtures-vanish-shape';
import { featuresAt, verticesAt } from '../live-lookup';
import { splitOnScreen } from '../../test-support/screen-proposals';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
const NEW = { attributes: createBasicAttributes('新しい地物', 0, 9999), color: COLOR };
const AT = Y(1000);
type Point = readonly [number, number];

/** -140〜140 度の国と、その東の辺・西の辺を共有する隣の国。 */
function world(): DomainRoot {
  const ids = ['w0', 'a0', 'b0', 'e0', 'e1', 'b1', 'a1', 'w1'];
  const country: LeafFeature = createLeafFeature(
    asFeatureId('国'), createBasicAttributes('国', 0, 9999), COLOR, createShape([createTerritoryRing(asRingId('国'), ids.map(asVertexId))]),
  );
  const west = [['w0', -140, 0], ['w1', -140, 20]] as const;
  const east = [['e0', 140, 0], ['e1', 140, 20]] as const;
  return project([
    hist('国', [{ year: 0, features: [country], vertices: verts([...west, ...east, ['a0', -50, 0], ['b0', 50, 0], ['b1', 50, 20], ['a1', -50, 20]]) }]),
    hist('東隣', [{ year: 0, features: [leafOf('東隣', ['e0', 'p0', 'p1', 'e1'])], vertices: verts([...east, ['p0', 170, 0], ['p1', 170, 20]]) }]),
    hist('西隣', [{ year: 0, features: [leafOf('西隣', ['q0', 'w0', 'w1', 'q1'])], vertices: verts([...west, ['q0', -170, 0], ['q1', -170, 20]]) }]),
  ]);
}

const leafAt = (root: DomainRoot, id: string): LeafFeature => featuresAt(root, AT).find((f) => f.id === asFeatureId(id)) as LeafFeature;
/** 周と、片・輪・頂点の並びによらない形。 */
const shapeOf = (mp: GeoMultiPolygon): string =>
  mp
    .map((poly) => poly.map((ring) => ring.map((c) => storedCoordinate(c)).map(({ lon, lat }) => `${lon},${lat}`).sort().join(' ')).join(' / '))
    .sort()
    .join(' | ');

function commit(knife: KnifeLine) {
  const root = world();
  const target = leafAt(root, '国');
  const store = verticesAt(root, AT);
  const preview = checkSplittable(target, store, knife);
  if (preview.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error(preview.reason);
  const result = prepareSplit(target, store, knife).result!;
  let n = 0;
  const ids = {
    nextFeatureId: () => asFeatureId(`f-${String((n += 1))}`),
    nextVertexId: () => asVertexId(`v-${String((n += 1))}`),
    nextRingId: () => asRingId(`r-${String((n += 1))}`),
  };
  const choice = createInheritanceChoiceAt(largestPieceIndex(result, createGeoParams(40075, 0)));
  const split = splitOnScreen(root, AT, { target, store: store.byId, result, choice, nonInherited: NEW, ids });
  const outcome = createLiveKnifeBinding({ getRoot: () => root, ...ids }).startProcess(toEditProposal(split, AT));
  if (outcome.status !== PROCESS_STATUS.Committed) throw new Error(outcome.status);
  return { after: outcome.state, rawCount: preview.pieces!.length, preview: inheritedPreview(result, choice.inheritIndex).map(({side}) => shapeOf(side.area)).sort() };
}

/** `id` の面が経度 `lon` の辺で引く頂点の緯度。どの頂点も、ほかの面情報と共有していること。 */
function sharedLats(root: DomainRoot, id: string, lon: number): readonly number[] {
  const others = new Set(featuresAt(root, AT).filter((f) => f.id !== asFeatureId(id)).flatMap(referencedVertexIds));
  const border = referencedVertexIds(leafAt(root, id))
    .map((v) => ({ v, at: verticesAt(root, AT).byId.get(v)!.coordinate }))
    .filter(({ at }) => at.lon === lon);
  expect(border.filter(({ v }) => !others.has(v))).toEqual([]);
  return border.map(({ at }) => at.lat).sort((a, b) => a - b);
}

const line = (points: readonly Point[]) => points.map(([lon, lat]) => createCoordinate(lon, lat));

describe('地図の上で見えているとおりの確定', () => {
  it.each<[string, KnifeLine, readonly number[], readonly number[], number]>([
    ['両端にかかる閉じた線', createClosedKnifeLine(line([[130, 5], [225, 5], [225, 15], [130, 15]])), [0, 5, 15, 20], [0, 5, 15, 20], 2],
    ['両端の角を切り落とす開いた線', createOpenKnifeLine(line([[130, -5], [130, 10], [230, 10], [230, -5]])), [0, 10, 20], [0, 10, 20], 3],
    ['半周より遠い所から打ち始めた線', createOpenKnifeLine(line([[-190, 40], [-100, 40], [0, 40], [90, 40], [225, 15], [225, -5]])), [0, 20], [0, 15.9259259, 20], 2],
  ])('%s', (_name, knife, eastLats, westLats, pieces) => {
    const { after, preview, rawCount } = commit(knife);
    expect(rawCount).toBe(pieces);
    const store = verticesAt(after, AT);
    const committed = (featuresAt(after, AT) as LeafFeature[])
      .filter((f) => f.id !== asFeatureId('東隣') && f.id !== asFeatureId('西隣'))
      .map((f) => shapeOf(resolveLeafShape(f.shape, store)!));
    expect(committed).toHaveLength(2);
    expect(committed.sort()).toEqual(preview);
    expect(sharedLats(after, '東隣', 140)).toEqual(eastLats);
    expect(sharedLats(after, '西隣', -140)).toEqual(westLats);
    expect(issues(after)).toEqual([]);
    expect(detectUnsharedSeamInconsistencies(after.histories, calendar)).toEqual([]);
  });
});
