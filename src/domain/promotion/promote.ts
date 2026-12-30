// 直轄領を作る。末端地物が下位領域を得たときに、「元の形 − 下位領域の和」を末端地物にする。
// 直轄領を作る所は、ここだけ。末端地物を集約地物に変えるのと、確定の前の検査は、呼び出し側が行う。

import { withName, type BasicAttributes } from '../attributes';
import {
  createLeafFeature,
  referencedVertexBodies,
  type LeafFeature,
} from '../feature';
import { type GeoMultiPolygon } from '../geometry/index';
import type { Forest } from '../hierarchy/forest';
import { resolveFeatureArea, resolveLeafShape } from '../hierarchy/resolve-shape';
import {
  asFeatureId,
  asRingId,
  asVertexId,
  type FeatureId,
  type RingId,
  type VertexId,
} from '../ids';
import type { Shape } from '../ring';
import { endsOf } from '../vertex-weld';
import { createVertexStore, type Vertex, type VertexStore } from '../vertex';
import { leafWorldAreas } from '../world-ring/feature-world-area';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { subtractWorldLand } from '../world-ring/world-land';
import {
  builtDirectDomainShapeKey,
  collectLeafShapeVertices,
  directDomainName,
} from './direct-domain';
import type { PriorRing } from './ring-identity';
import { subtractAcrossSeam } from './subtract-across-seam';
import { periodicUnion } from './periodic-union';
import { anyLeafCircles, buildLandShape, landOfShape, sameLand, shapeKeepsLand, type Land } from './land';

/** 直轄領に使う id の採番。 */
export interface DirectDomainMintPorts {
  readonly nextVertexId: () => VertexId;
  readonly nextRingId: () => RingId;
  readonly nextFeatureId: () => FeatureId;
}

/** {@link buildDirectDomainForLeaf} の結果。 */
export type DirectDomainForLeafResult =
  | {
      readonly kind: 'domain';
      /** 作った直轄領（上位領域は `leaf`）。 */
      readonly directDomain: LeafFeature;
      /** 直轄領が参照する新規頂点 (呼び出し側が頂点ストアへマージする)。 */
      readonly newVertices: readonly Vertex[];
    }
  | { readonly kind: 'empty' }
  | {
      readonly kind: 'unresolved';
      /**
       * 止まった段階。
       *
       * - `long-edge`: 点を打ち直しても、経度 180 度以上の辺が残った。
       * - `area-mismatch`: 保存して読み直した形の面積が、引き算の結果と合わない。
       * - `world-circling`: 世界を一周する輪があり、残りの土地を計算できないか、記録に書けない。
       * - `diff`: 集合演算が失敗した。
       * - `add-up`: 面 = 差分 + 共通部分 が合わない。
       *
       * 確定すると形が変わってしまうので、呼び出し側は確定を断る。
       */
      readonly stage: 'world-circling' | 'original' | 'children' | 'diff' | 'add-up' | 'build' | 'long-edge' | 'area-mismatch';
    };

/**
 * 末端地物 `leaf` が `childIds` を得たときの直轄領を作る。下位領域が `leaf` を覆い尽くせば
 * `empty`。
 *
 * 下位領域が元の形の外へはみ出していても断らない。集約地物の土地は、その分だけ広がる。
 *
 * `forest` は、`childIds` がもう `leaf` を親とする状態で作ってあること。
 */
export function buildDirectDomainForLeaf(
  leaf: LeafFeature,
  forest: Forest,
  childIds: readonly FeatureId[],
  vertices: VertexStore,
  ports: DirectDomainMintPorts,
  nameOverride?: string,
  /**
   * 同じ直轄領の、古い区間で採番した頂点。同じ座標なら使い回し、直轄領だけの頂点が年によって別の
   * id にならないようにする。元の面・子の頂点より後に照合し、消えた点を辺へ戻す候補には
   * 入れない。
   */
  earlierMinted: readonly Vertex[] = [],
  /**
   * 輪の id を残すための、組み直す前の輪（`ring-identity.ts`）。渡さなければ、すべての輪が新しい
   * id になる。
   */
  priorRings: readonly PriorRing[] = [],
): DirectDomainForLeafResult {
  // 元の面と子孫の末端の頂点 id を、座標の一致で引き継ぐ。採番し直すと、隣や下位領域との共有が
  // 切れ、後で境の頂点を動かしたときに直轄領が付いて来ない。元の面の頂点を先に並べ、同じ座標では
  // 元の面の id を使う。
  const ownVertices = directDomainReuseVertices(leaf, forest, vertices, childIds);
  const reuse = [...ownVertices, ...earlierMinted];
  const ends = endsOf(leaf.shape, vertices.byId);
  const domain = (built: { readonly shape: Shape; readonly vertices: readonly Vertex[] }): DirectDomainForLeafResult => {
    const look = directDomainLookOf(leaf, nameOverride);
    // 直轄領の印を立てる所は、ここだけ。名前を変えても印は残る。
    const directDomain = createLeafFeature(ports.nextFeatureId(), look.attributes, look.color, built.shape, {
      parentId: leaf.id,
      directDomain: true,
    });
    return { kind: 'domain', directDomain, newVertices: built.vertices };
  };

  if (anyLeafCircles(forest, [leaf.id, ...childIds])) {
    const own = resolveWorldArea(leaf.shape, vertices);
    const children = leafWorldAreas(forest, vertices, childIds);
    if (own === undefined || children === undefined) return { kind: 'unresolved', stage: 'world-circling' };
    const rest = subtractWorldLand(own, children.flat());
    if (rest.kind === 'empty') return { kind: 'empty' };
    if (rest.kind === 'rejected') return { kind: 'unresolved', stage: 'world-circling' };
    const land: Land = { kind: 'world', shape: rest.area };
    const built = buildLandShape(land, ports, reuse, priorRings, ends);
    return built === undefined || !shapeKeepsLand(built, land)
      ? { kind: 'unresolved', stage: 'world-circling' }
      : domain(built);
  }

  const originalShape = resolveLeafShape(leaf.shape, vertices);
  if (originalShape === undefined) return { kind: 'unresolved', stage: 'original' };
  const childUnion = unionChildAreas(forest, vertices, childIds);
  if (childUnion === undefined) return { kind: 'unresolved', stage: 'children' };
  // 子の角が親の斜めの辺にほとんど接すると、目盛りより細い片ができて引き算が失敗する。そのときは、
  // 重なりの解決と同じく組み直して引く。
  const subtracted = subtractAcrossSeam(
    originalShape,
    childUnion,
    ownVertices.map((v) => v.coordinate),
    undefined,
    { allowCollapsedTrimTriangle: true },
  );
  if (subtracted.kind === 'rejected') return { kind: 'unresolved', stage: subtracted.stage };
  if (subtracted.kind === 'empty') return { kind: 'empty' };
  const land: Land = { kind: 'planar', shape: subtracted.shape, area: subtracted.area };
  const built = buildLandShape(land, ports, reuse, priorRings, ends);
  if (built === undefined) return { kind: 'unresolved', stage: 'build' };
  // 保存して読み直した形の面積を確かめる。所属変更には、面積の検査がここにしか無い。
  const recorded = landOfShape(built.shape, createVertexStore(built.vertices));
  if (!shapeKeepsLand(built, land) || recorded === undefined || !sameLand(recorded, land)) {
    return { kind: 'unresolved', stage: 'area-mismatch' };
  }
  return domain(built);
}

/**
 * `leaf` から作る直轄領の名前・属性・色。名前は `nameOverride` か既定の名前で、ほかは
 * `leaf` から引き継ぐ。
 */
function directDomainLookOf(
  leaf: LeafFeature,
  nameOverride?: string,
): { readonly attributes: BasicAttributes; readonly color: LeafFeature['color'] } {
  return { attributes: withName(leaf.attributes, directDomainName(leaf.attributes.name, nameOverride)), color: leaf.color };
}

/**
 * {@link buildDirectDomainForLeaf} が作る直轄領の形のキー。各点の座標と、使い回した頂点の
 * id からなる。親の形と子の和が同じ間は、キーが同じなら直轄領も同じ。
 *
 * - 子どうしの継ぎ目の点は、直轄領が使わないので、動いてもキーは変わらない。
 * - 同じ座標で子の頂点の id だけが変わる年は、キーも変わる。
 * - 輪の始まりと並びは揃えてから比べる。
 *
 * 子が親を覆い尽くすなら `"empty"`、作れなければ `undefined`。
 */
export function directDomainShapeKey(
  leaf: LeafFeature,
  forest: Forest,
  store: VertexStore,
  childIds: readonly FeatureId[],
): string | undefined {
  // 採番した点は、キーに id を入れない。見分けるには、ここで振った id の集合を使う。id の接頭辞で
  // 決めると、同じ接頭辞の本物の id が変わっても気づけない。仮の id は、既にある頂点の
  // id を避けて振る。
  let n = 0;
  const minted = new Set<VertexId>();
  const mintVertex = (): VertexId => {
    let id = asVertexId(`\u0000minted:${String((n += 1))}`);
    while (store.byId.has(id)) id = asVertexId(`\u0000minted:${String((n += 1))}`);
    minted.add(id);
    return id;
  };
  let others = 0;
  const result = buildDirectDomainForLeaf(leaf, forest, childIds, store, {
    nextVertexId: mintVertex,
    nextRingId: () => asRingId(`key-ring-${String((others += 1))}`),
    nextFeatureId: () => asFeatureId(`key-feature-${String((others += 1))}`),
  });
  if (result.kind === 'unresolved') return undefined;
  if (result.kind === 'empty') return JSON.stringify('empty');
  return builtDirectDomainShapeKey(result.directDomain.shape, result.newVertices, minted);
}

/** 直轄領が使い回す頂点。元の面の頂点を先に、子孫の末端の頂点を後に並べる。 */
function directDomainReuseVertices(
  leaf: LeafFeature,
  forest: Forest,
  store: VertexStore,
  childIds: readonly FeatureId[],
): Vertex[] {
  return [
    ...referencedVertexBodies(leaf, store),
    ...collectLeafShapeVertices(forest.byId, forest.childrenOf, store, childIds),
  ];
}

/** 下位領域を同じ経度の範囲に揃え、一度に和を取る。1 周分の窓で切った形は、引き算にだけ使う。 */
function unionChildAreas(
  forest: Forest,
  store: VertexStore,
  childIds: readonly FeatureId[],
): GeoMultiPolygon | undefined {
  const areas: GeoMultiPolygon[] = [];
  for (const cid of childIds) {
    const res = resolveFeatureArea(forest, store, cid);
    if (res.status !== 'ok') return undefined;
    areas.push(res.area);
  }
  const merged = periodicUnion(areas, [], 'calculation');
  return merged.kind === 'ok' ? merged.area : undefined;
}
