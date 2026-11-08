// B192 — 直轄領（分け残し）の、子と接する境の頂点は子の頂点 id を引く。
//
// 直轄領の形は「元の形 − 子の和」の差分から組むので、子との境の頂点は計算で新しく生まれる。
// 座標の照合で子の頂点 id に当てないと、座標は同じでも id が別になり（検査は何も言わない）、
// あとで子の角を動かしても直轄領は付いてこない（外へ動かすと重なりの板、内へ動かすと穴。B152・B194）。
// 期待する id は、手で組んだ子の頂点 id をそのまま書く。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, type LeafFeature } from '../feature';
import { wrapLonDeg } from '../geo/index';
import type { GeoRing } from '../geometry/index';
import { buildForest } from '../hierarchy/forest';
import { asFeatureId, asRingId, asVertexId, type FeatureId, type VertexId } from '../ids';
import { RING_KIND, createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { buildDirectDomainForLeaf, type DirectDomainForLeafResult } from './promote';

const COLOR = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const P = asFeatureId('P');
const D = asFeatureId('D');
const c = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);

function box(w: number, s: number, e: number, n: number): GeoRing {
  return [c(w, s), c(e, s), c(e, n), c(w, n)];
}

interface Built {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

/** 外周 1 本の末端。頂点 id は `<id>-1` … `<id>-n`（外周の並びどおり）。 */
function leafOf(id: string, outer: GeoRing, parentId?: FeatureId): Built {
  const vertices = outer.map((q, i) => createVertex(asVertexId(`${id}-${i + 1}`), c(wrapLonDeg(q.lon), q.lat)));
  return {
    vertices,
    feature: createLeafFeature(
      asFeatureId(id),
      createBasicAttributes(id, 0, 0),
      COLOR,
      createShape([createTerritoryRing(asRingId(`${id}-o`), vertices.map((v) => v.id))]),
      parentId === undefined ? {} : { parentId },
    ),
  };
}

function build(parent: Built, children: readonly Built[]): DirectDomainForLeafResult {
  const store = createVertexStore([...parent.vertices, ...children.flatMap((k) => k.vertices)]);
  const forest = buildForest([parent.feature, ...children.map((k) => k.feature)]);
  let n = 0;
  return buildDirectDomainForLeaf(
    parent.feature,
    forest,
    children.map((k) => k.feature.id),
    store,
    {
      nextVertexId: () => asVertexId(`new-${(n += 1)}`),
      nextRingId: () => asRingId(`newr-${(n += 1)}`),
      nextFeatureId: () => asFeatureId(`newf-${(n += 1)}`),
    },
  );
}

function domainOf(r: DirectDomainForLeafResult): Extract<DirectDomainForLeafResult, { kind: 'domain' }> {
  if (r.kind !== 'domain') throw new Error(`直轄領ができない: ${r.kind}`);
  return r;
}

function ringIds(r: Extract<DirectDomainForLeafResult, { kind: 'domain' }>, kind: 'territory' | 'hole'): VertexId[][] {
  return r.directDomain.shape.rings
    .filter((ring) => ring.kind === (kind === 'hole' ? RING_KIND.Hole : RING_KIND.Territory))
    .map((ring) => [...ring.vertexIds].sort());
}

describe('B192 直轄領の子との境の頂点は、子の頂点 id を引く', () => {
  it('面の中の子: 穴の 4 頂点は子の 4 頂点そのもので、新しく採番した頂点は無い', () => {
    const r = domainOf(build(leafOf('P', box(0, 0, 40, 40)), [leafOf('C', box(10, 10, 20, 20), P)]));
    expect(ringIds(r, 'hole')).toEqual([['C-1', 'C-2', 'C-3', 'C-4']]);
    expect(ringIds(r, 'territory')).toEqual([['P-1', 'P-2', 'P-3', 'P-4']]);
    expect(r.newVertices.map((v) => v.id).filter((id) => String(id).startsWith('new-'))).toEqual([]);
  });

  it('親の辺に接する子（南の辺の上の 10×10）: 切り欠きの角は子の頂点 id、親の角は親の id のまま', () => {
    const r = domainOf(build(leafOf('P', box(0, 0, 40, 40)), [leafOf('C', box(10, 0, 20, 10), P)]));
    expect(ringIds(r, 'hole')).toEqual([]);
    expect(ringIds(r, 'territory')).toEqual([['C-1', 'C-2', 'C-3', 'C-4', 'P-1', 'P-2', 'P-3', 'P-4']]);
  });

  it('子が親の角を占める（同じ座標に親と子の別 id）: その角は差分から消え、残りの切り欠きの角は子の id', () => {
    const r = domainOf(build(leafOf('P', box(0, 0, 40, 40)), [leafOf('C', box(0, 0, 10, 10), P)]));
    // (0,0) は P-1 と C-1 の両方だが、子に占められて直轄領の頂点ではなくなる。
    expect(ringIds(r, 'territory')).toEqual([['C-2', 'C-3', 'C-4', 'P-2', 'P-3', 'P-4']]);
  });

  it('隣り合う 2 人の子（和で境の辺が消える）: 穴の頂点は 2 人の外側の角だけで、どれも子の id', () => {
    const r = domainOf(
      build(leafOf('P', box(0, 0, 40, 40)), [leafOf('C', box(10, 10, 20, 20), P), leafOf('D', box(20, 10, 30, 20), P)]),
    );
    // 和は (10,10)(30,10)(30,20)(10,20) の 20×10。境の (20,10)(20,20) は和で消えるが、
    // 消えた点は辺へ戻す（`restoreDroppedPoints`）ので、穴に残る。どの角も子の id で、新しい採番は無い。
    expect(ringIds(r, 'hole')).toEqual([['C-1', 'C-2', 'C-3', 'C-4', 'D-2', 'D-3']]);
    expect(r.newVertices.map((v) => v.id).filter((id) => String(id).startsWith('new-'))).toEqual([]);
  });

  it('経度 180 をまたぐ子（+175〜-175 に畳まれた頂点）: 畳んだ座標の照合で子の id に当たる', () => {
    const r = domainOf(build(leafOf('P', box(160, -20, 200, 20)), [leafOf('C', box(175, -5, 185, 5), P)]));
    expect(ringIds(r, 'hole')).toEqual([['C-1', 'C-2', 'C-3', 'C-4']]);
  });

  it('子が親からはみ出す（B193 の形）: 親の辺と子の辺の交点だけ新しく採番し、親の中の子の角は子の id', () => {
    const r = domainOf(build(leafOf('P', box(0, 0, 40, 40)), [leafOf('C', box(30, 10, 50, 20), P)]));
    const territory = ringIds(r, 'territory')[0]!;
    expect(territory).toContain('C-1'); // (30,10)
    expect(territory).toContain('C-4'); // (30,20)
    expect(territory.filter((id) => String(id).startsWith('new-'))).toHaveLength(2); // (40,10)(40,20)
    expect(territory).not.toContain('C-2');
    expect(territory).not.toContain('C-3');
  });

  it('親の辺の途中の頂点と同じ座標に子の別 id がある: 親の id が勝つ（隣との共有を切らない。GPT の審査 4）', () => {
    // 親の南の辺に途中の頂点 P-2 (10,0)。子 C の南西の角 C-1 も (10,0)。差分の外周に残るこの点は親の id。
    const parent = leafOf('P', [c(0, 0), c(10, 0), c(40, 0), c(40, 40), c(0, 40)]);
    const r = domainOf(build(parent, [leafOf('C', box(10, 0, 20, 10), P)]));
    const territory = ringIds(r, 'territory')[0]!;
    expect(territory).toContain('P-2');
    expect(territory).not.toContain('C-1');
    expect(territory).toEqual(['C-2', 'C-3', 'C-4', 'P-1', 'P-2', 'P-3', 'P-4', 'P-5']);
  });

  it('子が「形を持ったまま子を持つ末端」（修復前の形）: 孫の角も孫の id で引く（GPT の審査 3）', () => {
    // C (10..20) と、その子 G (20..30) が横に並ぶ。親から引くのは C ∪ G。
    const parent = leafOf('P', box(0, 0, 40, 40));
    const child = leafOf('C', box(10, 10, 20, 20), P);
    const grand = leafOf('G', box(20, 10, 30, 20), asFeatureId('C'));
    const store = createVertexStore([...parent.vertices, ...child.vertices, ...grand.vertices]);
    const forest = buildForest([parent.feature, child.feature, grand.feature]);
    let n = 0;
    const r = domainOf(
      buildDirectDomainForLeaf(parent.feature, forest, [asFeatureId('C')], store, {
        nextVertexId: () => asVertexId(`new-${(n += 1)}`),
        nextRingId: () => asRingId(`newr-${(n += 1)}`),
        nextFeatureId: () => asFeatureId(`newf-${(n += 1)}`),
      }),
    );
    expect(ringIds(r, 'hole')).toEqual([['C-1', 'C-2', 'C-3', 'C-4', 'G-2', 'G-3']]);
  });

  it('子が集約地物（孫の末端が境を作る）: 穴の頂点は孫の id', () => {
    const parent = leafOf('P', box(0, 0, 40, 40));
    const grand = leafOf('G', box(10, 10, 20, 20), D);
    // D は孫 G を 1 つ持つ集約地物（形は G から導く）。
    const aggregate = createAggregateFeature(D, createBasicAttributes('D', 0, 0), COLOR, [grand.feature.id], {
      parentId: P,
    });
    const store = createVertexStore([...parent.vertices, ...grand.vertices]);
    const forest = buildForest([parent.feature, aggregate, grand.feature]);
    let n = 0;
    const r = domainOf(
      buildDirectDomainForLeaf(parent.feature, forest, [D], store, {
        nextVertexId: () => asVertexId(`new-${(n += 1)}`),
        nextRingId: () => asRingId(`newr-${(n += 1)}`),
        nextFeatureId: () => asFeatureId(`newf-${(n += 1)}`),
      }),
    );
    expect(ringIds(r, 'hole')).toEqual([['G-1', 'G-2', 'G-3', 'G-4']]);
  });
});
