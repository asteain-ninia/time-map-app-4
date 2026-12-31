// 直轄領の単体テストで共通に使う、面・記録・採番と、本体に頼らない面積の計算。

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature, type LeafFeature } from '../feature';
import { wrapLonDeg } from '../geo/index';
import type { GeoRing } from '../geometry/index';
import { asFeatureId, asRingId, asVertexId, type FeatureId, type ShapeToolIdPorts } from '../ids';
import { projectOf, singleAnchorHistory } from '../persistence/fixtures';
import type { DomainProject } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

const COLOR = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

export interface BuiltLeaf {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

/**
 * 連続の座標で書いた外周 1 本の末端。頂点の番号は `<id>-<firstIndex>` から並べる。経度は畳んで
 * 保存する（`keepPlus180` なら 180 はそのまま）。
 */
export function outerRingLeaf(
  id: string,
  ring: GeoRing,
  opts: { readonly parentId?: FeatureId | undefined; readonly keepPlus180?: boolean; readonly firstIndex?: number } = {},
): BuiltLeaf {
  const vertices = ring.map((p, i) =>
    createVertex(
      asVertexId(`${id}-${i + (opts.firstIndex ?? 0)}`),
      createCoordinate(opts.keepPlus180 === true && p.lon === 180 ? 180 : wrapLonDeg(p.lon), p.lat),
    ),
  );
  return {
    vertices,
    feature: createLeafFeature(
      asFeatureId(id),
      createBasicAttributes(id, 0, 0),
      COLOR,
      createShape([createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id))]),
      opts.parentId === undefined ? {} : { parentId: opts.parentId },
    ),
  };
}

/** 輪ごとに 1 つの外周を持つ、最上位の末端（離れた土地）。経度は畳んで保存する。 */
export function leafOfOuterRings(id: string, rings: readonly GeoRing[]): BuiltLeaf {
  const outers = rings.map((ring, r) => outerRingLeaf(`${id}-${String(r)}`, ring));
  return {
    vertices: outers.flatMap((o) => o.vertices),
    feature: createLeafFeature(
      asFeatureId(id),
      createBasicAttributes(id, 0, 0),
      COLOR,
      createShape(outers.flatMap((o) => o.feature.shape.rings)),
    ),
  };
}

/** 西・南・東・北の端を渡した矩形の輪（経度は畳まない）。 */
export function box(w: number, s: number, e: number, n: number): GeoRing {
  return [createCoordinate(w, s), createCoordinate(e, s), createCoordinate(e, n), createCoordinate(w, n)];
}

/** 面ごとに、0 年からの歴史の錨 1 本を持つ書類。 */
export const projectOfLeaves = (...leaves: readonly BuiltLeaf[]): DomainProject =>
  projectOf(leaves.map((l) => singleAnchorHistory(l.feature.id, [l.feature], createVertexStore(l.vertices))));

/** 1 つの連番で `<prefix>1`・`<prefix>r2` のように振る採番の口。 */
export function sequentialIdPorts(prefix = 'n'): ShapeToolIdPorts {
  let n = 0;
  return {
    nextVertexId: () => asVertexId(`${prefix}${(n += 1)}`),
    nextRingId: () => asRingId(`${prefix}r${(n += 1)}`),
    nextFeatureId: () => asFeatureId(`${prefix}f${(n += 1)}`),
  };
}

/** 輪の面積（連続の経度・緯度の平面で測る）。 */
export function shoelace(ring: GeoRing): number {
  let sum = 0;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    sum += a.lon * b.lat - b.lon * a.lat;
  });
  return Math.abs(sum) / 2;
}

/** 外周を足して穴を引いた面積。 */
export function netArea(mp: readonly (readonly GeoRing[])[]): number {
  let total = 0;
  for (const poly of mp) poly.forEach((ring, i) => (total += i === 0 ? shoelace(ring) : -shoelace(ring)));
  return total;
}
