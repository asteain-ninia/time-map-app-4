// U27 — 穴あけ編集案組み立て (FR-45 / FR-94 / FR-59 / FR-57).
//
// Pure domain logic that turns a geometric {@link DrillGeometry} + the新地物の初期
// プロパティ into ONE indivisible {@link DrillEditProposal} for U13 (spec §実装方針 /
// FR-59 完全状態の一体編集). The proposal bundles, as a single value:
//   - the元末端地物への穴形成: the SAME feature id / parent / attributes / anchors の
//     同一性を保ったまま形状だけが「穴を含む形状」へ変化 (FR-45 同一性保持),
//   - the新独立末端地物: a fresh id, the carved region as its領土リング, and上位領域を
//     元末端地物から初期継承 (FR-45 上位領域の初期継承),
//   - every newly-minted vertex BOTH features reference (教訓5.20 依存データも保存),
//   - the touched feature ids for symmetric notify (教訓5.23).
//
// **穴の縁は、2 つの地物が同じ頂点で引く**（B281。分割の切り口と同じ決まり）。穴のあいた元の地物の形と、新しく
// できた地物の形は、1 つの頂点の表から組む（`piece-vertices.ts`。分割と同じ 1 本）。範囲が元の地物の外周に内側
// から接するときは、その角・辺を共有する隣の面情報とも同じ頂点を引くように、分割と同じ材料（旧→新の対応表と、
// 元の辺の途中の切り口）を編集案に載せる。
//
// 対概念分離 (教訓2.10 / 5.25 / 5.30): this assembler ALWAYS yields BOTH a holed
// original AND a new feature — it has NO path that produces "形状編集のみ" (that is
// U25's job, FR-23). The new feature id is minted exactly once; redo replays the
// recorded id rather than re-minting (教訓5.20) — the id lives in the returned
// snapshot as plain data.
//
// 集約地物は受け取らない (FR-35 / 教訓5.25): assembly takes a {@link DrillGeometry},
// which is only produced for a leaf target by `drill-geometry`'s gate, AND the
// `target` field is typed as {@link LeafFeature}.

import {
  createLeafFeature,
  newFeatureOptional,
  type LeafFeature,
  type NewFeatureProperties,
} from '../feature';
import { createEditProposal, type EditProposal } from '../consistency/index';
import { wrapLonDeg } from '../geo/longitude';
import { QUANTIZE_SCALE } from '../geometry/quantize';
import { toSplitSharedEdgeCut, type SplitSharedEdgeCut } from '../knife/proposal';
import { priorRingsOf } from '../promotion/ring-identity';
import {
  buildPieceShape,
  buildRemap,
  buildWorldPieceShape,
  createVertexPool,
  groupVerticesByKey,
  pieceCoordKey,
  type BuiltPieceShape,
} from '../piece-vertices';
import type { TimePoint } from '../time/time-point';
import type { FeatureId, VertexId, ShapeToolIdPorts } from '../ids';
import { isAlternationValid, type Shape } from '../ring';
import type { VertexRemap } from '../shared-vertex';
import { type Vertex, type VertexStore } from '../vertex';
import { REUSE_ALWAYS, seedFromGroups, type VertexReuseCheck, type VertexSeed } from '../vertex-reuse';
import { isPole } from '../world-ring/pole-corner';
import { pointsOf } from '../world-ring/world-ring';
import type { CirclingDrillGeometry, DrillGeometry } from './drill-geometry';

// ---------------------------------------------------------------------------
// 形を組むときの種（元の頂点のどれを、id と体のまま使うか）
// ---------------------------------------------------------------------------

/**
 * 元の地物の頂点 `groups` に、範囲の点が吸着した既存の頂点を足す（元の地物が同じ位置に頂点を持たないときだけ）。吸着した
 * 頂点も元の頂点と同じ判定で使い回すので、使い回せなければ、その頂点を引く隣の面も新しい頂点へ付け替わる。
 */
function withSnappedVertices(
  groups: ReadonlyMap<string, readonly Vertex[]>,
  snapped: readonly VertexId[],
  store: VertexStore,
): ReadonlyMap<string, readonly Vertex[]> {
  const out = new Map(groups);
  for (const id of snapped) {
    const vertex = store.byId.get(id);
    if (vertex === undefined) continue;
    const key = pieceCoordKey(vertex.coordinate);
    if (!out.has(key)) out.set(key, [vertex]);
  }
  return out;
}

/**
 * 穴あけの 2 つの形（穴のあいた元の地物・新しくできた地物）を組むときの種。
 *
 * - **元の地物だけが引く頂点**（新しくできた地物の形に出てこない座標。穴に触れない外周など）は、元の頂点の id と
 *   体をそのまま使う。元の地物は同じ地物のまま続くので、後の年の記録に出てくる頂点でも付け替えない（隣の面情報
 *   との共有も、形の変わらない隣の歴史の錨も、そのまま）。同じ座標に元の頂点が 2 つ以上あれば、先の 1 つ。
 * - **新しくできた地物も引く頂点**（範囲が元の外周の角に重なる・元の頂点が範囲の辺に乗る）は、分割で新しい片が
 *   元の頂点を使い回すときと同じ判定に通す（{@link seedFromGroups}。後ろの錨に出てこず、体が量子化の目盛りの上に
 *   あるものだけ）。使い回さない座標には新しい id を採番し、元の頂点からの対応を {@link buildRemap} が作る。
 *
 * `newKeys` は新しくできた地物の形に出てくる座標の鍵。純粋。
 */
function buildDrillSeed(
  groups: ReadonlyMap<string, readonly Vertex[]>,
  newKeys: ReadonlySet<string>,
  reusable: VertexReuseCheck,
): VertexSeed {
  const sharedWithNew = new Map<string, readonly Vertex[]>();
  const reuse = new Map<string, Vertex>();
  for (const [key, vertices] of groups) {
    if (newKeys.has(key)) sharedWithNew.set(key, vertices);
    else reuse.set(key, vertices[0]!);
  }
  for (const [key, vertex] of seedFromGroups(sharedWithNew, reusable).reuse) reuse.set(key, vertex);
  return { reuse, originals: groups };
}

/** 2 つの頂点を、目盛り 1 つの内で同じ点と見る幅（度。{@link unsharedHoleVertex}）。 */
const NEAR_DEG = 1.5 / QUANTIZE_SCALE;

/**
 * 極の線の途中の点（輪の両隣も極の点）。極は 1 つの点で、極の線は国境ではない。180 度未満の間隔でつなぐ点は、極の線が
 * 長いほうの形にだけできる（`world-ring/pole-corner.ts`）。国境の端の極の点は、片方の隣が極でないので入らない。
 */
function poleLineFills(shapes: readonly Shape[], vertices: readonly Vertex[]): ReadonlySet<VertexId> {
  const poles = new Set(vertices.filter(({ coordinate }) => isPole(coordinate)).map(({ id }) => id));
  return new Set(shapes.flatMap(({ rings }) => rings.flatMap(({ vertexIds }) => vertexIds.filter((id, i) =>
    [id, vertexIds.at(i - 1)!, vertexIds[(i + 1) % vertexIds.length]!].every((at) => poles.has(at))))));
}

/**
 * **穴の縁を 2 つの地物が同じ頂点で引いていること**を確かめる（教訓 §5.94: 共有する点は 1 つの出どころから作り、
 * 突き合わせる）。2 つの形は別々の集合演算の結果を同じ頂点の表に通して組むので、同じ点の座標が目盛り 1 つでも
 * 食い違うと、黙って別々の頂点になる。共有していない頂点があれば、その説明を返す。無ければ undefined。
 *
 * - 元の地物の形だけにある座標は、元の頂点（穴に触れない外周など）か、範囲が元の辺に外から接しただけの点で
 *   なければならない。接しただけの点は、元の辺の途中の切り口で、新しくできた地物の頂点が目盛り 1 つの内に無い。
 * - 新しくできた地物の形だけにある座標は、元の外周・穴の上の点（元の頂点か、元の辺の途中の切り口）でなければ
 *   ならない（範囲の辺が元の外周に沿う所。そこには元の地物の境が残らない）。
 * - 土地を `world` に持つ計算（`onWorld`）の結果では、極の線の途中の点（{@link poleLineFills}）は突き合わせない。
 *
 * 「元の頂点か」は、鍵が同じか、元の頂点の体と目盛り 1 つの内で同じ点かで見る。体が量子化の目盛りの外にある
 * 元の頂点（B148 の直しより前に保存したファイル）は、目盛りのちょうど境にあると、集合演算を通った座標の鍵が
 * 元の頂点の鍵と隣の目盛りに分かれることがある。その頂点は穴の縁ではなく元の外周の点なので、断らない（形を
 * 組む側は、この頂点を今までどおり新しい頂点に作り直す）。
 */
function unsharedHoleVertex(
  holed: BuiltPieceShape,
  made: BuiltPieceShape,
  groups: ReadonlyMap<string, readonly Vertex[]>,
  sharedEdgeCuts: readonly SplitSharedEdgeCut[],
  vertices: readonly Vertex[],
  onWorld: boolean,
): string | undefined {
  const cutKeys = new Set(sharedEdgeCuts.map((cut) => pieceCoordKey(cut.cutCoordinate)));
  const bodies = new Map(vertices.map((v) => [v.id, v]));
  const near = (id: VertexId, others: Iterable<Vertex | undefined>): boolean => {
    const at = bodies.get(id)?.coordinate;
    if (at === undefined) return false;
    for (const other of others) {
      if (
        other !== undefined &&
        Math.abs(other.coordinate.lat - at.lat) <= NEAR_DEG &&
        Math.abs(wrapLonDeg(other.coordinate.lon - at.lon)) <= NEAR_DEG
      ) {
        return true;
      }
    }
    return false;
  };
  const atOriginal = (key: string, id: VertexId): boolean => groups.has(key) || near(id, [...groups.values()].flat());
  const touchesOnly = (key: string, id: VertexId): boolean =>
    cutKeys.has(key) && !near(id, [...made.byCoord.values()].map((other) => bodies.get(other)));
  const fills = onWorld ? poleLineFills([holed.shape, made.shape], vertices) : new Set<VertexId>();
  for (const [key, id] of holed.byCoord) {
    if (made.byCoord.has(key) || atOriginal(key, id) || touchesOnly(key, id) || fills.has(id)) continue;
    return `a hole vertex at ${key} is not shared with the new feature`;
  }
  for (const [key, id] of made.byCoord) {
    if (holed.byCoord.has(key) || cutKeys.has(key) || atOriginal(key, id) || fills.has(id)) continue;
    return `a new-feature vertex at ${key} is not shared with the drilled feature`;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// DrillEditProposal (spec §成果物)
// ---------------------------------------------------------------------------

/**
 * The indivisible 穴あけ編集案 for U13 (spec §実装方針 / FR-94). Carries the
 * 元末端地物への穴形成 + 新独立末端地物の生成 + 新頂点 as ONE value; U13 confirms ALL of
 * it as a single undo unit (FR-73 / FR-94). 部分確定禁止 (FR-59): every field applies
 * together.
 */
export interface DrillEditProposal {
  /** The original feature kept whole (SAME id; only its shape changes — FR-45). */
  readonly originalFeatureId: FeatureId;
  /** The元末端地物's new shape: the original area with the region as a穴 (FR-45). */
  readonly holedShape: Shape;
  /** The newly-created独立末端地物 (fresh id; FR-45). */
  readonly newFeature: LeafFeature;
  /**
   * The上位領域 the new feature initially inherited from the original末端地物 (FR-45).
   * `undefined` ⇔ the original was top-level, so the new feature is also top-level
   * (FR-39「最上位フラグ真＝親なし」の同値を満たす; 教訓5.18 「親なし」を明示状態として扱う).
   */
  readonly inheritedParentId: FeatureId | undefined;
  /** Every newly-minted vertex BOTH features reference (教訓5.20 依存データ). */
  readonly vertices: readonly Vertex[];
  /**
   * 旧→新の頂点の対応表（分割と同じ材料。FR-95）。入るのは、新しくできた地物も引く元の頂点のうち、使い回さずに
   * 新しい id にしたものだけ（{@link buildDrillSeed}）。範囲が元の地物の中に収まっていれば空。
   */
  readonly vertexRemap: VertexRemap;
  /**
   * 範囲が元の外周・穴に接して、元の辺の途中にできた頂点（分割の切り口と同じ材料。FR-95）。その辺を共有する
   * 隣の面情報の辺にも同じ頂点を入れる。範囲が元の地物の中に収まっていれば空。
   */
  readonly sharedEdgeCuts: readonly SplitSharedEdgeCut[];
  /** Feature ids the command touches (原末端 + 新規 + 継承親); symmetric notify (教訓5.23). */
  readonly touchedFeatureIds: readonly FeatureId[];
}

export interface AssembleDrillInput {
  /** The original target leaf feature (its identity continues on the holed side). */
  readonly target: LeafFeature;
  /**
   * The vertex store BEFORE the drill (for reusing the target's UNCHANGED outer
   * boundary vertex ids on the holed side — 共有継続 / data整合 Option 1). Mirrors
   * {@link AssembleSplitInput}'s `store`.
   */
  readonly store: VertexStore;
  /** The geometry computed by `drill-geometry` (holed original + carved region). */
  readonly geometry: DrillGeometry;
  /** The new feature's initial properties (from U23's add入力フロー). */
  readonly newProperties: NewFeatureProperties;
  readonly ids: ShapeToolIdPorts;
  /** 範囲の点が吸着した既存の頂点（{@link withSnappedVertices}）。 */
  readonly snappedVertexIds?: readonly VertexId[];
  /**
   * 元の頂点を新しくできた地物が使い回してよいかの判定（`createVertexReuseCheck`。後ろの錨に出てくる id は使い
   * 回さない）。省略時は常に使い回す（後の錨が無い場面・テスト用）。
   */
  readonly reusable?: VertexReuseCheck;
}

type AssembleAnyDrillInput = Omit<AssembleDrillInput, 'geometry'> & {
  readonly geometry: DrillGeometry | CirclingDrillGeometry;
};

/**
 * Assemble the {@link DrillEditProposal} (spec §成果物 主関数). The holed side rebuilds
 * the ORIGINAL feature's shape (same id / parent / attributes / anchors continue —
 * FR-45 同一性保持); the carved region becomes a NEW leaf feature carrying the U23
 * properties and the original's parent (FR-45 上位領域初期継承). All minted vertices
 * from BOTH sides are bundled (教訓5.20). 2 つの形は 1 つの頂点の表から組むので、穴の縁の頂点は両方が同じ
 * id で引く（B281）。
 *
 * 上位領域の初期継承 (FR-45 / 受け入れ基準2): the new feature's parent is the
 * original's `parentId`. When the original is top-level (parentId absent), the new
 * feature is top-level too — we treat "親なし" as an explicit state (教訓5.18), never
 * a falsy short-circuit, so「最上位⇔親なし」(FR-39) holds for the new feature.
 *
 * 土地を `world` に持つ計算の結果は、記録に書けないか、穴の縁を共有できなければ undefined を返す（穴あけを断る）。
 * 平らな多角形の結果で共有できないのは作りの誤りなので、投げる。
 */
export function assembleDrillProposal(input: AssembleDrillInput): DrillEditProposal;
export function assembleDrillProposal(input: AssembleAnyDrillInput): DrillEditProposal | undefined;
export function assembleDrillProposal(input: AssembleAnyDrillInput): DrillEditProposal | undefined {
  const { target, store, geometry, newProperties, ids } = input;

  // 2 つの形を、1 つの頂点の表から組む（分割の片と同じ 1 本）。穴の縁の座標は、元の地物の穴リングでも新しく
  // できた地物の領土リングでも同じ頂点 id になる。元の地物を先に組む（穴に触れない外周の頂点は元の id のまま）。
  const groups = groupVerticesByKey(target, store.byId);
  const onWorld = 'world' in geometry;
  const newPoints = 'world' in geometry ? pointsOf(geometry.world.newRegion) : geometry.newRegion.flat(2);
  const newKeys = new Set<string>(newPoints.map(pieceCoordKey));
  const corners = withSnappedVertices(groups, input.snappedVertexIds ?? [], store);
  const existing = buildDrillSeed(corners, newKeys, input.reusable ?? REUSE_ALWAYS);
  const pool = createVertexPool();
  const prior = priorRingsOf(target.shape, (id) => store.byId.get(id)?.coordinate);
  const [builtHoled, builtNew] = 'world' in geometry
    ? [
        buildWorldPieceShape(geometry.world.holedOriginal, ids, pool, existing, prior),
        buildWorldPieceShape(geometry.world.newRegion, ids, pool, existing),
      ]
    : [
        buildPieceShape(geometry.holedOriginal, ids, pool, existing, prior),
        buildPieceShape(geometry.newRegion, ids, pool, existing),
      ];
  if (builtHoled === undefined || builtNew === undefined) return undefined;

  // 新しくできた地物も引く元の頂点のうち、新しい id にしたものの対応（分割と同じ材料）。元の地物だけが引く
  // 頂点は id を変えないので、対応に入れない。
  const sharedOldIds: VertexId[] = [];
  for (const [key, vertices] of corners) if (newKeys.has(key)) for (const v of vertices) sharedOldIds.push(v.id);
  const vertexRemap = buildRemap(store.byId, sharedOldIds, [builtHoled.byCoord, builtNew.byCoord]);
  const sharedEdgeCuts = geometry.edgeCuts.map((cut) => toSplitSharedEdgeCut(target.id, cut));
  const unshared = unsharedHoleVertex(builtHoled, builtNew, groups, sharedEdgeCuts, pool.vertices, onWorld);
  if (unshared !== undefined) {
    if (onWorld) return undefined;
    throw new Error(`drill: ${unshared} (B281)`);
  }

  // 上位領域の初期継承 (FR-45): the new feature's parent == the original's parent.
  // 記録の生の所属を写す（その年に上位領域が存在しなくても。B191 の計画の D8。
  // `editing/raw-parent-on-write.b191.test.ts`）。
  const inheritedParentId = target.parentId;

  const newFeatureId = ids.nextFeatureId();
  const optional = newFeatureOptional(inheritedParentId, newProperties.kindLabel);
  const newFeature = createLeafFeature(
    newFeatureId,
    newProperties.attributes,
    newProperties.color,
    builtNew.shape,
    optional,
  );

  // U07 / FR-24: BOTH rebuilt shapes MUST satisfy the領土→穴→領土→… alternation.
  // buildPieceShape builds it by containment so this holds by construction; we
  // assert it (教訓5.26: 確定前に同じサービスで検証) so a future change that breaks
  // alternation fails loudly rather than committing a broken shape (U07 validator).
  if (!isAlternationValid(builtHoled.shape) || !isAlternationValid(builtNew.shape)) {
    throw new Error('drill produced an invalid ring hierarchy (FR-24 alternation)');
  }

  return {
    originalFeatureId: target.id,
    holedShape: builtHoled.shape,
    newFeature,
    inheritedParentId,
    vertices: pool.vertices,
    vertexRemap,
    sharedEdgeCuts,
    touchedFeatureIds: touchedIds(target.id, newFeatureId, inheritedParentId),
  };
}

/** Touched ids: the original末端 + the new feature + the継承親 (if any), de-duplicated. */
function touchedIds(
  originalId: FeatureId,
  newId: FeatureId,
  parentId: FeatureId | undefined,
): FeatureId[] {
  const set = new Set<FeatureId>([originalId, newId]);
  if (parentId !== undefined) set.add(parentId);
  return [...set];
}

// ---------------------------------------------------------------------------
// U13 wiring — adapt DrillEditProposal → EditProposal<Snapshot> (FR-94)
// ---------------------------------------------------------------------------

/**
 * Adapt a {@link DrillEditProposal} into a U13 {@link EditProposal} (FR-94). The
 * anchored feature is the原末端地物 (its identity continues; FR-45 同一性保持); the
 * complete drill (穴形成 + 新地物生成 + 頂点) rides as the opaque snapshot (the proposal itself;
 * U13 never reads inside it, the host's `applyProposal` port unpacks it) so U13 confirms ALL of it
 * as ONE indivisible undo unit. `anchorTime` is the編集基準時刻
 * (現在選択時刻) the edit confirms at (supplied by the caller — UI 文脈優先 / FR-57;
 * U13/U09 record it as the feature's history anchor downstream, 同時刻があれば更新・
 * なければ新規追加 — spec §編集基準時刻).
 */
export function toEditProposal(
  proposal: DrillEditProposal,
  anchorTime: TimePoint,
): EditProposal<DrillEditProposal> {
  return createEditProposal(proposal.originalFeatureId, anchorTime, proposal);
}
