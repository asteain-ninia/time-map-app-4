import { coordinatesEqual } from './coordinate';
import { referencedVertexIds, type LeafFeature } from './feature';
import { sameStringList } from './ids';
import type { Ring } from './ring';
import { getVertex, type VertexStore } from './vertex';

/**
 * 2 つの輪の並びが、同じ頂点を同じ順に参照し、一周の輪なら内側の極も同じかどうかを判定する。輪の id と
 * 入れ子は比較しない。
 */
export function sameRingOutlines(a: readonly Ring[], b: readonly Ring[]): boolean {
  return a === b || (a.length === b.length && a.every((ring, i) =>
    ring.circlingSide === b[i]!.circlingSide && sameStringList(ring.vertexIds, b[i]!.vertexIds)));
}

/** 輪の順序・種類・id・入れ子と、参照する頂点の順序・座標を比べる。属性や所属は見ない。 */
export function sameRecordedShape(
  a: LeafFeature,
  aStore: VertexStore,
  b: LeafFeature,
  bStore: VertexStore,
  requireCoordinates = false,
): boolean {
  const ar = a.shape.rings;
  const br = b.shape.rings;
  if (ar !== br && (ar.length !== br.length || !ar.every((r, i) => {
    const s = br[i]!;
    return r.kind === s.kind && r.id === s.id && r.parentRingId === s.parentRingId && r.circlingSide === s.circlingSide &&
      sameStringList(r.vertexIds, s.vertexIds);
  }))) return false;
  return referencedVertexIds(a).every((id) => {
    const av = getVertex(aStore, id);
    const bv = getVertex(bStore, id);
    if (av === bv) return !requireCoordinates || av !== undefined;
    return av !== undefined && bv !== undefined && coordinatesEqual(av.coordinate, bv.coordinate);
  });
}
