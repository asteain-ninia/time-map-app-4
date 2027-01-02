// 地図をクリックしたときに、現在描かれている地物が選ばれること（要件定義書の原則 9）を検査するための
// データ。所属変更（`map-pick-drawn.test.tsx`）と結合（`../merge/map-pick-drawn.test.tsx`）で
// 共用する。

import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { aggregate, fid, history, leafTile, type EntrySpec } from '../../domain/deletion/fixtures';
import { createLeafFeature, createLineFeature, createPointFeature, type Feature } from '../../domain/feature';
import { asRingId, asVertexId } from '../../domain/ids';
import type { FeatureHistory } from '../../domain/persistence/index';
import { createHoleRing, createShape, createTerritoryRing } from '../../domain/ring';
import { createVertex, type Vertex } from '../../domain/vertex';
import type { DomainRoot } from '../consistency-context';
import { buildEmptyProject } from '../file-ops/save-context';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

const own = (feature: Feature, vertices: readonly Vertex[] = [], more: readonly EntrySpec[] = []): FeatureHistory =>
  history(String(feature.id), [{ year: 0, features: [feature], vertices }, ...more]);
const tile = (id: string, x: number, parent?: string): FeatureHistory => {
  const t = leafTile(id, x, 0, 10, 10, parent);
  return own(t.feature, t.vertices);
};
const corners = (id: string, x0: number, y0: number, x1: number, y1: number): Vertex[] =>
  [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([lon, lat], i) =>
    createVertex(asVertexId(`v-${id}-${String(i)}`), createCoordinate(lon!, lat!)));

function domainTile(id: string, x: number, parent: string): FeatureHistory {
  const t = leafTile(id, x, 0, 10, 10, parent);
  if (t.feature.kind !== 'leaf') throw new Error('面情報ではない');
  const { attributes, color, shape } = t.feature;
  return own(createLeafFeature(t.feature.id, attributes, color, shape, { parentId: fid(parent), directDomain: true }), t.vertices);
}
/** 穴のある、集約地物でない国 W（80〜100 度。穴は 85〜95 度）。 */
function holedCountry(): FeatureHistory {
  const outer = corners('W', 80, 0, 100, 20);
  const hole = corners('W-hole', 85, 5, 95, 15);
  const shape = createShape([
    createTerritoryRing(asRingId('r-W'), outer.map((v) => v.id)),
    createHoleRing(asRingId('r-W-hole'), hole.map((v) => v.id), asRingId('r-W')),
  ]);
  return own(createLeafFeature(fid('W'), createBasicAttributes('穴の国', 0, 1), COLOR, shape), [...outer, ...hole]);
}
/** P の終わる年。 */
export const P_END = 1800;
/**
 * 国 A（州 P・離れた州 Q・「A 直轄領」D）、国 U（州 Z）、集約地物でない国 W（穴あり）、経度 180 度をまたぐ州 S だけの国 T、
 * 形を持ったまま離れた下位領域 C を持つ面情報 V。P の上に都市（点情報）、Q の上に街道（線情報）が重なる。どれも 0 年から。P だけ 1800 年に終わる。
 */
export function world(): DomainRoot {
  const p = leafTile('P', 0, 0, 10, 10, 'A');
  const town = createVertex(asVertexId('v-town'), createCoordinate(5, 5));
  const road = [createVertex(asVertexId('v-road-0'), createCoordinate(21, 5)), createVertex(asVertexId('v-road-1'), createCoordinate(29, 5))];
  return { ...buildEmptyProject(), histories: [
    own(aggregate('A')),
    history('P', [{ year: 0, end: P_END, features: [p.feature], vertices: p.vertices }]),
    tile('Q', 20, 'A'),
    domainTile('D', 40, 'A'),
    own(aggregate('U')),
    tile('Z', 60, 'U'),
    holedCountry(),
    own(aggregate('T')),
    tile('S', 175, 'T'),
    tile('V', 110),
    tile('C', 130, 'V'),
    own(createPointFeature(fid('town'), createBasicAttributes('都市', 0, 1), pointLineColorOf(COLOR), town.id), [town]),
    own(createLineFeature(fid('road'), createBasicAttributes('街道', 0, 1), pointLineColorOf(COLOR), road.map((v) => v.id)), road),
  ] };
}

/** 国の土地の中の点（州 P・Q・直轄領 D・州 Z・国 W・州 S）。点情報と線情報を避けた所。 */
export const AT = { P: [2, 2], Q: [22, 2], D: [45, 5], Z: [65, 5], W: [82, 2], S: [178, 5] } as const;
