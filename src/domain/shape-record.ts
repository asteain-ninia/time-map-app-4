import { coordinatesEqual } from './coordinate';
import { referencedVertexIds, type LeafFeature } from './feature';
import { sameStringList } from './ids';
import { getVertex, type VertexStore } from './vertex';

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
