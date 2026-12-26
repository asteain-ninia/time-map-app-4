// 分割・穴あけでできる片（元の地物の側の形と、新しくできる地物の形）の輪を、**1 つの頂点の表**から組む。
//
// 分割の切り口も、穴あけの穴の縁も、2 つの地物が同じ線を引く。片ごとに頂点を採番すると、同じ点に別々の id が
// 付き、後で片方の頂点を動かしてももう片方が付いて来ない（隙間か重なりができる。穴あけの B281）。だから片の輪は
// 全部、この 1 本で組む（分割は `knife/proposal.ts`、穴あけは `drill/proposal.ts`。教訓 §5.44・§5.94）。
// 合体（結合）の結果の形（和の 1 つの片）も同じ 1 本で組み、旧→新の対応表も同じ `buildRemap` で作る
// （`merge/proposal.ts`。表を 1 つだけ渡す）。
//
// 純粋。id の採番は渡された口に任せる（やり直しは記録した id を再生する。教訓 5.20）。

import { type WorldCoordinate } from './coordinate';
import type { LeafFeature } from './feature';
import type { GeoMultiPolygon } from './geometry/types';
import type { RingId, VertexId } from './ids';
import { nestPolygonRings, nestWorldRings } from './promotion/direct-domain';
import type { PriorRing } from './promotion/ring-identity';
import { createShape, type Shape } from './ring';
import type { VertexRemap } from './shared-vertex';
import { createVertex, type Vertex } from './vertex';
import { freshBodyCoordinate, type VertexSeed } from './vertex-reuse';
import { vertexCoordKey } from './vertex-weld';
import { shapeKeepsWorldLand } from './world-ring/world-land';
import type { WorldArea } from './world-ring/world-ring';

/** 片の輪を組むのに要る採番の口。 */
export interface PieceIdPorts {
  readonly nextVertexId: () => VertexId;
  readonly nextRingId: () => RingId;
}

/**
 * 量子化座標のキー。経度は representative 分岐 [-180,180) に畳んでから量子化する
 * (FR-95): 分割・穴あけの幾何は target 外環の参照経度へ全入力を anchor して連続フレーム
 * (>180° を取り得る) で boolean 演算するため、シームを跨ぐ辺は boolean 出力上 190° の
 * ような連続値になり得る (split-geometry.ts / drill-geometry.ts の alignMultiPolygon。結合の
 * 和も同じく連続フレームで演算する)。
 * 一方、旧頂点ストアは representative (例 −170°) で格納されている。periodic に同一の点
 * (190° と −170°) が同じキーに落ちるよう先に正規化することで、旧→新対応 (buildRemap)
 * と頂点重複集約が world-turn ズレで取りこぼされないようにする。旧頂点は既に
 * representative なので正規化は恒等。
 *
 * 実装は U11 溶接キー {@link vertexCoordKey} へ委譲 (申し送り根治): 旧私設キーは
 * quantize が経度をちょうど +180 へ丸め上げるケースで非冪等 (179.99999996→"180,…" /
 * −180→"−180,…" が別キー) だった。三重 fold (normalize→quantize→normalize) の単一
 * 真実源に畳むことでシーム境界でも同一点が同一キーに落ちる。
 */
export function pieceCoordKey(c: WorldCoordinate): string {
  return vertexCoordKey(c);
}

/**
 * 片が共有する頂点の表。同じ座標の鍵は、どの片でも同じ頂点 id に解決する（Codex H2: 片ごとの表は、1 つの
 * 継ぎ目の点に別々の id を採番し、id での共有を黙って切っていた）。頂点の体は、最初に届いた片が 1 度だけ
 * `vertices` へ入れる（片落とし禁止 教訓5.1。重複なし）。
 */
export interface VertexPool {
  /** coordKey → minted VertexId, shared across every piece (seam identity). */
  readonly byKey: Map<string, VertexId>;
  /** Every minted Vertex, each materialised once across all pieces. */
  readonly vertices: Vertex[];
}

export function createVertexPool(): VertexPool {
  return { byKey: new Map(), vertices: [] };
}

/**
 * 面情報 `target` が引いている頂点を、量子化した座標の鍵ごとに集める（輪の並びの順。同じ id は 1 度だけ）。
 * 解決できない id は飛ばす（分割・穴あけの可否の検査が見る）。{@link VertexSeed} を作る材料。
 */
export function groupVerticesByKey(
  target: LeafFeature,
  store: ReadonlyMap<VertexId, Vertex>,
): Map<string, Vertex[]> {
  const byKey = new Map<string, Vertex[]>();
  const seen = new Set<VertexId>();
  for (const ring of target.shape.rings) {
    for (const vid of ring.vertexIds) {
      if (seen.has(vid)) continue;
      seen.add(vid);
      const vertex = store.get(vid);
      if (vertex === undefined) continue;
      const key = pieceCoordKey(vertex.coordinate);
      const list = byKey.get(key);
      if (list === undefined) byKey.set(key, [vertex]);
      else list.push(vertex);
    }
  }
  return byKey;
}

export interface BuiltPieceShape {
  readonly shape: Shape;
  /** Coordinate (quantized) → vertex id this piece referenced, for old→new remap matching. */
  readonly byCoord: ReadonlyMap<string, VertexId>;
}

/**
 * 輪の点の並び `ring` に頂点の id を当てる。元の頂点と同じ点は（使い回せるなら）元の id と体、ほかは新しい id。`pool` を
 * 共有する輪どうしは、同じ点に同じ id を引く。引いた鍵は `byCoord` に足す。世界を一周する輪を含む面の計算
 * （`world-ring/world-area-ops.ts`）の結果の輪も、点の並びをそのまま渡せる。
 */
export function pieceVertexIds(
  ring: readonly WorldCoordinate[],
  nextVertexId: () => VertexId,
  pool: VertexPool,
  existing: VertexSeed,
  byCoord: Map<string, VertexId>,
): VertexId[] {
  const out: VertexId[] = [];
  for (const c of ring) {
    const key = pieceCoordKey(c);
    let vid = pool.byKey.get(key);
    if (vid === undefined) {
      const reuse = existing.reuse.get(key);
      if (reuse !== undefined) {
        // 座標の変わらない元の頂点は、id も体もそのまま使う（B136）。新しい id に作り直すと、
        // その頂点を共有する隣の地物を全部その id へ付け替えることになり、形の変わらない隣に
        // 「頂点の id だけ違う錨」が立つ。体を元のままにするのは、隣の錨が持つ体と同じ座標を
        // 保つため（量子化し直した体を同じ id で入れると、座標のばらつきとして検出される）。
        vid = reuse.id;
        pool.byKey.set(key, vid);
        pool.vertices.push(reuse);
      } else {
        // First time this physical coordinate is seen on ANY piece: mint once.
        vid = nextVertexId();
        pool.byKey.set(key, vid);
        // 畳んで目盛りに揃える（boolean 演算が出す 190° などの連続の値は保存しない。B148）。元の頂点と同じ
        // 点なら、その経度の表記を保つ（B344。`freshBodyCoordinate`）。
        pool.vertices.push(createVertex(vid, freshBodyCoordinate(existing, key, c)));
      }
    }
    byCoord.set(key, vid);
    out.push(vid);
  }
  return out;
}

/**
 * Build a {@link Shape} from a piece's GeoMultiPolygon, minting a vertex per ring
 * coordinate and a ring id per ring, then RE-PARENTING the rings into a valid
 * 領土→穴→領土→… alternating hierarchy (FR-24 / FR-91) by CONTAINMENT — not by the
 * raw boolean output index. EVERY piece and EVERY ring is materialised (片落とし
 * 禁止, 教訓5.1).
 *
 * FR-91 reorganization is realised here, not assumed:
 *   - (a) A穴 the cut crossed comes back from U06 as a concavity of an outer ring
 *     (not a hole ring) on each side — it is automatically a territory boundary.
 *   - (b) An enclave that sat inside a destroyed hole comes back as its OWN outer
 *     polygon piece; containment re-parenting finds it sits inside NO surviving
 *     hole, so it stays a top-level territory — i.e. promoted one level (穴 → 外周
 *     直下) exactly as FR-91 requires.
 *   - (c) An UNTOUCHED hole comes back as a hole ring; an UNTOUCHED enclave inside
 *     it comes back as a separate outer piece. Containment re-parenting nests the
 *     enclave back INSIDE that hole (territory→hole→territory), restoring the
 *     parent-child relationship the flat boolean output cannot express.
 *
 * 入れ子は分け残しと同じ {@link nestRingsByContainment} が輪全体で決める（B109。1 点で見ると、先頭の頂点が
 * 外周に接する穴が最上位の領土になる）。向きは U06 を信頼し、作り直さない。
 *
 * Vertex IDs are minted from a SHARED `pool` (a coordKey→VertexId registry common
 * to EVERY piece) so a coordinate lying on the shared SEAM (分割の切り口・穴あけの穴の縁) resolves to
 * the SAME VertexId on both features. The returned per-piece `byCoord` records which keys this piece
 * referenced, for the old→new remap match — ids in it are the shared pool's ids.
 *
 * `existing` の `reuse` にある鍵は、元の頂点の id と体をそのまま使う。無い鍵は新しい id を採番する。
 *
 * 同じ地物のまま続く片は、元の輪を `prior` で渡す（輪の id を残す。`promotion/ring-identity.ts`）。
 */
export function buildPieceShape(
  area: GeoMultiPolygon,
  ids: PieceIdPorts,
  pool: VertexPool,
  existing: VertexSeed,
  prior: readonly PriorRing[] = [],
): BuiltPieceShape {
  // Keys this piece referenced → their (shared-pool) ids, for old→new remap match.
  const byCoord = new Map<string, VertexId>();
  const mintRingVertices = (ring: readonly WorldCoordinate[]): VertexId[] =>
    pieceVertexIds(ring, ids.nextVertexId, pool, existing, byCoord);

  // Mint ids + vertices for every ring, then re-parent by containment into the alternating hierarchy
  // (FR-24 / FR-91).
  const rings = nestPolygonRings(area, ids.nextRingId, mintRingVertices, prior);
  return { shape: createShape(rings), byCoord };
}

/**
 * {@link buildPieceShape} の、世界を一周する輪を含む面の版。輪の種類と極の側は計算の結果が決める。書けない輪があるか、
 * できた形を読み直した土地が `area` と違えば undefined。`pool` には、この片が引く頂点の体が全部入っている。
 */
export function buildWorldPieceShape(
  area: WorldArea,
  ids: PieceIdPorts,
  pool: VertexPool,
  existing: VertexSeed,
  prior: readonly PriorRing[] = [],
): BuiltPieceShape | undefined {
  const byCoord = new Map<string, VertexId>();
  const rings = nestWorldRings(
    area,
    ids.nextRingId,
    (ring) => pieceVertexIds(ring, ids.nextVertexId, pool, existing, byCoord),
    prior,
  );
  const shape = rings === undefined ? undefined : createShape(rings);
  return shape !== undefined && shapeKeepsWorldLand(shape, pool.vertices, area) ? { shape, byCoord } : undefined;
}

/**
 * Build the old→new vertex remap by matching each ORIGINAL target vertex's
 * quantized coordinate to a vertex at the same grid node on any rebuilt piece.
 * A vertex that survived (its coordinate appears in a new ring) maps to the new id;
 * an old vertex with no surviving coordinate (e.g. an unrelated corner consumed by
 * the boolean op) is simply absent — U11 leaves absent ids as-is (FR-95 引き継ぎは対応が
 * ある頂点のみ). The map repoints shared citations onto the new vertices so共有関係が
 * 新頂点へ転写される.
 *
 * 座標の変わらない頂点は id をそのまま使う（{@link VertexSeed} の `reuse`）ので、普通はこの表は空になる。
 * 入るのは、同じ座標に重なっていた別の古い id を先の id へ畳む対応と、後ろの錨に出てくるので新しい id にした
 * 頂点の対応だけ（自分自身への対応は入れない。入れると隣の履歴が「付け替えがある」と見て錨を立てる。B136）。
 */
export function buildRemap(
  originalStore: ReadonlyMap<VertexId, Vertex>,
  targetVertexIds: Iterable<VertexId>,
  byCoordSides: readonly ReadonlyMap<string, VertexId>[],
): VertexRemap {
  const remap = new Map<VertexId, VertexId>();
  for (const oldId of targetVertexIds) {
    const old = originalStore.get(oldId);
    if (old === undefined) continue;
    const key = pieceCoordKey(old.coordinate);
    for (const byCoord of byCoordSides) {
      const newId = byCoord.get(key);
      if (newId !== undefined) {
        if (newId !== oldId) remap.set(oldId, newId);
        break;
      }
    }
  }
  return remap;
}
