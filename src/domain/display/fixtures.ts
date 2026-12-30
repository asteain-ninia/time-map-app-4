// 表示の形を解く検査と、それを描画へ渡す検査が共有する材料。

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, type Feature } from '../feature';
import { buildForest, type Forest } from '../hierarchy/forest';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore, type VertexStore } from '../vertex';

export const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
export const attrs = (name: string) => createBasicAttributes(name, 0, 1);
export const fid = (s: string): FeatureId => asFeatureId(s);

// --- a forest whose aggregate union is DISJOINT (飛び地: two separate squares) -
//
// root(0) -> { sqA(1, leaf @ [0..1]²), sqB(1, leaf @ [10..11]²) }
// root's 集約形状 = union(sqA, sqB) = TWO disjoint polygon pieces (教訓5.1).

export const DISJOINT_VERTICES = [
  // square A: (0,0)-(1,0)-(1,1)-(0,1)
  createVertex(asVertexId('a0'), createCoordinate(0, 0)),
  createVertex(asVertexId('a1'), createCoordinate(1, 0)),
  createVertex(asVertexId('a2'), createCoordinate(1, 1)),
  createVertex(asVertexId('a3'), createCoordinate(0, 1)),
  // square B (far away, disjoint): (10,10)-(11,10)-(11,11)-(10,11)
  createVertex(asVertexId('b0'), createCoordinate(10, 10)),
  createVertex(asVertexId('b1'), createCoordinate(11, 10)),
  createVertex(asVertexId('b2'), createCoordinate(11, 11)),
  createVertex(asVertexId('b3'), createCoordinate(10, 11)),
];

export function squareLeaf(id: string, vids: string[], parentId: string): Feature {
  const ring = createTerritoryRing(asRingId(`r-${id}`), vids.map(asVertexId));
  return createLeafFeature(fid(id), attrs(id), COLOR, createShape([ring]), {
    parentId: fid(parentId),
  });
}

export function disjointForest(): Forest {
  return buildForest([
    createAggregateFeature(fid('root'), attrs('root'), COLOR),
    squareLeaf('sqA', ['a0', 'a1', 'a2', 'a3'], 'root'),
    squareLeaf('sqB', ['b0', 'b1', 'b2', 'b3'], 'root'),
  ]);
}

export function disjointStore(): VertexStore {
  return createVertexStore(DISJOINT_VERTICES);
}
