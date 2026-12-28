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

describe('合体（結合）— 畳むと同じ輪に同じ座標が 2 回出る和（経度をちょうど一周する和）は、一周の輪 2 本で書く（GPT の審査）', () => {
  // A は経度 −120〜0°、B は 0〜240°（上下の辺の 120° に途中の頂点がある。240° は保存時には −120° になるため、B
  // は A の西側の 2 角にも吸着している）。どちらも各辺が 180 度未満なので検査を通る。A・B の和は −120〜240° の
  // 範囲で、上下の辺の途中の頂点を戻すと長い辺は無くなる。しかし −120° と 240° は経度を折り返すと同じ
  // 座標になるため、そのまま組み立てると外周が同じ頂点を 2 回通る（FR-32 に反する）。1 つの通常の輪では
  // 表せないので、世界を一周する外周と穴の 2 本で表す（技術方針 §6.27）。
  const W = [v('a0', -120, 0), v('a1', 0, 0), v('a2', 0, 10), v('a3', -120, 10), v('b1', 120, 0), v('b2', 120, 10)];
  const WA = leaf('A', ['a0', 'a1', 'a2', 'a3']);
  const WB = leaf('B', ['a1', 'b1', 'a0', 'a3', 'b2', 'a2']);

  it('外周と穴の 2 本とも一周の輪になり、どの頂点も 1 回だけ引く', () => {
    const r = buildMergeProposal({
      features: [WA, WB],
      vertices: createVertexStore(W),
      targetIds: [fid('A'), fid('B')],
      parentDecision: parentNone,
      propertyDecision: propertyNew({ attributes: createBasicAttributes('AB', 0, 100), color: COLOR }),
      ids: makeIdPorts(),
    });
    const result = r.status === MERGE_STATUS.Proposal
      ? r.proposal.nextFeatures.find((f) => f.id === r.proposal.resultFeatureId)
      : undefined;
    const rings = result?.kind === 'leaf' ? result.shape.rings : [];
    expect(rings.map((ring) => [ring.kind, ring.circlingSide])).toEqual([['territory', 'north'], ['hole', 'north']]);
    expect(rings.flatMap((ring) => ring.vertexIds.map(String)).sort()).toEqual(['a0', 'a1', 'a2', 'a3', 'b1', 'b2']);
  });

  function mergeOf(features: readonly Feature[], vertices: readonly Vertex[], targets: readonly string[]) {
    return buildMergeProposal({
      features,
      vertices: createVertexStore(vertices),
      targetIds: targets.map((t) => fid(t)),
      parentDecision: parentNone,
      propertyDecision: propertyNew({ attributes: createBasicAttributes('結果', 0, 100), color: COLOR }),
      ids: makeIdPorts(),
    });
  }

  it('経度の幅が 360 度に届いても、両端の緯度が違って同じ座標が 2 回出ない和は断らない（GPT の再審査）', () => {
    // 連続経度で A: (0,0)→(90,10)→(170,30)→(190,34)→(90,20)→(0,4)、
    // B: (170,30)→(270,40)→(360,60)→(360,64)→(270,44)→(190,34)。A と B は (170,30)–(190,34) の辺だけを共有する。
    // 和の両端は経度 0° と 360° だが、緯度が 0〜4° と 60〜64° で違うので、畳んでも座標は重ならず、保存して読み直せる。
    // 頂点の体は保存と同じく畳んだ値で持つ。
    const vs = [
      v('p0', 0, 0), v('p1', 90, 10), v('p2', 170, 30), v('p3', -170, 34), v('p4', 90, 20), v('p5', 0, 4),
      v('q1', -90, 40), v('q2', 0, 60), v('q3', 0, 64), v('q4', -90, 44),
    ];
    const r = mergeOf(
      [leaf('A', ['p0', 'p1', 'p2', 'p3', 'p4', 'p5']), leaf('B', ['p2', 'q1', 'q2', 'q3', 'q4', 'p3'])],
      vs,
      ['A', 'B'],
    );
    expect(r.status).toBe(MERGE_STATUS.Proposal);
  });

  it('南極点の行で世界を一周する面（幅が 360 度にわずかに届かない）と北の隣の合体は断らない', () => {
    const vs = [
      v('c0', -180, -90), v('c1', -60, -90), v('c2', 60, -90), v('c3', 179.99, -90),
      v('c4', 179.99, -80), v('c5', 60, -80), v('c6', -60, -80), v('c7', -180, -80),
      v('d2', 60, -70), v('d3', -60, -70),
    ];
    const r = mergeOf(
      [leaf('P', ['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7']), leaf('Q', ['c6', 'c5', 'd2', 'd3'])],
      vs,
      ['P', 'Q'],
    );
    expect(r.status).toBe(MERGE_STATUS.Proposal);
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
