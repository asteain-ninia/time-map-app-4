// 合体（結合）の和が消した一直線上の頂点を、結果地物の辺へ戻す（B279）。
//
// 横に並んだ A・B と、その北で両方と辺を共有する N が角 (20,20) を共有する。A と B の和は北の辺を
// (0,20)→(40,20) の一直線にするので、集合演算は (20,20) を消す。消えたままだと N だけがその角を引く
// T 字になり、後で N のその角を動かすと結果地物が付いて来ず隙間ができる。長い辺の有無によらず元の
// 頂点を戻すので、結果地物も同じ角を同じ id で引く。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature, type Feature, type LeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId, type VertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { parentNone, propertyNew } from './decision';
import { COLOR, fid, makeIdPorts } from './fixtures';
import { MSG_MERGE_LONG_EDGE } from './messages';
import { MERGE_STATUS, buildMergeProposal, type MergeProposal } from './proposal';

const v = (id: string, lon: number, lat: number): Vertex =>
  createVertex(asVertexId(id), createCoordinate(lon, lat));
const leaf = (id: string, ids: readonly string[]): LeafFeature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 100),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), ids.map((x) => asVertexId(x)))]),
  );

const VERTICES = [
  v('a0', 0, 0),
  v('a1', 20, 0),
  v('a2', 20, 20),
  v('a3', 0, 20),
  v('b1', 40, 0),
  v('b2', 40, 20),
  v('n2', 40, 30),
  v('n3', 0, 30),
];
const A = leaf('A', ['a0', 'a1', 'a2', 'a3']);
const B = leaf('B', ['a1', 'b1', 'b2', 'a2']);
const N = leaf('N', ['a3', 'a2', 'b2', 'n2', 'n3']);

function mergeAB(reusable?: (vertex: Vertex) => boolean): MergeProposal {
  const r = buildMergeProposal({
    features: [A, B, N],
    vertices: createVertexStore(VERTICES),
    targetIds: [fid('A'), fid('B')],
    parentDecision: parentNone,
    propertyDecision: propertyNew({ attributes: createBasicAttributes('AB', 0, 100), color: COLOR }),
    ids: makeIdPorts(),
    ...(reusable === undefined ? {} : { reusable }),
  });
  if (r.status !== MERGE_STATUS.Proposal) throw new Error(`結合できない: ${JSON.stringify(r)}`);
  return r.proposal;
}

/** 地物 `id` の外周が引く頂点 id のうち、座標が (lon,lat) のもの。 */
function idAt(features: readonly Feature[], store: VertexStore, id: string, lon: number, lat: number): VertexId | undefined {
  const f = features.find((x) => x.id === asFeatureId(id));
  if (f?.kind !== 'leaf') return undefined;
  return f.shape.rings[0]!.vertexIds.find((vid) => {
    const c = getVertex(store, vid)?.coordinate;
    return c?.lon === lon && c.lat === lat;
  });
}

describe('合体（結合）— 経度をちょうど一周する和は断る（GPT の審査）', () => {
  // A は経度 −120〜0°、B は 0〜240°（上下の辺の 120° に途中の頂点。240° は保存では −120° なので、
  // B は A の西の 2 角へも吸着している）。どちらも各辺が 180 度未満で、検査を通る。A・B の和は −120〜240°
  // の帯で、上下の辺の途中の頂点を戻すと長い辺は無くなる。ところが −120° と 240° は畳むと同じ座標なので、
  // そのまま組み立てると外周が同じ頂点を 2 回引く（FR-32 に反する）。帯は 1 つの輪で表せないので断る。
  const W = [v('a0', -120, 0), v('a1', 0, 0), v('a2', 0, 10), v('a3', -120, 10), v('b1', 120, 0), v('b2', 120, 10)];
  const WA = leaf('A', ['a0', 'a1', 'a2', 'a3']);
  const WB = leaf('B', ['a1', 'b1', 'a0', 'a3', 'b2', 'a2']);

  it('長い辺と同じ理由・同じ文で断る', () => {
    const r = buildMergeProposal({
      features: [WA, WB],
      vertices: createVertexStore(W),
      targetIds: [fid('A'), fid('B')],
      parentDecision: parentNone,
      propertyDecision: propertyNew({ attributes: createBasicAttributes('AB', 0, 100), color: COLOR }),
      ids: makeIdPorts(),
    });
    expect(r.status).toBe(MERGE_STATUS.Rejected);
    if (r.status !== MERGE_STATUS.Rejected) return;
    expect(r.kind).toBe('long-edge');
    expect(r.message).toBe(MSG_MERGE_LONG_EDGE);
  });

  it('組み立てた結果地物のどの輪も、同じ頂点 id を 2 回引かない（継ぎ目をまたぐ合体・3 者の角の合体）', () => {
    const seamA = leaf('SA', ['s0', 's1', 's2', 's3']);
    const seamB = leaf('SB', ['s1', 't1', 't2', 's2']);
    const seamV = [v('s0', 170, 0), v('s1', 180, 0), v('s2', 180, 10), v('s3', 170, 10), v('t1', -170, 0), v('t2', -170, 10)];
    for (const [features, store, targets] of [
      [[seamA, seamB], createVertexStore(seamV), ['SA', 'SB']],
      [[A, B, N], createVertexStore(VERTICES), ['A', 'B']],
    ] as const) {
      const r = buildMergeProposal({
        features,
        vertices: store,
        targetIds: targets.map((t) => fid(t)),
        parentDecision: parentNone,
        propertyDecision: propertyNew({ attributes: createBasicAttributes('結果', 0, 100), color: COLOR }),
        ids: makeIdPorts(),
      });
      if (r.status !== MERGE_STATUS.Proposal) throw new Error(JSON.stringify(r));
      const result = r.proposal.nextFeatures.find((f) => f.id === r.proposal.resultFeatureId);
      if (result?.kind !== 'leaf') throw new Error('結果は末端');
      for (const ring of result.shape.rings) {
        expect(new Set(ring.vertexIds).size).toBe(ring.vertexIds.length);
      }
    }
  });
});

describe('合体（結合）— 和が消した一直線上の頂点を結果地物へ戻す（B279）', () => {
  it('結合の主体どうしの境の端にある 3 者の角を、結果地物が元の id のまま引く（長い辺が無くても戻す）', () => {
    const p = mergeAB();
    const resultId = String(p.resultFeatureId);
    expect(idAt(p.nextFeatures, p.nextVertices, resultId, 20, 20)).toBe(asVertexId('a2'));
    // 戻した角は北の辺の (40,20) と (0,20) の間に入る（辺に沿った順）。
    const result = p.nextFeatures.find((f) => f.id === p.resultFeatureId);
    if (result?.kind !== 'leaf') throw new Error('結果は末端');
    const ring = result.shape.rings[0]!.vertexIds;
    const i = ring.indexOf(asVertexId('a2'));
    const neighbours = [ring[(i - 1 + ring.length) % ring.length], ring[(i + 1) % ring.length]];
    expect(neighbours.map((x) => getVertex(p.nextVertices, x!)?.coordinate.lat)).toEqual([20, 20]);
    // N は触らない（同じ id を引き続ける）。
    expect(idAt(p.nextFeatures, p.nextVertices, 'N', 20, 20)).toBe(asVertexId('a2'));
    expect(p.vertexRemap.size).toBe(0);
  });

  it('その角を使い回せない（後ろの錨に出てくる）ときは、新しい id で戻し、隣も同じ id へ付け替える', () => {
    const p = mergeAB((vertex) => vertex.id !== asVertexId('a2'));
    const resultId = String(p.resultFeatureId);
    const restored = idAt(p.nextFeatures, p.nextVertices, resultId, 20, 20);
    expect(restored).toBeDefined();
    expect(restored).not.toBe(asVertexId('a2'));
    expect(p.vertexRemap.get(asVertexId('a2'))).toBe(restored);
  });
});
