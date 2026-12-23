import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../../src/domain/coordinate';
import { history, leafTile } from '../../src/domain/deletion/fixtures';
import { asFeatureId, asRingId, asVertexId } from '../../src/domain/ids';
import type { Feature, LeafFeature } from '../../src/domain/feature';
import type { DomainProject } from '../../src/domain/persistence/serialize';
import { createVertex, type Vertex } from '../../src/domain/vertex';
import { buildEmptyProject } from '../../src/ui/file-ops/save-context';
import { historicalShapeProblems } from './historical-shape';

const a = leafTile('a', 0, 0, 10, 10);
const b = leafTile('b', 10, 0, 10, 10, undefined, [a]);
const start = asVertexId('v-a-1');
const end = asVertexId('v-a-2');
const mid = createVertex(asVertexId('mid'), createCoordinate(10, 5));
const upper = createVertex(asVertexId('upper'), createCoordinate(10, 7));

type Tile = { feature: Feature; vertices: Vertex[] };
function root(tiles: Tile[] = [a, b]): DomainProject {
  return { ...buildEmptyProject(), histories: tiles.map(t => history(String(t.feature.id), [{ year: 1000, features: [t.feature], vertices: t.vertices }])) };
}

function insert(tile: Tile, points: Vertex[], edge = [start, end]): Tile {
  if (tile.feature.kind !== 'leaf') throw new Error('leaf expected');
  const ring = tile.feature.shape.rings[0]!;
  const ids = ring.vertexIds.flatMap((id, i) => {
    const next = ring.vertexIds[(i + 1) % ring.vertexIds.length];
    if (id === edge[0] && next === edge[1]) return [id, ...points.map(v => v.id)];
    if (id === edge[1] && next === edge[0]) return [id, ...[...points].reverse().map(v => v.id)];
    return [id];
  });
  return { feature: { ...tile.feature, shape: { ...tile.feature.shape, rings: [{ ...ring, vertexIds: ids }] } }, vertices: [...tile.vertices, ...points] };
}

function changeLeaf(tile: Tile, change: (feature: LeafFeature) => LeafFeature): Tile {
  if (tile.feature.kind !== 'leaf') throw new Error('leaf expected');
  return { ...tile, feature: change(tile.feature) };
}

const original = root();
const check = (after: DomainProject) => historicalShapeProblems(original, after, 1000);
const both = (points: Vertex[]) => root([insert(a, points), insert(b, points)]);

describe('古い年の姿: 共有境の自動細分だけ許す', () => {
  it('記録が変わらなければ通す', () => expect(check(root())).toEqual([]));
  it('同じ共有辺を同じ頂点で分ければ通す（逆向きの輪を含む）', () => expect(check(both([mid, upper]))).toEqual([]));
  it('片側だけの細分は通さない', () => expect(check(root([insert(a, [mid]), b]))).not.toEqual([]));
  it('格子 1 目盛り離れた共有点は通さない', () => {
    expect(check(both([createVertex(mid.id, createCoordinate(10.0000001, 5))]))).not.toEqual([]);
  });
  it('逆順の細分は通さない', () => expect(check(both([upper, mid]))).not.toEqual([]));
  it('新しい共有点の体が片側だけ違う場合、後勝ちの表示が同じでも通さない', () => {
    const wrong = createVertex(mid.id, createCoordinate(10.0000001, 5));
    expect(check(root([insert(a, [wrong]), insert(b, [mid])]))).not.toEqual([]);
  });
  it('共有点を引く片側の錨にその体がなければ、後勝ちの表示が同じでも通さない', () => {
    const inserted = insert(a, [mid]);
    expect(check(root([{ ...inserted, vertices: inserted.vertices.filter(v => v.id !== mid.id) }, insert(b, [mid])]))).not.toEqual([]);
  });
  it('関係のない古い記録に新しい共有点の体だけが増えた場合は通さない', () => {
    const c = leafTile('c', 30, 0, 10, 10);
    const before = root([a,b,c]);
    const after = root([insert(a,[mid]), insert(b,[mid]), { ...c, vertices: [...c.vertices,mid] }]);
    expect(historicalShapeProblems(before, after, 1000)).not.toEqual([]);
  });
  it('存在しない直轄領にも実際の共有境の細分が入る場合は通す', () => {
    const d = changeLeaf(leafTile('d',10,0,10,10,'P',[a]), f=>({...f,directDomain:true}));
    const before = root([a,b,d]);
    const after = root([insert(a,[mid]),insert(b,[mid]),insert(d,[mid])]);
    expect(historicalShapeProblems(before,after,1000)).toEqual([]);
    // 直轄領だけを相手に数えず、存在する面の片側だけなら拒む。
    expect(historicalShapeProblems(before,root([insert(a,[mid]),b,insert(d,[mid])]),1000)).not.toEqual([]);
    // 引用の無い体、体の違い、所属の変更も引き続き拒む。
    expect(historicalShapeProblems(before,root([insert(a,[mid]),insert(b,[mid]),{...d,vertices:[...d.vertices,mid]}]),1000)).not.toEqual([]);
    const wrong = createVertex(mid.id,createCoordinate(10.0000001,5));
    expect(historicalShapeProblems(before,root([insert(a,[mid]),insert(b,[mid]),insert(d,[wrong])]),1000)).not.toEqual([]);
    expect(historicalShapeProblems(before,root([insert(a,[mid]),insert(b,[mid]),changeLeaf(insert(d,[mid]), f=>({...f,parentId:asFeatureId('other')}))]),1000)).not.toEqual([]);
  });
  it('既存頂点の座標変更は通さない', () => {
    const changed = { ...a, vertices: a.vertices.map(v => v.id === start ? createVertex(v.id, createCoordinate(10, 0.0000001)) : v) };
    expect(check(root([changed, b]))).not.toEqual([]);
  });
  it('元の輪の順序・輪のID・所属が変われば通さない', () => {
    const changed = (fn: (f: LeafFeature) => LeafFeature) => expect(check(root([changeLeaf(a, fn), b]))).not.toEqual([]);
    changed(f => ({ ...f, parentId: asFeatureId('different') }));
    changed(f => ({ ...f, shape: { ...f.shape, rings: f.shape.rings.map(r => ({ ...r, id: asRingId('different') })) } }));
    changed(f => ({ ...f, shape: { ...f.shape, rings: f.shape.rings.map(r => ({ ...r, vertexIds: [...r.vertexIds].reverse() })) } }));
    changed(f => ({ ...f, detailDocument: 'changed' }));
  });
  it('古い年の錨が増えるだけでも通さない', () => {
    const oldAnchor = history('a', [{ year: 999, end: 1000, features: [a.feature], vertices: a.vertices }, { year: 1000, features: [a.feature], vertices: a.vertices }]);
    expect(check({ ...original, histories: [oldAnchor, original.histories[1]!] })).not.toEqual([]);
  });
  it('同じ年には参照されない余分な体を含む結果は通さない', () => {
    expect(check(root([{ ...a, vertices: [...a.vertices, mid] }, b]))).not.toEqual([]);
  });
});
