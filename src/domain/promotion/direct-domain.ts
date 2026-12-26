// U29 — 直轄領 (direct-domain) construction helpers (FR-37).
//
// Two pure pieces this unit owns as a SINGLE source of truth (開発ガイド §4):
//   1. The 既定名称 generation rule「<元名> 直轄領」and the override合成 (基準 5).
//   2. Materialising a 差分 GeoMultiPolygon (元形状 − 下位領域の和, computed by U06)
//      into ONE 末端地物 Shape — minting one vertex per distinct quantized grid
//      node and one ring per piece-ring, then RE-PARENTING the rings into a valid
//      領土→穴→領土→… alternating hierarchy (FR-24) by CONTAINMENT.
//
// 教訓 5.1 (片落とし禁止): every piece and every ring of the difference is kept; a
// difference that splits into geographically separate pieces becomes MULTIPLE
// 領土 rings of ONE 直轄領 末端地物 (飛び地), never several features. We never take
// only the first piece.
//
// We do NOT re-implement boolean ops here (FR-37 / spec §やらないこと): the caller
// (promote.ts) computes the difference through U06's wrapper and hands us the
// resulting multi-polygon. Building rings out of a multi-polygon is plain
// geometry assembly, not a boolean op. The containment re-parenting mirrors U26's
// proven split-side builder, kept here as a focused local copy because that one is
// module-private (we share the *idea*, not a leaked private function).

import {
  quantizeCoordinate,
  ringStrictlyContains,
  type GeoMultiPolygon,
  type GeoRing,
} from '../geometry/index';
import { rewrapRing, storedCoordinate } from '../geo/index';
import { RING_CONTAINMENT } from '../geometry/ring-relation';
import { FEATURE_KIND, isDirectDomainLeaf, type Feature } from '../feature';
import { idToString, type FeatureId, type RingId, type VertexId } from '../ids';
import {
  createHoleRing,
  createShape,
  createTerritoryRing,
  type Ring,
  type Shape,
} from '../ring';
import { createVertex, type Vertex, type VertexStore } from '../vertex';
import { vertexCoordKey } from '../vertex-weld';
import { MSG_DIRECT_DOMAIN_NAME_SUFFIX } from './messages';
import { alignedCorners } from '../world-ring/pole-corner';
import {
  WORLD_RING_KIND,
  worldRingContainment,
  type CirclingRing,
  type WorldArea,
  type WorldRing,
  isWholeWorldRing,
} from '../world-ring/world-ring';
import { keepRingIds, ringSizeX2, type PriorRing } from './ring-identity';

// ---------------------------------------------------------------------------
// 既定名称 (基準 5 / FR-37) — single source of truth
// ---------------------------------------------------------------------------

/** The 直轄領 既定名称 suffix. Centralised so the rule lives in exactly one place. */
export const DIRECT_DOMAIN_NAME_SUFFIX = MSG_DIRECT_DOMAIN_NAME_SUFFIX;

/**
 * The 既定名称 of the 直轄領 末端地物 for an aggregate whose name is `originalName`:
 * 「`<元名> 直轄領`」(基準 5 / FR-37). Single 生成規約 — changing the原名 changes the
 * default in lock-step because there is no second copy of this rule.
 */
export function defaultDirectDomainName(originalName: string): string {
  return `${originalName}${DIRECT_DOMAIN_NAME_SUFFIX}`;
}

/**
 * Compose the final 直轄領 名称: the dialog `override` (U28 collects it) when
 * provided and non-empty, else the 既定名称. The override-or-default 合成 lives here
 * only (基準 5 単一の真実源); U28's dialog supplies the override string, never a
 * second naming rule.
 */
export function directDomainName(
  originalName: string,
  override: string | undefined,
): string {
  if (override !== undefined && override.length > 0) return override;
  return defaultDirectDomainName(originalName);
}

// ---------------------------------------------------------------------------
// ID ports (injected; pure & deterministic — NFR 5.8 / 教訓 5.37)
// ---------------------------------------------------------------------------

/** Injected, deterministic id minting so 直轄領 construction stays pure (NFR 5.8). */
export interface DirectDomainIdPorts {
  readonly nextVertexId: () => VertexId;
  readonly nextRingId: () => RingId;
}

// ---------------------------------------------------------------------------
// 差分 GeoMultiPolygon → Shape (mint vertices + rings; 片落とし禁止 教訓 5.1)
// ---------------------------------------------------------------------------

/**
 * `ids` の地物（と、その下の全部の子孫）のうち末端の形が引く頂点の体を、`store` から集めて返す
 * （同じ id は 1 回。並びは地物の並び → 輪の並び → 頂点の並び）。
 *
 * **直轄領と境を接する相手の頂点を、直轄領に使い回させるための 1 本**（B192）。直轄領の形は
 * 「元の形 − 子の和」の差分から組むので、子との境の頂点は計算で新しく生まれる。そのまま採番すると
 * 座標は同じでも id が別になり、あとで子の角を動かしても直轄領は付いてこない（外へ動かすと重なりの板、
 * 内へ動かすと穴。B152）。差分の結果に残る子の角は子の頂点そのものなので、ここで集めた体を
 * {@link buildDirectDomainShape} の `reuseVertices` と、`subtractAcrossSeam` の「消えても戻す点」の
 * 両方へ渡せば、座標の照合で子の id に当たる（共有頂点の連動 FR-30 で一緒に動く）。
 *
 * 集めるのは末端の形だけ（集約地物は形を持たない。子が集約地物なら、その下の末端 ― 子の直轄領も
 * 含む ― が直轄領と境を接する）。子を持つ末端は、自分の形と子孫の形の両方。`store` に体の無い id は
 * 飛ばす。純粋。
 */
export function collectLeafShapeVertices(
  byId: ReadonlyMap<FeatureId, Feature>,
  childrenOf: ReadonlyMap<FeatureId, readonly FeatureId[]>,
  store: VertexStore,
  ids: readonly FeatureId[],
): Vertex[] {
  const out: Vertex[] = [];
  const seenVertex = new Set<VertexId>();
  const seenFeature = new Set<FeatureId>();
  const stack = [...ids].reverse();
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || seenFeature.has(id)) continue;
    seenFeature.add(id);
    const feature = byId.get(id);
    if (feature === undefined) continue;
    if (feature.kind === FEATURE_KIND.Leaf) {
      for (const ring of feature.shape.rings) {
        for (const vid of ring.vertexIds) {
          if (seenVertex.has(vid)) continue;
          seenVertex.add(vid);
          const body = store.byId.get(vid);
          if (body !== undefined) out.push(body);
        }
      }
      // 末端でも子を持つことがある（形を持ったまま下位領域を持つ、修復前の形）。面積の解決（`resolveFeatureArea`）は
      // その末端と子の和を引くので、頂点も同じ範囲を歩く（GPT の審査 2026-11-08 の 3）。
    }
    const kids = childrenOf.get(id) ?? [];
    for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i]!);
  }
  return out;
}

/**
 * `featureId` の上位領域（親・そのまた親、…）の直轄領を、近い上位領域から順に返す（`featureId` 自身は除く）。
 *
 * {@link collectLeafShapeVertices} の逆向き。直轄領は子孫の末端と境の頂点を同じ id で引く（B192）ので、子孫の
 * 末端の形をあとで組み直す処理（重なりの板の削り）は、ここで集めた直轄領の頂点も溶接の候補に入れないと、
 * 同じ座標に別の id を採番して共有を切る（B198）。`byId` はその年に効いている地物。上位領域の鎖が輪になって
 * いても止まる。純粋。
 */
export function enclosingDirectDomains(
  byId: ReadonlyMap<FeatureId, Feature>,
  featureId: FeatureId,
): Feature[] {
  const out: Feature[] = [];
  const seen = new Set<FeatureId>([featureId]);
  let parentId = byId.get(featureId)?.parentId;
  while (parentId !== undefined && !seen.has(parentId)) {
    seen.add(parentId);
    for (const f of byId.values()) {
      if (f.id !== featureId && f.parentId === parentId && isDirectDomainLeaf(f)) {
        out.push(f);
      }
    }
    parentId = byId.get(parentId)?.parentId;
  }
  return out;
}

/** The materialised 直轄領 形状 plus every newly-minted vertex it references. */
export interface BuiltDirectDomainShape {
  readonly shape: Shape;
  readonly vertices: readonly Vertex[];
}

/** {@link nestRingsByContainment} へ渡す輪。 */
export interface RawRing {
  readonly id: RingId;
  readonly vertexIds: readonly VertexId[];
  /**
   * 差分の出力のままの、**畳む前の連続の座標**。包含と面積はこれで見る（B90）。保存する頂点の
   * 座標（畳んだ値）を使ってはいけない。経度 180 の頂点は -180 に畳まれるので、畳んだ外周は
   * 「世界を一周する輪」になり、中の穴を含まなくなる。
   */
  readonly coords: GeoRing;
  /** True for a polygon piece's index-0 ring (an outer / territory boundary). */
  readonly isOuter: boolean;
  /** 世界を一周する輪なら、その輪郭（`coords` は頂点の並びで、それだけでは内側が決まらない）。 */
  readonly circling?: CirclingRing;
}

/**
 * True iff `inner` ring lies strictly inside `outer` ring.
 *
 * Delegates to the shared {@link ringStrictlyContains} predicate (単一の真実源,
 * the same boundary-robust nesting test that backs U06's hole↔outer invariant and
 * U26 split re-parenting in knife/proposal). A lone `inner[0]` vertex probe was
 * fragile: after quantization a 飛び地/穴's first vertex frequently lands exactly
 * ON a shared seam boundary of the candidate outer/hole, where `pointInPolygon`
 * returns Boundary (not Inside) — so the old probe reported "not contained" for a
 * genuinely nested ring, and {@link nestRingsByContainment} would wrongly promote a
 * 穴/飛び地 to a top-level territory, collapsing the 直轄領 hierarchy (FR-24). The
 * robust predicate tests no-vertex-outside + no-edge-stretch-outside + has-real-
 * interior-inside, so an on-boundary seam vertex no longer fools it.
 */
function ringContains(outer: GeoRing, inner: GeoRing): boolean {
  return ringStrictlyContains(outer, inner);
}

/**
 * 輪ごとの親の添字を決める（無ければ undefined）。親は、種類（外周・穴）が違い、その輪を収める輪のうち、いちばん
 * 小さいもの。収まりの測り方は `contains` に任せる: 平面の輪は {@link nestRingsByContainment}、世界を一周する輪を
 * 含む面は `world-ring/world-area-ops.ts` が渡す。入れ子の決め方はここだけに置く（教訓 5.44）。
 */
export function parentsByContainment(
  rings: readonly { readonly isOuter: boolean; readonly size: number }[],
  contains: (outer: number, inner: number) => boolean,
): (number | undefined)[] {
  return rings.map((ring, i) => {
    let best: number | undefined;
    rings.forEach((candidate, k) => {
      if (candidate.isOuter === ring.isOuter) return; // parent must alternate kind.
      if (best !== undefined && candidate.size >= rings[best]!.size) return;
      if (contains(k, i)) best = k;
    });
    return best;
  });
}

/**
 * Re-parent raw rings into a valid 領土→穴→領土→… alternating hierarchy (FR-24) by
 * containment. Each ring's parent is the SMALLEST-area ring of the OPPOSITE kind
 * that strictly contains it; a ring with no opposite-kind container is a top-level
 * territory. Disjoint outer pieces with no containing ring all become top-level
 * territories — i.e. 飛び地 of the same 直轄領 (教訓 5.1). Pure; inputs unmutated.
 */
export function nestRingsByContainment(raws: readonly RawRing[]): Ring[] {
  return ringsUnder(raws, (outer, inner) => ringContains(raws[outer]!.coords, raws[inner]!.coords));
}

/** 収まりの測り方 `contains` で親を決め、記録の輪にする。 */
function ringsUnder(raws: readonly RawRing[], contains: (outer: number, inner: number) => boolean): Ring[] {
  // Planar area magnitude, for the "smallest enclosing" choice.
  const parents = parentsByContainment(raws.map((r) => ({ isOuter: r.isOuter, size: ringSizeX2(r) })), contains);

  const rings: Ring[] = [];
  for (const [i, r] of raws.entries()) {
    const parent = parents[i];
    const bestParent = parent === undefined ? undefined : raws[parent];
    const side = r.circling?.poleSide;
    if (r.isOuter) {
      rings.push(
        bestParent === undefined
          ? createTerritoryRing(r.id, r.vertexIds, undefined, side)
          : createTerritoryRing(r.id, r.vertexIds, bestParent.id, side),
      );
    } else if (bestParent === undefined) {
      // A hole with no containing territory would be an orphan; promote it to a
      // top-level territory rather than drop it (教訓 5.1 片落とし禁止 + keeps
      // alternation valid). U06 output should not produce this, but we never throw
      // away a piece.
      rings.push(createTerritoryRing(r.id, r.vertexIds, undefined, side));
    } else {
      rings.push(createHoleRing(r.id, r.vertexIds, bestParent.id, side));
    }
  }
  return rings;
}

/**
 * 多角形の集まり `area` の輪を、片の順・片の中の輪の順に積み（片の 0 番の輪が外周）、
 * {@link nestRingsByContainment} で入れ子に組む。輪ごとに、輪の id を `nextRingId` で振ってから、
 * 頂点の id を `vertexIdsOf` で決める（採番の順を呼び手の間で揃える）。輪が 1 つも無ければ空。
 * 同じ地物の形を組み直すときは、組み直す前の輪を `prior` で渡す（輪の id を残す。{@link keepRingIds}）。
 */
export function nestPolygonRings(
  area: GeoMultiPolygon,
  nextRingId: () => RingId,
  vertexIdsOf: (ring: GeoRing) => readonly VertexId[],
  prior: readonly PriorRing[] = [],
): Ring[] {
  const raws: RawRing[] = [];
  for (const poly of area) {
    poly.forEach((ring, index) => {
      raws.push({ id: nextRingId(), vertexIds: vertexIdsOf(ring), coords: ring, isOuter: index === 0 });
    });
  }
  return nestRingsByContainment(keepRingIds(raws, prior));
}

/**
 * {@link nestPolygonRings} の、世界を一周する輪を含む面の版。輪の種類と極の側を記録に書く。穴の親はその片の外周、
 * 飛び地の親はそれを収める穴。極に触れる普通の輪は、{@link alignedCorners} の並びで書く。書けない輪があれば undefined。
 * 点が 0 個の外周（世界の全部）は、記録がまだ受け付けないので、書けない輪に数える。
 */
export function nestWorldRings(
  area: WorldArea,
  nextRingId: () => RingId,
  vertexIdsOf: (ring: GeoRing) => readonly VertexId[],
  prior: readonly PriorRing[] = [],
): Ring[] | undefined {
  const raws: RawRing[] = [];
  const worldRings: WorldRing[] = [];
  /** 輪ごとの、その片の外周の添字。 */
  const outerOf: number[] = [];
  for (const { outer, holes } of area) {
    if (isWholeWorldRing(outer)) return undefined;
    const outerAt = raws.length;
    for (const ring of [outer, ...holes]) {
      const circles = ring.kind === WORLD_RING_KIND.Circling;
      const coords = circles ? ring.points : alignedCorners(ring.points);
      if (coords === undefined) return undefined;
      raws.push({
        id: nextRingId(),
        vertexIds: vertexIdsOf(coords),
        coords,
        isOuter: ring === outer,
        ...(circles ? { circling: ring } : {}),
      });
      worldRings.push(ring);
      outerOf.push(outerAt);
    }
  }
  return ringsUnder(keepRingIds(raws, prior), (outer, inner) =>
    raws[inner]!.isOuter
      ? worldRingContainment(worldRings[outer]!, worldRings[inner]!) === RING_CONTAINMENT.Within
      : outer === outerOf[inner],
  );
}

/**
 * Build ONE 直轄領 末端地物 形状 from the difference multi-polygon. Mints a vertex per
 * distinct quantized node (shared between rings that meet at the same node) and a
 * ring per piece-ring. EVERY piece / ring is materialised (片落とし禁止, 教訓 5.1).
 *
 * `difference` は 1 つの連続の枠の座標で渡す（`buildDirectDomainForLeaf` が整列して差分した
 * 結果）。**畳むのは保存する頂点だけ**で（代表区間 [-180,180)。技術方針 R3）、輪の入れ子は
 * 渡された連続の座標のまま組む（B90）。
 *
 * 既にある直轄領を削るときは、削る前の輪を `prior` で渡す（輪の id を残す。{@link keepRingIds}）。
 *
 * Returns `undefined` only if the input holds no usable ring (an empty difference
 * — the caller decides "no 直轄領" before calling, so this is a defensive guard).
 */
export function buildDirectDomainShape(
  difference: GeoMultiPolygon,
  ids: DirectDomainIdPorts,
  reuseVertices: readonly Vertex[] = [],
  prior: readonly PriorRing[] = [],
): BuiltDirectDomainShape | undefined {
  return builtShape(ids, reuseVertices, (vertexIdsOf) => nestPolygonRings(difference, ids.nextRingId, vertexIdsOf, prior));
}

/** {@link buildDirectDomainShape} の、世界を一周する輪を含む面の版（{@link nestWorldRings}）。 */
export function buildWorldDomainShape(
  difference: WorldArea,
  ids: DirectDomainIdPorts,
  reuseVertices: readonly Vertex[] = [],
  prior: readonly PriorRing[] = [],
): BuiltDirectDomainShape | undefined {
  return builtShape(ids, reuseVertices, (vertexIdsOf) => nestWorldRings(difference, ids.nextRingId, vertexIdsOf, prior));
}

/** 輪の点に頂点を当てながら `nest` で輪を組み、形と、その形が引く頂点を返す。 */
function builtShape(
  ids: DirectDomainIdPorts,
  reuseVertices: readonly Vertex[],
  nest: (vertexIdsOf: (ring: GeoRing) => readonly VertexId[]) => Ring[] | undefined,
): BuiltDirectDomainShape | undefined {
  const vertices: Vertex[] = [];
  const byCoord = new Map<string, VertexId>();
  // **同じ座標に居た頂点の id を使い回す**（B39 の手直しで入れた）。分け残しを作るとき
  // （所属変更・読み込みの修復・追加の後始末。`promote.ts` の `buildDirectDomainForLeaf`）は元の面の
  // 頂点を渡すので、分け残しの外周は元の頂点 id のまま残り、元の面と境を共有していた隣との
  // 共有が切れない。新しく生まれる角だけを採番する。渡さなければ全部を新しく採番する。
  // 鍵は畳んだ座標で作る（B107。経度 +180 で保存された頂点は、照合の座標 -180 と同じ鍵になる）。
  // 使い回す頂点の体は元のまま返す。同じ id の体が履歴の間で食い違わない（§5.103）。
  const reusable = new Map<string, Vertex>();
  for (const v of reuseVertices) {
    const key = vertexCoordKey(v.coordinate);
    if (!reusable.has(key)) reusable.set(key, v);
  }

  const mintRingVertices = (ring: GeoRing): VertexId[] => {
    const out: VertexId[] = [];
    for (const c of rewrapRing([...ring])) {
      const key = vertexCoordKey(c);
      let vid = byCoord.get(key);
      if (vid === undefined) {
        const reuse = reusable.get(key);
        if (reuse !== undefined) {
          vid = reuse.id;
          vertices.push(reuse);
        } else {
          vid = ids.nextVertexId();
          // 畳んで目盛りに揃える 1 本（`storedCoordinate`。B148 で写しを寄せた。量子化だけでは 180 に丸まり上がる）。
          vertices.push(createVertex(vid, storedCoordinate(c)));
        }
        byCoord.set(key, vid);
      }
      out.push(vid);
    }
    return out;
  };

  const rings = nest(mintRingVertices);
  if (rings === undefined || rings.length === 0) return undefined;
  return { shape: createShape(rings), vertices };
}

/**
 * {@link buildDirectDomainShape} が組み立てた形の **鍵**: 輪ごとの、種類・極の側・各点の座標と引く頂点 id。`mintedVertexIds`
 * （その組み立てで新しく振った頂点）の点は id を入れない（振り直すたびに変わるので比べない）。輪の id も入れない。
 * 輪の始まりと輪の並びは揃えてから比べる（集合演算の出力の並びの違いを違いと読まない）。2 つの組み立ての鍵が
 * 同じなら、座標も、使い回した頂点の id も同じ。純粋。
 */
export function builtDirectDomainShapeKey(
  shape: Shape,
  vertices: readonly Vertex[],
  mintedVertexIds: ReadonlySet<VertexId>,
): string {
  const bodies = new Map(vertices.map((v) => [v.id, v] as const));
  const rings = shape.rings.map((ring) => {
    const points = ring.vertexIds.map((vid) => {
      const body = bodies.get(vid);
      const q = body === undefined ? undefined : quantizeCoordinate(body.coordinate);
      return JSON.stringify([q?.lon ?? null, q?.lat ?? null, mintedVertexIds.has(vid) ? null : idToString(vid)]);
    });
    return JSON.stringify([ring.kind, ring.circlingSide ?? null, canonicalRingStart(points)]);
  });
  return JSON.stringify(rings.sort());
}

/** 輪の点の並びを、いちばん小さい点から始まるように回す（向きは変えない）。 */
function canonicalRingStart(points: readonly string[]): readonly string[] {
  if (points.length === 0) return points;
  let start = 0;
  points.forEach((p, i) => {
    if (p < points[start]!) start = i;
  });
  return [...points.slice(start), ...points.slice(0, start)];
}
