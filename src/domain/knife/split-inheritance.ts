// 分けた片のうち引き継がない土地を、確定時とプレビューで共通の 1 つの地物の形にまとめる。

import { countLongEdgesInMultiPolygon, restoreDroppedPoints } from '../geo/long-edge';
import { cellRingSignedAreaX2 } from '../geo/planar-area';
import { checkMultiPolygonInvariants, isOk, union, type GeoMultiPolygon } from '../geometry/index';
import { toCellCoordinates } from '../geometry/quantize';
import { arrangeIslands, largestFirst } from './islands';
import type { SplitResult, SplitSide } from './split-geometry';
import { flatOneTurn } from './split-world';
import { joinPartitionedWorldArea } from '../world-ring/world-area-ops';
import { isCalculable } from '../world-ring/world-land';

type Boundary = Map<string, number>;

interface LandReading {
  readonly area2: bigint;
  readonly edges: Boundary;
  readonly edgeCount: number;
}

/** 外周は反時計回り、穴は時計回りとして、格子上の有向辺と面積を数える。 */
function readLand(area: GeoMultiPolygon): LandReading {
  let area2 = 0n;
  let edgeCount = 0;
  const edges: Boundary = new Map();
  for (const poly of area) {
    poly.forEach((ring, ringIndex) => {
      const cells = toCellCoordinates(ring);
      const signed = cellRingSignedAreaX2(cells);
      const direction = (ringIndex === 0) === (signed > 0n) ? 1 : -1;
      area2 += BigInt(direction) * signed;
      const keys = cells.map(({ lon, lat }) => `${lon},${lat}`);
      keys.forEach((a, i) => {
        const b = keys[(i + 1) % keys.length]!;
        if (a === b) return;
        edgeCount += 1;
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        const n = (edges.get(key) ?? 0) + (a < b ? direction : -direction);
        if (n === 0) edges.delete(key);
        else edges.set(key, n);
      });
    });
  }
  return { area2, edges, edgeCount };
}

/** 内部の境だけが消え、周囲の辺・切り口・穴と面積が格子上で同一か。 */
function sameLand(before: LandReading, after: LandReading): boolean {
  return before.area2 === after.area2 && after.edgeCount === after.edges.size &&
    before.edges.size === after.edges.size &&
    [...before.edges].every(([edge, direction]) => Math.abs(direction) === 1 && after.edges.get(edge) === direction);
}

/** 同じ周の境界頂点を戻し、片どうしの内部の境界だけを消す。丸めによる土地の増減は許さない。 */
function groupRemainder(sides: readonly SplitSide[], result: SplitResult): SplitSide | undefined {
  if (sides.some((side) => side.world !== undefined)) {
    if (sides.some((side) => side.world === undefined)) return undefined;
    const joined = joinPartitionedWorldArea(sides.flatMap(side => side.world!));
    if (!joined.ok || !isCalculable(joined.area)) return undefined;
    const world = largestFirst(joined.area, piece => ({ area: [], world: [piece] }));
    const points = result.pieces.flatMap(side => side.area.flat(2));
    const west = points.reduce((min, p) => Math.min(min, p.lon), Infinity);
    const east = points.reduce((max, p) => Math.max(max, p.lon), -Infinity);
    return { world, area: flatOneTurn(world, (west + east) / 2) };
  }
  const raw = sides.flatMap(({ area }) => area);
  const points = raw.flat(2);
  const restore = (area: GeoMultiPolygon): GeoMultiPolygon => restoreDroppedPoints(area, points, { sameTurn: true });
  const aligned = restore(raw);
  const expected = readLand(aligned);
  // 辺を共有しない土地は、和集合を取って細い土地や一直線上の頂点を落とす必要もない。
  let merged: GeoMultiPolygon = aligned;
  if (expected.edges.size !== expected.edgeCount) {
    merged = [];
    for (const side of sides) {
      const joined = union(merged, side.area);
      if (!isOk(joined)) return undefined;
      merged = joined.result;
    }
    merged = restore(merged);
  }
  if (merged.length === 0 || !sameLand(expected, readLand(merged)) ||
      countLongEdgesInMultiPolygon(merged) > 0 || checkMultiPolygonInvariants(merged).length > 0) return undefined;
  return { area: largestFirst(merged, (poly) => ({ area: [poly] })) };
}

export interface InheritedSplit {
  readonly result: SplitResult;
  readonly inheritIndex: number;
  readonly inherited: SplitSide;
  readonly created: SplitSide;
}

// 状態は不変。地図と板が何度描かれても、同じ選択で和を取り直さない。
const remainderCache = new WeakMap<SplitResult, Map<number, SplitSide | undefined>>();

/** 元の片の番号は選択と番号札に残し、土地の形だけを 2 地物にそろえる。 */
export function inheritedSplit(result: SplitResult, choice: number): InheritedSplit | undefined {
  const inheritIndex = Number.isInteger(choice) && choice >= 0 && choice < result.pieces.length ? choice : 0;
  const arranged = arrangeIslands(result, inheritIndex);
  const inherited = arranged.pieces[inheritIndex];
  const others = arranged.pieces.filter((_, index) => index !== inheritIndex);
  let created = others[0];
  if (others.length !== 1) {
    let choices = remainderCache.get(arranged);
    if (choices === undefined) {
      choices = new Map();
      remainderCache.set(arranged, choices);
    }
    if (!choices.has(inheritIndex)) choices.set(inheritIndex, groupRemainder(others, arranged));
    created = choices.get(inheritIndex);
  }
  return inherited === undefined || created === undefined ? undefined : { result: arranged, inheritIndex, inherited, created };
}

/** 引き継ぐ片が元の並びの先頭なら先に描き、残りは一緒に描く。 */
export function inheritedPreview(result: SplitResult, choice: number): readonly { readonly side: SplitSide; readonly inherited: boolean }[] {
  const split = inheritedSplit(result, choice);
  // 成立しない選択では元の片を表示しておく。確定は止め、利用者は別の片を選べる。
  if (split === undefined) return result.pieces.map((side, index) => ({ side, inherited: choice === index }));
  const own = { side: split.inherited, inherited: true };
  const next = { side: split.created, inherited: false };
  return split.inheritIndex === 0 ? [own, next] : [next, own];
}
