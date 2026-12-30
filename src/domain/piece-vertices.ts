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
import { restoreDroppedPoints, subdivideLongEdges } from './geo/long-edge';
import { intersection, isOk } from './geometry/index';
import { toCell } from './geometry/quantize';
import { resolveLeafShape } from './hierarchy/resolve-shape';
import type { GeoMultiPolygon } from './geometry/types';
import type { RingId, VertexId } from './ids';
import { nestPolygonRings, nestWorldRings } from './promotion/direct-domain';
import type { PriorRing } from './promotion/ring-identity';
import { createShape, type Shape } from './ring';
import type { VertexRemap } from './shared-vertex';
import { createVertex, type Vertex } from './vertex';
import { freshBodyCoordinate, type VertexReuseCheck, type VertexSeed } from './vertex-reuse';
import { alignMultiPolygon, LONGITUDE_PERIOD, referenceLonForMultiPolygon, storedCoordinateOnBranchOf } from './geo/seam';
import { endsOf, selectRingEnd, type RingEnds, vertexCoordKey } from './vertex-weld';
import { shapeKeepsWorldLand } from './world-ring/world-land';
import { operandArea, pointsOf, type WorldArea } from './world-ring/world-ring';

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
 * 実装は溶接の鍵 {@link vertexCoordKey} へ委譲する。
 */
export function pieceCoordKey(c: WorldCoordinate): string {
  return vertexCoordKey(c);
}

/**
 * 片が共有する頂点表。元の普通の輪の両端を除き、同じ座標の鍵はどの片でも同じ頂点 id に解決する（片ごとの表では、1 つの
 * 継ぎ目の点に別々の id が採番され、id による共有が暗黙のうちに分断されていた）。頂点データは、最初に
 * 処理した片が 1 度だけ `vertices` へ追加する（片落とし禁止 教訓5.1。重複なし）。
 */
export interface VertexPool {
  /** coordKey → minted VertexId, shared across every piece (seam identity). */
  readonly byKey: Map<string, VertexId>;
  /** 同じ座標であっても、元の輪の東西の端は別の頂点として引き継ぐ。 */
  readonly ends: RingEnds;
  readonly byEnd: Map<VertexId, VertexId>;
  /** 元の両端の付け替え先。両側の片だけで共有した端は、両端を持つほかの年の記録を変えないよう、元の番号のままにする。 */
  readonly endRemap: Map<VertexId, VertexId>;
  /** ほかの地物も引く端。切り口の両側で 1 つにまとめると、その地物との共有が外れる。 */
  readonly endsOfOthers?: ReadonlySet<VertexId>;
  /** 一周につなぐとき、片端だけを共有する隣の番号を優先する。 */
  readonly sharedEnd?: ReadonlyMap<string, Vertex>;
  /** 東西両方の頂点を残す場合に、片を元の輪と同じ経度の範囲に戻すための土地。 */
  readonly original?: GeoMultiPolygon;
  /** Every minted Vertex, each materialised once across all pieces. */
  readonly vertices: Vertex[];
}

export function createVertexPool(ends: RingEnds = new Map()): VertexPool {
  return { byKey: new Map(), ends, byEnd: new Map(), endRemap: new Map(), vertices: [] };
}

/** 一周につないだ輪では切り口も 1 つの頂点にする。隣の面や元の面のより新しい錨に
 * 両端が残るときは、付け替えで同じ頂点を 2 回通らないように元の輪の両端を保つ。 */
export function createCarvePool(
  target: LeafFeature,
  store: ReadonlyMap<VertexId, Vertex>,
  onWorld: boolean,
  reusable?: VertexReuseCheck,
): VertexPool {
  const ends = endsOf(target.shape, store);
  if (!onWorld) return createVertexPool(ends);
  if (!ends.size || !reusable?.retainedEnds) return createVertexPool();
  const shared = reusable.retainedEnds(target.id, new Set(ends.keys()));
  const sharedEnd = new Map<string, Vertex>();
  for (const id of shared.keys()) {
    const vertex = store.get(id)!;
    sharedEnd.set(pieceCoordKey(vertex.coordinate), vertex);
  }
  if (sharedEnd.size === shared.size) return { ...createVertexPool(), sharedEnd };
  const original = resolveLeafShape(target.shape, { byId: store });
  if (!original) return createVertexPool();
  const endsOfOthers = new Set([...shared].flatMap(([id, others]) => (others ? [id] : [])));
  return { ...createVertexPool(ends), endsOfOthers, original: alignMultiPolygon(original, referenceLonForMultiPolygon(original)) };
}

/**
 * 面情報 `target` が参照している頂点を、量子化した座標のキーごとに集める（輪の並び順。同じ id は 1
 * 度だけ）。解決できない id は飛ばす（分割・穴あけの可否検査で確認する）。{@link VertexSeed} を作るための元
 * データ。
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
 * 輪の点の並び `ring` に頂点 id を割り当てる。元の頂点と同じ点は（再利用できるなら）元の id と頂点データを使い、それ
 * 以外は新しい id を割り当てる。`pool` を共有する輪どうしは、同じ点に同じ id を参照する。解決した鍵は `byCoord` に
 * 追加する。世界を一周する輪を含む面の計算（`world-ring/world-area-ops.ts`）の結果の輪も、点の並びをそのまま渡せる。
 */
export function pieceVertexIds(
  ring: readonly WorldCoordinate[],
  nextVertexId: () => VertexId,
  pool: VertexPool,
  existing: VertexSeed,
  byCoord: Map<string, VertexId>,
): VertexId[] {
  const select = pool.ends.size > 0 ? selectRingEnd(ring, pool.ends) : undefined;
  const endAt = (c: WorldCoordinate, i: number): Vertex | undefined => {
    const original = existing.originals.get(pieceCoordKey(c))?.[0];
    return original && pool.ends.has(original.id) ? select?.(original, i) : undefined;
  };
  const endIds = pool.original && new Set(ring.map((c, i) => endAt(c, i)?.id));
  const used = new Set<VertexId>();
  const sideKey = (c: WorldCoordinate, key: string): string => `${key}/${String(toCell(c.lon))}`;
  const sides = pool.original && new Set(ring.map((c) => sideKey(c, pieceCoordKey(c))));
  return ring.map((c, i) => {
    const key = pieceCoordKey(c);
    const original = existing.originals.get(key)?.[0];
    const end = endAt(c, i);
    // 元の経度の範囲へ戻した切り口には、新しくできる東端と西端もある。片どうしで同じ側を共有する。同じ輪が反対の側も
    // 通るのでなければ、反対の側だけを通る片とも共有する。元から両端にある頂点（`end`）も同じ。
    const sided = sides !== undefined && !original;
    const poolKey = sided ? sideKey(c, key) : key;
    const across = (): VertexId | undefined => [LONGITUDE_PERIOD, -LONGITUDE_PERIOD]
      .map((turn) => sideKey({ lon: c.lon + turn, lat: c.lat }, key)).filter((side) => !sides!.has(side))
      .map((side) => pool.byKey.get(side)).find((id) => id !== undefined);
    const acrossEnd = (): VertexId | undefined => {
      const pair = existing.originals.get(key)!;
      if (endIds === undefined || pair.some(({ id: other }) => pool.endsOfOthers?.has(other))) return undefined;
      return pair.filter(({ id: other }) => !endIds.has(other)).map(({ id: other }) => pool.byEnd.get(other)).find((other) => other !== undefined);
    };
    const own = end && pool.byEnd.get(end.id);
    const shared = end && own === undefined ? acrossEnd() : undefined;
    if (end && shared !== undefined) pool.endRemap.set(end.id, end.id);
    const known = end ? own ?? shared : pool.byKey.get(poolKey) ?? (sided ? across() : undefined);
    let id = known;
    if (id === undefined || used.has(id)) {
      // B136・B344。再利用する頂点は体ごと、採番し直す頂点は経度の表記を引き継ぐ。
      const reuse = existing.reuse.get(key);
      const candidate = reuse && (end ?? pool.sharedEnd?.get(key) ?? reuse);
      const vertex = candidate && !used.has(candidate.id) ? candidate : createVertex(nextVertexId(),
        end ? storedCoordinateOnBranchOf(c, end.coordinate) : freshBodyCoordinate(existing, key, c));
      id = vertex.id;
      pool.vertices.push(vertex);
      if (known === undefined) {
        if (end) {
          pool.byEnd.set(end.id, id);
          pool.endRemap.set(end.id, id);
        }
        else pool.byKey.set(poolKey, id);
      }
    }
    used.add(id);
    // 輪が同じ位置を 2 回通るときは、先の頂点を表に残す。後の頂点は、元の番号を使えずに新しく作ったものがある。
    if (!byCoord.has(key)) byCoord.set(key, id);
    return id;
  });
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
 * {@link buildPieceShape} の、世界を一周する輪を含む面向けの版。輪の種類と極の側は計算結果によって決まる。
 * 記述できない輪があるか、生成した形状を読み直した領域が `area` と異なれば undefined を返す。`pool` には、この片が
 * 参照する頂点データがすべて含まれている。
 */
export function buildWorldPieceShape(
  area: WorldArea,
  ids: PieceIdPorts,
  pool: VertexPool,
  existing: VertexSeed,
  prior: readonly PriorRing[] = [],
): BuiltPieceShape | undefined {
  if (pool.original) {
    const corners = pool.original.flat(2);
    let west = Infinity, east = -Infinity;
    for (const { lon } of corners) {
      west = Math.min(west, lon);
      east = Math.max(east, lon);
    }
    const clipped = intersection(pool.original, operandArea(area, west, east));
    if (!isOk(clipped) || !clipped.result.length) return undefined;
    // 東西の端の辺の途中にも、両側に別々の頂点があることがある。先に、元の輪と同じ側へ戻す。片側だけに戻すと、もう片側の
    // 頂点が同じ位置の頂点へ付け替わり、両端を持つより新しい年の輪が同じ頂点を 2 回通る。
    const sided = restoreDroppedPoints(clipped.result, corners, { sameTurn: true });
    const planar = subdivideLongEdges(restoreDroppedPoints(sided, [...corners, ...pointsOf(area)]));
    const built = buildPieceShape(planar, ids, pool, existing, prior);
    return shapeKeepsWorldLand(built.shape, pool.vertices, area) ? built : undefined;
  }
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
  endRemap?: ReadonlyMap<VertexId, VertexId>,
): VertexRemap {
  const remap = new Map<VertexId, VertexId>();
  for (const oldId of targetVertexIds) {
    const old = originalStore.get(oldId);
    if (old === undefined) continue;
    const end = endRemap?.get(oldId);
    if (end !== undefined) {
      if (end !== oldId) remap.set(oldId, end);
      continue;
    }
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
