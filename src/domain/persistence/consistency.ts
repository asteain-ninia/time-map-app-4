// 読み込んだプロジェクトの中身の検査。形の検査（`schema.ts`）を通った後のデータを調べ、
// 見つけた誤りの一覧を返す。直すのは `repair.ts`。形・階層・時刻の判定は、それぞれの担当の関数に
// 任せる。
//
// - 地物が使う頂点が、自分の歴史の錨の頂点の表に無い
// - 所属の誤り（輪になっている・上位領域がどの年にも無い）
// - 末端地物に形が無い、または末端地物が下位領域を持つ
// - 同じ年に、末端地物どうしが重なる
// - 歴史の錨の時刻の順が正しくない
// - {@link INCONSISTENCY} の、そのほかの種類
//
// 年ごとの検査は、地図と同じく、その年に存在する地物で行う（`hierarchy/existence.ts`）。
// 下位領域が 1 つも無い年の集約地物は、その年に存在しないだけで、誤りではない。どの年にも存在しない
// 記録だけを、年を付けずに 1 件で返す（{@link neverExistingRecords}）。所属の誤りは、
// 存在しない地物の記録も含めて調べる。開いたときに知らせて直せるようにするためである。

import { FEATURE_KIND, referencedVertexIds, visibleFeatureName, type Feature, type LeafFeature } from '../feature';
import { assertNever } from '../assert-never';
import type { Calendar } from '../time/calendar';
import { compare, normalize } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import {
  existenceIndexOf,
  existsInSomeYear,
  firstOwnerHistories,
  existingSlice,
  recordedSliceAt,
  sliceVertexStore,
  type Slice,
  type SliceEntry,
} from '../hierarchy/existence';
import { buildForest, directChildIds, type Forest } from '../hierarchy/forest';
import { resolveOwnLeafArea, SHAPE_RESOLUTION_FAILURE, type ShapeResolution } from '../hierarchy/resolve-shape';
import { validateHierarchy } from '../hierarchy/validate';
import { createTerminalShapeCache, extractTerminalShape, extractTerminalShapes, type TerminalShapeCache } from '../spatial/terminals';
import { detectTerminalOverlaps, type OverlapPair, type TerminalShape } from '../spatial/overlap';
import type { GeoMultiPolygon } from '../geometry/types';
import { endTime, validateSeries } from '../anchor-series';
import { finishProcessSteps } from '../finish-steps';
import { validateRingHierarchy, type RingViolation } from '../ring-hierarchy';
import type { FeatureId, RingId, VertexId } from '../ids';
import { RING_KIND } from '../ring';
import { sameRecordedShape } from '../shape-record';
import { isZeroLengthVertexEdge } from '../shared-vertex';
import { ringCirclesWorld } from '../geo/long-edge';
import { firstRingFlaw, grownFlaw, NO_FLAWS, ringCoordinates } from '../geometry/ring-flaws';
import { idToString, stringTupleKey } from '../ids';
import { getVertex, type Vertex, type VertexStore } from '../vertex';
import { quantizedEqual } from '../geometry/index';
import type { DomainProject, FeatureHistory } from './serialize';
import { guestIdsOf, isOrphanHistory } from '../affiliation/own-series';
import { featureDisplayNameIn, latestRecordedNames } from '../editing/containing-history';
import { circlingRingFlaws } from '../world-ring/recorded-shape';
import { featureIdsInAnyAnchor } from '../affiliation/vanished-references';
import { detectUnsharedSeamSteps, UNSHARED_SEAM_DETAIL } from './consistency-seams';

export { UNSHARED_SEAM_DETAIL };

export const INCONSISTENCY = {
  MissingVertexReference: 'missing-vertex-reference',
  TreeTopology: 'tree-topology',
  ShapePreservation: 'shape-preservation',
  TerminalExclusion: 'terminal-exclusion',
  TimeConflict: 'time-conflict',
  AnchorSpatialOverlap: 'anchor-spatial-overlap',
  /** 持ち主の地物が、自分の歴史の錨のどれにも載っていない記録。 */
  OrphanHistory: 'orphan-history',
  /**
   * 末端地物の輪の入れ子が正しくない（親の無い穴・親からはみ出す穴・輪の交差など。
   * `validateRingHierarchy`）。知らせずに開くと、親の無い穴が通知なしに消えて、穴の無い形になる。
   */
  RingHierarchyInvalid: 'ring-hierarchy-invalid',
  /** 同じ地物の歴史が 2 本以上ある。編集のときに、どちらを変えればよいか決まらない。 */
  DuplicateOwnerHistory: 'duplicate-owner-history',
  /**
   * 同じ年に、同じ頂点 id が、歴史によって違う座標を持つ。まとめた頂点の表を作ると片方の座標が
   * 消えるので、その前に調べる。
   */
  VertexCoordinateDivergence: 'vertex-coordinate-divergence',
  /**
   * 頂点を共有できない組が、同じ頂点 id を使っている。共有できるのは、面情報どうしと
   * 線情報どうしだけである。アプリでは作らない形のため、直し方は出さない。頂点 id は年をまたいで
   * 同じ頂点を指すので、別の年どうしでも調べる。どの組かは `detail` に入る
   * （{@link FORBIDDEN_SHARED_VERTEX_DETAIL}）。
   */
  ForbiddenSharedVertex: 'forbidden-shared-vertex',
  /**
   * 歴史の錨に、持ち主ではない地物が載っている。歴史ごとに 1 件で、`featureIds` は持ち主、
   * 載っている地物の順。持ち主の居ない歴史は {@link INCONSISTENCY.OrphanHistory} で返す。
   */
  RecordOutsideOwnSeries: 'record-outside-own-series',
  /**
   * 見た目では境を共有しているのに、共有頂点でつながっていない（`consistency-seams.ts`）。
   * 地物の組と形ごとに 1 件で、`atTime` は最初に見つかった年。形は
   * `detail`（{@link UNSHARED_SEAM_DETAIL}）。知らせるだけで、直し方は出さない。
   */
  UnsharedSeam: 'unshared-seam',
  /** 保存済みの領土リングそのものの傷。修復ではなく知らせだけ。 */
  BrokenTerritoryRing: 'broken-territory-ring',
  /**
   * 普通の輪と記録されているのに、極を囲んで世界を一周する領土リング。手で書いたファイルや
   * 変換したファイルにだけあり、塗り・当たり判定・面積が正しく出ない。一周と記録された
   * 輪（`circlingSide`。技術方針 §6.27）は含めない。知らせるだけで、直し方は出さない。
   */
  WorldCirclingRing: 'world-circling-ring',
  /**
   * 隣り合う頂点が同じ位置にある線情報。確定では新しく作れないが、手で書いたファイルや、
   * 修復で頂点の位置をそろえた記録には残る。線が自分と交わることや、離れた頂点が同じ
   * 位置にあることは、誤りではない。知らせるだけで、直し方は出さない。
   */
  LineZeroLengthEdge: 'line-zero-length-edge',
} as const;

export type InconsistencyKind = (typeof INCONSISTENCY)[keyof typeof INCONSISTENCY];

/** 見つけた誤り 1 件。`detail` は、種類の中の細かい区別。 */
export interface Inconsistency {
  readonly kind: InconsistencyKind;
  readonly featureIds: readonly FeatureId[];
  readonly featureNames: readonly string[];
  /** 誤りのある年。年によらない誤りでは無い。 */
  readonly atTime?: TimePoint;
  /** 誤りのある期間。 */
  readonly timeRange?: { readonly start: TimePoint; readonly end: TimePoint | null };
  readonly detail?: string;
  /** 説明文の並びに依らず、修復を当てる前に同じ欠けを確認する材料。 */
  readonly missingVertexIds?: readonly VertexId[];
  /** 先頭の説明だけでなく、実際の輪と違反の組を持つ。 */
  readonly ringViolations?: readonly RingViolation[];
  /** 地物内で傷がある領土リングの ID。 */
  readonly ringId?: RingId;
}

export interface ConsistencyReport {
  /** 修復が必要な行が無いこと。通知だけの行では開くことを妨げない。 */
  readonly ok: boolean;
  readonly inconsistencies: readonly Inconsistency[];
  /** 記録を変えない知らせ。空の場合は省略し、修復の行とは別に保つ。 */
  readonly notices?: readonly Inconsistency[];
}

/** 地物の表示名の並び。 */
function namesOf(features: readonly Feature[], ids: readonly FeatureId[]): string[] {
  const byId = new Map<FeatureId, Feature>(features.map((f) => [f.id, f]));
  return ids.map((id) => {
    const feature = byId.get(id);
    // 名前の無い地物なら空の文字列、地物が見つからなければ id を返す。画面には、それぞれ
    // 「名前のない地物」「名前が分からない地物」と表示する。
    return feature === undefined ? idToString(id) : (visibleFeatureName(feature) ?? '');
  });
}

/**
 * ある年で有効な歴史の錨 1 つの、地物と頂点の表。頂点が存在するかは、その歴史の錨自身の表だけで
 * 調べる。全部の表をまとめると、ほかの歴史の同じ id の頂点のために、無いことが分からなくなる。
 */
interface SnapshotScope {
  readonly features: readonly Feature[];
  readonly vertices: VertexStore;
}

/** 頂点の無い地物を探す。 */
function detectMissingVertices(
  scopes: readonly SnapshotScope[],
  atTime: TimePoint,
  shapeIds: readonly number[],
  memo: SweepMemo | undefined,
): Inconsistency[] {
  const out: Inconsistency[] = [];
  for (const [i, scope] of scopes.entries()) {
    const id = shapeIds[i];
    // 名前だけが違う歴史の錨も、前と同じ形とみなして飛ばす。誤りのある歴史の錨は、
    // 飛ばさずに毎回報告する。
    if (id !== undefined && memo?.cleanMissingScopes.has(id) === true) continue;
    const before = out.length;
    for (const feature of scope.features) {
      const refs = referencedVertexIds(feature);
      const missing = refs.filter((vid) => !scope.vertices.byId.has(vid));
      if (missing.length > 0) {
        out.push({
          kind: INCONSISTENCY.MissingVertexReference,
          featureIds: [feature.id],
          featureNames: namesOf(scope.features, [feature.id]),
          atTime,
          detail: `missing:${missing.map(idToString).join(',')}`,
          missingVertexIds: missing,
        });
      }
    }
    if (id !== undefined && out.length === before) memo?.cleanMissingScopes.add(id);
  }
  return out;
}

/**
 * その年の地物。`existing` は存在する地物、`recorded` は記録にある地物。すべて存在する年は、
 * 同じオブジェクトになる。
 */
interface YearSlices {
  readonly existing: Slice;
  readonly recorded: Slice;
}

/** その年の 2 つのスナップショットを組み立てる（読み込みの検査と保存前の確認で共通に使う）。 */
function slicesAt(histories: readonly FeatureHistory[], atTime: TimePoint, calendar: Calendar): YearSlices {
  // 同じ持ち主の歴史が 2 本あるときは、先の 1 本だけを見る。画面と確定も先の 1 本を使い、
  // 修復でも先の 1 本が残る。
  const recorded = recordedSliceAt(firstOwnerHistories(histories), atTime, calendar);
  return { existing: existingSlice(recorded), recorded };
}

/**
 * 所属の誤りを探す。存在しない地物の記録も含めて調べる。存在する地物だけにすると、開くときには
 * 通した形を保存の前に止めたり、後の所属の変更で初めて輪が見つかったりする。
 *
 * 上位領域がその年に存在しないだけなら、最上位と読むので誤りではない。どの年にも存在しない
 * 上位領域（`everPresent` に無いもの）を指すときだけ、誤りとする。
 */
function detectTreeTopology(
  slices: YearSlices,
  atTime: TimePoint,
  everPresent: ReadonlySet<FeatureId>,
): Inconsistency[] {
  const features = slices.recorded.features;
  const result = validateHierarchy(features, { flagEmptyAggregates: false, presentInSomeYear: everPresent });
  const out: Inconsistency[] = [];
  for (const v of result.violations) {
    // 形の検査の違反は、頂点の表も `flagEmptyAggregates` も渡さないので出ない。
    out.push({
      kind: INCONSISTENCY.TreeTopology,
      featureIds: v.featureIds,
      featureNames: namesOf(features, v.featureIds),
      atTime,
      detail: v.kind,
    });
  }
  out.push(...detectPointLineParents(features, atTime));
  return out;
}

/**
 * 点情報か線情報を上位領域にしている記録の `detail`。文は `ui/file-ops/repair-flow.ts` が、
 * この値で引く。
 */
export const HIERARCHY_DETAIL_POINT_LINE_PARENT = 'point-line-parent';

/** 点情報か線情報を上位領域にしている地物を探す。指している側の地物ごとに 1 件を返す。 */
function detectPointLineParents(features: readonly Feature[], atTime: TimePoint): Inconsistency[] {
  const nonArea = new Set<FeatureId>();
  for (const f of features) {
    if (f.kind === FEATURE_KIND.Point || f.kind === FEATURE_KIND.Line) nonArea.add(f.id);
  }
  if (nonArea.size === 0) return [];
  const out: Inconsistency[] = [];
  for (const f of features) {
    if (f.parentId === undefined || !nonArea.has(f.parentId)) continue;
    out.push({
      kind: INCONSISTENCY.TreeTopology,
      featureIds: [f.id],
      featureNames: namesOf(features, [f.id]),
      atTime,
      detail: HIERARCHY_DETAIL_POINT_LINE_PARENT,
    });
  }
  return out;
}

/** 下位領域を持つ末端地物の `detail`。`repair.ts` が、この値を見て直轄領を作る直し方を出す。 */
export const SHAPE_DETAIL_LEAF_WITH_CHILDREN = 'leaf-with-children';

/**
 * 形の有無の誤りを探す。形の無い末端地物は、その年に存在するものだけを調べる。下位領域を持つ
 * 末端地物は、存在しない直轄領も含めて、記録をもとに調べる。ただし、その末端地物が上位領域と一緒に
 * 終わったままの年は除く。下位領域の無い集約地物は {@link neverExistingRecords} が返す。
 */
function detectShapePreservation(slices: YearSlices, atTime: TimePoint): Inconsistency[] {
  const { existing, recorded } = slices;
  const forest = buildForest(recorded.features);
  const exists = existing === recorded ? undefined : new Set<Feature>(existing.features);
  const out: Inconsistency[] = [];
  for (const feature of recorded.features) {
    if (feature.kind !== FEATURE_KIND.Leaf) continue;
    // 形の無い末端地物。
    if (feature.shape.rings.length === 0 && (exists === undefined || exists.has(feature))) {
      out.push({
        kind: INCONSISTENCY.ShapePreservation,
        featureIds: [feature.id],
        featureNames: namesOf(recorded.features, [feature.id]),
        atTime,
        detail: 'leaf-empty-shape',
      });
    }
    // 下位領域を持つ末端地物。
    if (directChildIds(forest, feature.id).length > 0 && recorded.isEndedWithParent?.(feature.id) !== true) {
      out.push({
        kind: INCONSISTENCY.ShapePreservation,
        featureIds: [feature.id],
        featureNames: namesOf(recorded.features, [feature.id]),
        atTime,
        detail: SHAPE_DETAIL_LEAF_WITH_CHILDREN,
      });
    }
  }
  return out;
}

/**
 * どの年にも存在しない記録の `detail`。
 *
 * - `Aggregate`: どの年にも下位領域の無い集約地物
 * - `DirectDomain`: 上位領域が集約地物である年に、記録が 1 つも無い直轄領
 */
export const NEVER_EXISTS_DETAIL = {
  Aggregate: 'aggregate-never-exists',
  DirectDomain: 'direct-domain-never-exists',
} as const;

/** どの年にも存在しない記録 1 件。 */
export interface NeverExistingRecord {
  readonly featureId: FeatureId;
  readonly detail: (typeof NEVER_EXISTS_DETAIL)[keyof typeof NEVER_EXISTS_DETAIL];
  /** 直轄領なら、記録が指す上位領域（最初の記録のもの）。 */
  readonly parentId?: FeatureId;
}

/**
 * どの年にも存在しない記録を、地物ごとに 1 件ずつ、最初に現れた順に返す。読み込みの検査と、
 * 保存の前の確認が使う。
 *
 * どの年にも存在しない上位領域を指す直轄領は返さない。年ごとの検査が `dangling-parent` として
 * 返し、最上位にすれば直せるためである。
 */
export function neverExistingRecords(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
  everPresent: ReadonlySet<FeatureId> = featureIdsInAnyAnchor(histories),
): NeverExistingRecord[] {
  const index = existenceIndexOf(histories, calendar);
  const out: NeverExistingRecord[] = [];
  // 保存前の確認では、全部の歴史の id を渡す。持ち主の居ない先の歴史が取り除かれると、本物の
  // 上位領域が残ることがあるので、そのときは直轄領が存在しないとは判定しない。
  let recoveringOwners: ReadonlySet<FeatureId> | undefined;
  for (const [featureId, spans] of index.spansOf) {
    const isAggregate = spans.some((s) => s.kind === FEATURE_KIND.Aggregate);
    const parentId = spans.find((s) => s.directDomainOf !== undefined)?.directDomainOf;
    if (!isAggregate && parentId === undefined) continue;
    if (spans.some((s) => s.directDomainOf !== undefined && !everPresent.has(s.directDomainOf))) continue;
    if (spans.some(s => {
      const parent = s.directDomainOf;
      if (parent === undefined || index.spansOf.has(parent)) return false;
      recoveringOwners ??= parentReferenceIds(histories, firstOwnerHistories(histories), new Set<FeatureId>());
      return recoveringOwners.has(parent);
    })) continue;
    if (existsInSomeYear(histories, featureId, calendar)) continue;
    out.push(
      isAggregate || parentId === undefined
        ? { featureId, detail: NEVER_EXISTS_DETAIL.Aggregate }
        : { featureId, detail: NEVER_EXISTS_DETAIL.DirectDomain, parentId },
    );
  }
  return out;
}

/** 地物 `id` の名前（{@link featureDisplayNameIn}）。無ければ id。 */
function recordedNameOf(
  histories: readonly FeatureHistory[],
  id: FeatureId,
  calendar: Calendar,
): string {
  return featureDisplayNameIn(histories, id, undefined, calendar) ?? idToString(id);
}

/** {@link neverExistingRecords} を、誤りの一覧の形に直す。 */
function detectNeverExisting(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
  everPresent: ReadonlySet<FeatureId>,
): Inconsistency[] {
  return neverExistingRecords(histories, calendar, everPresent).map((r) => ({
    kind: r.detail === NEVER_EXISTS_DETAIL.Aggregate ? INCONSISTENCY.ShapePreservation : INCONSISTENCY.TreeTopology,
    featureIds: [r.featureId],
    featureNames: [recordedNameOf(histories, r.featureId, calendar)],
    detail: r.detail,
  }));
}

// 末端地物の輪の入れ子を調べる（`validateRingHierarchy`）。違反がいくつあっても、地物ごとに
// 1 件にまとめる。

/** 輪の入れ子が正しくない末端地物。名前と年は入れない。同じ形の年どうしで使い回し、報告は年ごとに作る。 */
interface RingHierarchyFinding {
  readonly featureId: FeatureId;
  /** 最初の違反の種別。違反があれば必ず入るが、防御的に undefined も許す。 */
  readonly detail: string | undefined;
  readonly violations: readonly RingViolation[];
}

/** 末端地物 1 つの環階層の検査。壊れていなければ null。 */
function ringHierarchyFindingOf(feature: LeafFeature, vertices: VertexStore): RingHierarchyFinding | null {
  const result = validateRingHierarchy(feature.shape, vertices);
  if (result.valid) return null;
  // `detail` には、最初の違反の種類を入れる。
  return { featureId: feature.id, detail: result.violations[0]?.kind, violations: result.violations };
}

function findRingHierarchyViolations(
  features: readonly Feature[],
  vertices: VertexStore,
): RingHierarchyFinding[] {
  const out: RingHierarchyFinding[] = [];
  for (const feature of features) {
    if (feature.kind !== 'leaf') continue;
    const finding = ringHierarchyFindingOf(feature, vertices);
    if (finding !== null) out.push(finding);
  }
  return out;
}

function ringHierarchyInconsistenciesFrom(
  findings: readonly RingHierarchyFinding[],
  features: readonly Feature[],
  atTime: TimePoint,
): Inconsistency[] {
  return findings.map((f) => ({
    kind: INCONSISTENCY.RingHierarchyInvalid,
    featureIds: [f.featureId],
    featureNames: namesOf(features, [f.featureId]),
    atTime,
    ...(f.detail !== undefined ? { detail: f.detail } : {}),
    ringViolations: f.violations,
  }));
}

// 重なっている末端地物の組。末端どうしの重なりと、同じ年の地物どうしの重なりの、両方の報告に使う。

function detectTerminalOverlapPairs(
  features: readonly Feature[],
  vertices: VertexStore,
): OverlapPair[] {
  const forest = buildForest(features);
  const shapes = extractTerminalShapes(forest, vertices);
  return countedOverlaps(detectTerminalOverlaps(shapes, { proveDisjointBeforeKernel: true }));
}

/** 座標の目盛りより細い重なりを除く。削っても、丸めで残るためである（`OverlapPair.belowGrid`）。 */
function countedOverlaps(pairs: readonly OverlapPair[]): OverlapPair[] {
  return pairs.filter((pair) => pair.belowGrid !== true);
}

function terminalExclusionsFrom(
  overlaps: readonly OverlapPair[],
  features: readonly Feature[],
  atTime: TimePoint,
): Inconsistency[] {
  return overlaps.map((pair: OverlapPair) => ({
    kind: INCONSISTENCY.TerminalExclusion,
    featureIds: [pair.a, pair.b],
    featureNames: namesOf(features, [pair.a, pair.b]),
    atTime,
    detail: 'positive-area-overlap',
  }));
}

// 同じ年に、同じ頂点 id が違う座標を持つものを探す。頂点ごとに 1 件を返す。目盛りより細かい違いは
// 無視する。

function detectVertexDivergence(
  perHistory: readonly SnapshotScope[],
  features: readonly Feature[],
  atTime: TimePoint,
): Inconsistency[] {
  const firstSeen = new Map<VertexId, Vertex>();
  const flagged = new Set<VertexId>();
  const out: Inconsistency[] = [];
  for (const { vertices } of perHistory) {
    for (const v of vertices.byId.values()) {
      const prior = firstSeen.get(v.id);
      if (prior === undefined) {
        firstSeen.set(v.id, v);
        continue;
      }
      if (flagged.has(v.id)) continue;
      if (!quantizedEqual(prior.coordinate, v.coordinate)) {
        flagged.add(v.id);
        // この頂点を使う地物を報告する。無ければ頂点の id。
        const citing = features.filter((f) => referencedVertexIds(f).includes(v.id));
        const ids = citing.map((f) => f.id);
        out.push({
          kind: INCONSISTENCY.VertexCoordinateDivergence,
          featureIds: ids,
          featureNames: namesOf(features, ids),
          atTime,
          detail: `vertex:${idToString(v.id)}`,
        });
      }
    }
  }
  return out;
}

/**
 * 食い違いの有無は、歴史の錨ごとの頂点の表と、その順だけで決まる。形の番号の並びが、
 * 前に正しかった年と同じなら調べない。
 */
function detectVertexDivergenceRemembered(
  scopes: readonly SnapshotScope[],
  features: readonly Feature[],
  atTime: TimePoint,
  sliceKey: string,
  memo: SweepMemo | undefined,
): Inconsistency[] {
  if (memo?.cleanVertexSlices.has(sliceKey) === true) return [];
  const rows = detectVertexDivergence(scopes, features, atTime);
  if (rows.length === 0) memo?.cleanVertexSlices.add(sliceKey);
  return rows;
}

// 重なりの組を、「同じ年の地物どうしの重なり」の種類で返す。末端地物どうしの重なりと同じ組だが、
// 直し方が違うので別の種類にする。

function anchorSpatialOverlapsFrom(
  overlaps: readonly OverlapPair[],
  features: readonly Feature[],
  atTime: TimePoint,
): Inconsistency[] {
  return overlaps.map((pair: OverlapPair) => ({
    kind: INCONSISTENCY.AnchorSpatialOverlap,
    featureIds: [pair.a, pair.b],
    featureNames: namesOf(features, [pair.a, pair.b]),
    atTime,
    detail: 'same-time-spatial-conflict',
  }));
}

function detectTimeConflicts(history: FeatureHistory, calendar: Calendar): Inconsistency[] {
  const result = validateSeries(history.series, calendar);
  if (result.ok) return [];
  const out: Inconsistency[] = [];
  for (const v of result.violations) {
    out.push({
      kind: INCONSISTENCY.TimeConflict,
      featureIds: [history.featureId],
      featureNames: [idToString(history.featureId)],
      detail: v.invariant,
    });
  }
  return out;
}

// 持ち主の地物が、自分の歴史の錨のどれにも載っていない歴史を探す。

function detectOrphanHistories(histories: readonly FeatureHistory[]): Inconsistency[] {
  const out: Inconsistency[] = [];
  for (const h of histories) {
    if (isOrphanHistory(h)) {
      out.push({
        kind: INCONSISTENCY.OrphanHistory,
        featureIds: [h.featureId],
        featureNames: [idToString(h.featureId)],
        detail: 'owner-feature-absent',
      });
    }
  }
  return out;
}

// 同じ地物の歴史が 2 本以上あるものを探す。地物ごとに 1 件を返す。

function detectDuplicateOwnerHistories(
  histories: readonly FeatureHistory[],
): Inconsistency[] {
  const byOwner = new Map<FeatureId, number>();
  for (const h of histories) {
    byOwner.set(h.featureId, (byOwner.get(h.featureId) ?? 0) + 1);
  }
  const out: Inconsistency[] = [];
  for (const [featureId, count] of byOwner) {
    if (count > 1) {
      out.push({
        kind: INCONSISTENCY.DuplicateOwnerHistory,
        featureIds: [featureId],
        featureNames: [idToString(featureId)],
        detail: `count:${count}`,
      });
    }
  }
  return out;
}

// 形が同じ年では、形の検査をやり直さない。
//
// 年ごとの検査は、歴史の錨が始まるか終わる年の数だけ行う。重いのは、末端地物の重なりと輪の入れ子の
// 検査である（689 地物の実データで、1 つの年に約 1.2 秒）。名前を変えただけでも歴史の錨は増えるが、
// 形は前の年と同じなので、答えは変わらない。
//
// 形を表すキーに、次の値を入れる。
//
// - 地物: id・種類・上位領域・頂点の id・輪の id と種類と親
// - 頂点: id と座標
//
// 上位領域を入れるのは、末端かどうかが下位領域の有無で決まるためである。
// 名前・色・種別ラベル・作業メモは、検査に関係しないので入れない。
//
// 使い回すのは、重なりの組と輪の違反だけである。年と名前の入った報告は、年ごとに作る。
// 頂点が無い誤りと座標の食い違いは、正しかった場合だけ使い回す。

/** 1 つの年の、形の検査の結果。 */
interface SliceGeometry {
  readonly overlaps: readonly OverlapPair[];
  readonly ringViolations: readonly RingHierarchyFinding[];
}

/** 検査 1 回の間だけ使う、前の結果。 */
interface SweepMemo {
  /**
   * 地物の並び → 頂点の表 → 形の番号。地物の並びだけでは引けない。隣の面の共有頂点を動かすと、
   * 地物の並びが同じで頂点の表だけが違う歴史の錨ができる。
   */
  readonly shapeIdOfEntry: Map<readonly Feature[], Map<VertexStore, number>>;
  /** 形のキー → 形の番号。 */
  readonly shapeIdOfKey: Map<string, number>;
  /** 断面の形の並び → 幾何の検査結果。 */
  readonly geometryOfSlice: Map<string, SliceGeometry>;
  /** 同じ順序の形番号列で座標の食い違いが無かったスナップショットだけを記録する。 */
  readonly cleanVertexSlices: Set<string>;
  /** 自分の頂点表だけで全参照が解決した錨の形番号。異常のあるものは記録しない。 */
  readonly cleanMissingScopes: Set<number>;
  /** 最後に計算したスナップショットの地物ごとの結果。次のスナップショットはこれとの差だけを調べる。 */
  previous: SliceBasis | undefined;
  /** 末端地物の形のキャッシュ。スナップショットをまたいで同じ地物・同じ頂点なら解決し直さない。 */
  readonly terminalCache: TerminalShapeCache;
}

function createSweepMemo(): SweepMemo {
  return {
    shapeIdOfEntry: new Map(),
    shapeIdOfKey: new Map(),
    geometryOfSlice: new Map(),
    cleanVertexSlices: new Set(),
    cleanMissingScopes: new Set(),
    previous: undefined,
    terminalCache: createTerminalShapeCache(),
  };
}

/**
 * 文字列をキーに組み込む形式にする。先頭に長さを付けるので、id にどんな文字があっても、別の並びと
 * 取り違えない。
 */
function keyText(value: string): string {
  return `${String(value.length)}:${value}`;
}

/** 数値をキーに入れる形。`String(-0)` は "0" になるので、-0 だけ書き分ける。 */
function keyNumber(value: number): string {
  return Object.is(value, -0) ? '-0' : String(value);
}

/** 歴史の錨 1 つの、形のキー。 */
function shapeKeyOf(entry: SliceEntry): string {
  const parts: string[] = [];
  for (const feature of entry.features) {
    parts.push(
      keyText(feature.id),
      feature.kind,
      feature.parentId === undefined ? '-' : keyText(feature.parentId),
    );
    switch (feature.kind) {
      case 'point':
        parts.push(keyText(feature.vertexId));
        break;
      case 'line':
        parts.push(String(feature.vertexIds.length));
        for (const vid of feature.vertexIds) parts.push(keyText(vid));
        break;
      case 'leaf':
        parts.push(String(feature.shape.rings.length));
        for (const ring of feature.shape.rings) {
          parts.push(
            ring.kind,
            keyText(ring.id),
            ring.parentRingId === undefined ? '-' : keyText(ring.parentRingId),
            ring.circlingSide ?? '-',
            String(ring.vertexIds.length),
          );
          for (const vid of ring.vertexIds) parts.push(keyText(vid));
        }
        break;
      case 'aggregate':
        break;
      default:
        assertNever(feature);
    }
  }
  parts.push('#');
  for (const vertex of entry.vertices.byId.values()) {
    parts.push(keyText(vertex.id), keyNumber(vertex.coordinate.lon), keyNumber(vertex.coordinate.lat));
  }
  return parts.join(' ');
}

/** 歴史の錨 1 つの、形の番号。形が同じなら同じ番号になる。 */
function shapeIdOf(entry: SliceEntry, memo: SweepMemo): number {
  let byVertices = memo.shapeIdOfEntry.get(entry.features);
  if (byVertices === undefined) memo.shapeIdOfEntry.set(entry.features, (byVertices = new Map()));
  const known = byVertices.get(entry.vertices);
  if (known !== undefined) return known;
  const key = shapeKeyOf(entry);
  let id = memo.shapeIdOfKey.get(key);
  if (id === undefined) {
    id = memo.shapeIdOfKey.size;
    memo.shapeIdOfKey.set(key, id);
  }
  byVertices.set(entry.vertices, id);
  return id;
}

/** 「形」だけから決まる検査をまとめて走らせる。重いのはここだけ。 */
function computeSliceGeometry(features: readonly Feature[], vertices: VertexStore): SliceGeometry {
  return {
    overlaps: detectTerminalOverlapPairs(features, vertices),
    ringViolations: findRingHierarchyViolations(features, vertices),
  };
}

// 形が少しだけ違う年は、地物ごとに前の結果を使い回す。
//
// 分割や結合をすると、隣の地物にも頂点 id だけが違う歴史の錨ができる。年全体のキーだけで比べると、
// そのたびに全部の地物を調べ直すことになる。そこで、最後に計算した年と地物ごとに比べる。
//
// - 重なり: 2 つの地物の形がどちらも前と同じなら、前の結果を使う。形は、自分の輪の座標で比べる。
//   頂点 id だけが違うなら、同じ形である。
// - 輪の入れ子: 地物と、それが使う頂点が、前と同じオブジェクトなら、前の結果を使う。頂点
//   id も見る検査なので、座標だけでは比べない。
//
// 同じ id の地物が 2 つあるか、所属が輪になっている年は、前の結果を使わない。
//
// 輪の入れ子の報告は、全部を調べたときと同じ順になる。重なりの組は、使い回した分の後に調べ直した
// 分が並ぶ。

/** 最後に計算したスナップショットの、地物ごとの結果。次のスナップショットはこれとの差だけを調べる。 */
interface SliceBasis {
  readonly forest: Forest;
  /** 全履歴を連結した頂点表 (同じ id は後勝ち)。幾何の検査が読むのはこれ。 */
  readonly vertices: VertexStore;
  /** 地物ごとの、自分の輪だけの形。 */
  readonly ownAreas: ReadonlyMap<FeatureId, ShapeResolution>;
  /** 重なりの検査に渡した末端地物。 */
  readonly terminalIds: ReadonlySet<FeatureId>;
  /** 末端地物 (オブジェクト) ごとの環の入れ子の結果。壊れていなければ null。 */
  readonly ringOfLeaf: ReadonlyMap<Feature, RingHierarchyFinding | null>;
  readonly geometry: SliceGeometry;
  /** 地物 id の重複も親子関係の循環も無いスナップショットか。false なら次のスナップショットはこれを使わない。 */
  readonly regular: boolean;
}

/** 親をたどって循環するか。たどり終えた地物は記録するので全体で O(地物数)。 */
function hasParentCycle(forest: Forest): boolean {
  const settled = new Set<FeatureId>();
  for (const start of forest.orderedIds) {
    const path = new Set<FeatureId>();
    let current: FeatureId | undefined = start;
    while (current !== undefined && !settled.has(current)) {
      if (path.has(current)) return true;
      path.add(current);
      const parentId: FeatureId | undefined = forest.byId.get(current)?.parentId;
      current = parentId !== undefined && forest.byId.has(parentId) ? parentId : undefined;
    }
    for (const id of path) settled.add(id);
  }
  return false;
}

/** 地物が参照する頂点が、2 つの頂点表で同じオブジェクトか。 */
function sameVertexObjects(feature: Feature, before: VertexStore, after: VertexStore): boolean {
  if (before === after) return true;
  for (const vid of referencedVertexIds(feature)) {
    if (getVertex(before, vid) !== getVertex(after, vid)) return false;
  }
  return true;
}

/** 2 つの面の座標が完全に同じか (環・頂点の並びも含めて)。 */
function sameArea(a: GeoMultiPolygon, b: GeoMultiPolygon): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let p = 0; p < a.length; p += 1) {
    const pa = a[p]!;
    const pb = b[p]!;
    if (pa.length !== pb.length) return false;
    for (let r = 0; r < pa.length; r += 1) {
      const ra = pa[r]!;
      const rb = pb[r]!;
      if (ra.length !== rb.length) return false;
      for (let i = 0; i < ra.length; i += 1) {
        const ca = ra[i]!;
        const cb = rb[i]!;
        if (!Object.is(ca.lon, cb.lon) || !Object.is(ca.lat, cb.lat)) return false;
      }
    }
  }
  return true;
}

/**
 * 自身の輪だけの形が同じかを判定する。形を求められないものどうしは、理由が同じなら同じとする。
 * 世界を一周する輪を持つ面は平らな多角形にならないので、記録の形（`sameShape`）で比べる。
 */
function sameResolution(a: ShapeResolution, b: ShapeResolution | undefined, sameShape: () => boolean): boolean {
  if (b === undefined) return false;
  if (a === b) return true;
  if (a.status === 'failed' || b.status === 'failed') {
    return a.status === 'failed' && b.status === 'failed' && a.reason.kind === b.reason.kind &&
      (a.reason.kind !== SHAPE_RESOLUTION_FAILURE.WorldCircling || sameShape());
  }
  return sameArea(a.area, b.area);
}

/**
 * 1 つの年の形の検査を、`previous`（最後に計算した年）と違う所だけ行う。`previous` が
 * undefined なら全部を調べる。
 */
function computeSliceBasis(
  features: readonly Feature[],
  vertices: VertexStore,
  previous: SliceBasis | undefined,
  terminalCache: TerminalShapeCache,
): SliceBasis {
  const forest = buildForest(features);
  const regular = features.length === forest.orderedIds.length && !hasParentCycle(forest);
  const base = regular && previous?.regular === true ? previous : undefined;

  // 1. 地物ごとの「自分の面」。前と同じオブジェクト・同じ頂点なら解決し直さない。
  const ownAreas = new Map<FeatureId, ShapeResolution>();
  const ownChanged = new Set<FeatureId>();
  /** 地物のオブジェクトも参照する頂点のオブジェクトも前のスナップショットと同じ地物。 */
  const identical = new Set<Feature>();
  for (const id of forest.orderedIds) {
    const feature = forest.byId.get(id)!;
    const before = base?.ownAreas.get(id);
    if (
      base !== undefined &&
      before !== undefined &&
      base.forest.byId.get(id) === feature &&
      sameVertexObjects(feature, base.vertices, vertices)
    ) {
      identical.add(feature);
      ownAreas.set(id, before);
      continue;
    }
    const area = resolveOwnLeafArea(feature, vertices);
    ownAreas.set(id, area);
    const sameShape = (): boolean => {
      const was = base?.forest.byId.get(id);
      return was?.kind === FEATURE_KIND.Leaf && feature.kind === FEATURE_KIND.Leaf &&
        sameRecordedShape(was, base!.vertices, feature, vertices);
    };
    if (!sameResolution(area, before, sameShape)) ownChanged.add(id);
  }

  // 2. 重なり: 形の変わった末端地物と、新しく末端になった地物を含む組だけを調べる。
  const terminals = extractTerminalShapes(forest, vertices, terminalCache);
  const terminalIds = new Set(terminals.map((t) => t.id));
  let overlaps: readonly OverlapPair[];
  if (base === undefined) {
    overlaps = countedOverlaps(detectTerminalOverlaps(terminals, { proveDisjointBeforeKernel: true }));
  } else {
    const involved = new Set<FeatureId>();
    for (const id of terminalIds) {
      if (!base.terminalIds.has(id) || ownChanged.has(id)) involved.add(id);
    }
    const kept = base.geometry.overlaps.filter(
      (p) => terminalIds.has(p.a) && terminalIds.has(p.b) && !involved.has(p.a) && !involved.has(p.b),
    );
    const fresh =
      involved.size === 0 ? [] : countedOverlaps(detectTerminalOverlaps(terminals, { onlyInvolving: involved, proveDisjointBeforeKernel: true }));
    overlaps = [...kept, ...fresh];
  }

  // 3. 環の入れ子: 地物も頂点も前と同じオブジェクトなら前の結果。
  const ringOfLeaf = new Map<Feature, RingHierarchyFinding | null>();
  const ringViolations: RingHierarchyFinding[] = [];
  for (const feature of features) {
    if (feature.kind !== 'leaf') continue;
    let finding = ringOfLeaf.get(feature);
    if (finding === undefined) {
      // `identical` は、地物の重複が無い年にだけある。
      const before = identical.has(feature) ? base?.ringOfLeaf.get(feature) : undefined;
      finding = before !== undefined ? before : ringHierarchyFindingOf(feature, vertices);
      ringOfLeaf.set(feature, finding);
    }
    if (finding !== null) ringViolations.push(finding);
  }

  return {
    forest,
    vertices,
    ownAreas,
    terminalIds,
    ringOfLeaf,
    geometry: { overlaps, ringViolations },
    regular,
  };
}

/**
 * 形が前に調べた年と同じなら、その結果を使う。初めての形なら、違う所だけを調べて覚える。`memo` が
 * undefined なら（調べる年が 1 つだけなら）覚えない。キーを作るのにも、689 地物で 80 ミリ
 * 秒ほどかかる。
 */
function reuseOrComputeSliceGeometry(
  features: readonly Feature[],
  vertices: () => VertexStore,
  sliceKey: string,
  memo: SweepMemo | undefined,
): SliceGeometry {
  if (memo === undefined) return computeSliceGeometry(features, vertices());
  const known = memo.geometryOfSlice.get(sliceKey);
  if (known !== undefined) return known;
  const basis = computeSliceBasis(features, vertices(), memo.previous, memo.terminalCache);
  memo.previous = basis;
  memo.geometryOfSlice.set(sliceKey, basis.geometry);
  return basis.geometry;
}

/**
 * 歴史の錨の始まりと終わりの年を、重複なく返す。年ごとの検査は、これらの年で行う。終わりの年も
 * 入れるのは、上位領域が終わった後の状態も調べるためである。
 */
export function distinctAnchorTimes(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
): TimePoint[] {
  const byKey = new Map<number, TimePoint>();
  for (const h of histories) {
    for (const e of h.series.entries) {
      const startKey = normalize(e.start, calendar) as unknown as number;
      if (!byKey.has(startKey)) byKey.set(startKey, e.start);
      if (e.end !== null) {
        const endKey = normalize(e.end, calendar) as unknown as number;
        if (!byKey.has(endKey)) byKey.set(endKey, endTime(e.end));
      }
    }
  }
  return [...byKey.values()].sort((a, b) => compare(a, b, calendar));
}

/** 1 つの年の、すべての検査。 */
function checkTimeSlice(
  histories: readonly FeatureHistory[],
  atTime: TimePoint,
  calendar: Calendar,
  memo: SweepMemo | undefined,
  everPresent: ReadonlySet<FeatureId>,
): Inconsistency[] {
  const slices = slicesAt(histories, atTime, calendar);
  const { entries, features } = slices.existing;
  // 頂点の表は、歴史の錨ごとに分けておく。形の番号の並びが前の年と同じなら、まとめた表も
  // 同じなので、作らずに済む。
  const shapeIds = memo === undefined ? [] : entries.map((entry) => shapeIdOf(entry, memo));
  const sliceKey = shapeIds.join(',');
  const geometry = reuseOrComputeSliceGeometry(features, () => sliceVertexStore(slices.existing), sliceKey, memo);
  return [
    ...detectMissingVertices(entries, atTime, shapeIds, memo),
    ...detectTreeTopology(slices, atTime, everPresent),
    ...detectShapePreservation(slices, atTime),
    ...ringHierarchyInconsistenciesFrom(geometry.ringViolations, features, atTime),
    ...terminalExclusionsFrom(geometry.overlaps, features, atTime),
    ...anchorSpatialOverlapsFrom(geometry.overlaps, features, atTime),
    ...detectVertexDivergenceRemembered(entries, features, atTime, sliceKey, memo),
  ];
}

/**
 * 上位領域として存在すると数える地物の id。同じ持ち主の歴史が 2 本あり、先の歴史に持ち主が
 * 居ないときは、後の歴史の持ち主も数える。修復で、先の歴史だけが取り除かれるためである。
 */
function parentReferenceIds(
  histories: readonly FeatureHistory[], first: readonly FeatureHistory[], recordedIds: ReadonlySet<FeatureId>,
): ReadonlySet<FeatureId> {
  if (first.length === histories.length) return recordedIds;
  const orphanOwners = new Set(first.filter(isOrphanHistory).map(h => h.featureId));
  if (orphanOwners.size === 0) return recordedIds;
  const present = new Set(recordedIds);
  for (const h of histories) {
    if (!orphanOwners.has(h.featureId) || isOrphanHistory(h)) continue;
    // ほかの地物も載っている歴史では、先の歴史を取り除いて初めて、所属の誤りが現れることがある。
    // そのときは数えない。
    if (guestIdsOf(h).length === 0) present.add(h.featureId);
    orphanOwners.delete(h.featureId);
  }
  return present;
}

/**
 * 階層と形の有無の検査だけを、読み込みと同じ年・同じ判定で行う。保存前の確認（`pre-save.ts`）で
 * 使う。重い重なりの検査はしない。どの年にも存在しない記録は含まない
 * （{@link neverExistingRecords}）。
 */
export function checkHierarchyOverTime(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
  /** 修復前の行の再検査では、今は錨の境目でなくなった時点も明示する。 */
  atTimes?: readonly TimePoint[],
): Inconsistency[] {
  const out: Inconsistency[] = [];
  // 「どの年にも存在しない」も、先の歴史だけで判定する。後の歴史にだけある上位領域を指す記録は、
  // 最初から報告する。後の歴史を修復で消した後に初めて報告すると、修復の手順が止まる。
  const first = firstOwnerHistories(histories);
  const everPresent = parentReferenceIds(histories, first, featureIdsInAnyAnchor(first));
  for (const atTime of atTimes ?? distinctAnchorTimes(histories, calendar)) {
    const slices = slicesAt(histories, atTime, calendar);
    out.push(...detectTreeTopology(slices, atTime, everPresent));
    out.push(...detectShapePreservation(slices, atTime));
  }
  return out;
}

/**
 * 同じ年の末端地物を 2 つだけ選んで、重なりを調べる。重なりは 2 つの形だけで決まるので、
 * ほかの地物は渡さなくてよい。
 */
export function createSpatialOverlapProbe(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
  atTime: TimePoint,
): (a: FeatureId, b: FeatureId) => boolean {
  const slice = slicesAt(histories, atTime, calendar).existing;
  const forest = buildForest(slice.features);
  const vertices = sliceVertexStore(slice);
  const terminals = new Map<FeatureId, TerminalShape | undefined>();
  const resolve = (id: FeatureId): TerminalShape | undefined => {
    if (!terminals.has(id)) terminals.set(id, extractTerminalShape(forest, vertices, id));
    return terminals.get(id);
  };
  return (a, b) => {
    const first = resolve(a);
    const second = resolve(b);
    return (
      first !== undefined && second !== undefined && countedOverlaps(detectTerminalOverlaps([first, second])).length > 0
    );
  };
}

/** 頂点を共有できない組の `detail`。文は `ui/file-ops/repair-flow.ts` が、この値で引く。 */
export const FORBIDDEN_SHARED_VERTEX_DETAIL = {
  LineArea: 'line-area-shared-vertex',
  PointArea: 'point-area-shared-vertex',
  PointLine: 'point-line-shared-vertex',
  PointPoint: 'point-point-shared-vertex',
} as const;

/** 頂点を参照する地物の種類（集約地物は頂点を参照しない）。並びは報告するときの順（点・線・面）。 */
type VertexOwnerKind = typeof FEATURE_KIND.Point | typeof FEATURE_KIND.Line | typeof FEATURE_KIND.Leaf;
const OWNER_RANK: Readonly<Record<VertexOwnerKind, number>> = {
  [FEATURE_KIND.Point]: 0,
  [FEATURE_KIND.Line]: 1,
  [FEATURE_KIND.Leaf]: 2,
};

/**
 * 頂点を共有できない組なら、その `detail`。共有できる組なら null。種類は、`a` が `b`
 * 以下の順で渡す。
 */
function forbiddenSharingDetail(a: VertexOwnerKind, b: VertexOwnerKind): string | null {
  if (a === FEATURE_KIND.Point) {
    if (b === FEATURE_KIND.Point) return FORBIDDEN_SHARED_VERTEX_DETAIL.PointPoint;
    return b === FEATURE_KIND.Line ? FORBIDDEN_SHARED_VERTEX_DETAIL.PointLine : FORBIDDEN_SHARED_VERTEX_DETAIL.PointArea;
  }
  if (a === FEATURE_KIND.Line && b === FEATURE_KIND.Leaf) return FORBIDDEN_SHARED_VERTEX_DETAIL.LineArea;
  return null;
}

// 頂点を共有できない組を探す。同じ組は、いくつの頂点や年で重なっても 1 件にする。並びは点・線・面の
// 順で、同じ種類なら id の順。

function detectForbiddenSharedVertices(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
): Inconsistency[] {
  const owners = new Map<VertexId, Map<FeatureId, VertexOwnerKind>>();
  const names = latestRecordedNames(histories, calendar);
  const note = (feature: Feature, kind: VertexOwnerKind, id: VertexId): void => {
    let byFeature = owners.get(id);
    if (byFeature === undefined) owners.set(id, (byFeature = new Map()));
    byFeature.set(feature.id, kind);
  };
  // 1) 点情報・線情報が参照する頂点。どちらも無ければ（実データの大半）面情報を走査しない。
  for (const h of histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) {
        if (f.kind !== FEATURE_KIND.Point && f.kind !== FEATURE_KIND.Line) continue;
        for (const id of referencedVertexIds(f)) note(f, f.kind, id);
      }
    }
  }
  if (owners.size === 0) return [];
  // 2) その頂点を引く面情報。
  for (const h of histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) {
        if (f.kind !== FEATURE_KIND.Leaf) continue;
        for (const id of referencedVertexIds(f)) if (owners.has(id)) note(f, FEATURE_KIND.Leaf, id);
      }
    }
  }
  const out: Inconsistency[] = [];
  const seen = new Set<string>();
  for (const byFeature of owners.values()) {
    if (byFeature.size < 2) continue;
    const list = [...byFeature].sort(
      ([ia, ka], [ib, kb]) => OWNER_RANK[ka] - OWNER_RANK[kb] || idToString(ia).localeCompare(idToString(ib)),
    );
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const [first, firstKind] = list[i]!;
        const [second, secondKind] = list[j]!;
        const detail = forbiddenSharingDetail(firstKind, secondKind);
        if (detail === null) continue;
        const key = stringTupleKey([idToString(first), idToString(second)]);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          kind: INCONSISTENCY.ForbiddenSharedVertex,
          featureIds: [first, second],
          featureNames: [names.get(first) ?? idToString(first), names.get(second) ?? idToString(second)],
          detail,
        });
      }
    }
  }
  return out;
}

/**
 * プロジェクトのすべての検査を行う。修復の要る誤りが無ければ `ok` が真。知らせるだけのものは、`ok`
 * が真でも残ることがある。
 */
export function checkConsistency(project: DomainProject, calendar: Calendar): ConsistencyReport {
  return runConsistency(project, calendar, true);
}

/**
 * 修復が必要な誤りだけを検査する。ファイルを開くときと、修復を繰り返すときに使う。
 * 知らせるだけのものは、開いた後に 1 度だけ数える（`ui/file-ops/file-commands.ts` の
 * `reportNoticesOf`）。
 */
export function checkRepairConsistency(project: DomainProject, calendar: Calendar): ConsistencyReport {
  return runConsistency(project, calendar, false);
}

function runConsistency(project: DomainProject, calendar: Calendar, includeNotices: boolean): ConsistencyReport {
  const inconsistencies: Inconsistency[] = [];

  for (const h of project.histories) {
    inconsistencies.push(...detectTimeConflicts(h, calendar));
  }

  inconsistencies.push(...detectOrphanHistories(project.histories));

  inconsistencies.push(...detectDuplicateOwnerHistories(project.histories));

  // ほかの地物が載っている歴史の錨。見え方が変わらなければ、読み込みのときに確認せずに直す
  // （`repair.ts` の `autoRepairOnLoad`）。
  inconsistencies.push(...detectRecordsOutsideOwnSeries(project.histories));

  // 頂点を共有できない組（線情報と面情報、点情報とほかの地物。年をまたいで 1 組 1 件）。
  inconsistencies.push(...detectForbiddenSharedVertices(project.histories, calendar));

  // どの年にも存在しない記録。修復の画面は上から順に直すので、記録を移す行の後に並べる。
  const first = firstOwnerHistories(project.histories);
  const recordedIds = featureIdsInAnyAnchor(first);
  const everPresent = parentReferenceIds(project.histories, first, recordedIds);
  inconsistencies.push(...detectNeverExisting(project.histories, calendar, recordedIds));

  // 年ごとの検査。年が 1 つだけなら、使い回すものが無いので覚えない。
  const times = distinctAnchorTimes(project.histories, calendar);
  const memo = times.length > 1 ? createSweepMemo() : undefined;
  for (const atTime of times) {
    inconsistencies.push(...checkTimeSlice(project.histories, atTime, calendar, memo, everPresent));
  }

  const notices = includeNotices
    ? [...finishProcessSteps(unsharedSeamRowSteps(project.histories, times, calendar)), ...detectTerritoryRingNotices(project.histories, calendar),
      ...detectLineZeroLengthEdges(project.histories, calendar)]
    : [];
  return { ok: inconsistencies.length === 0, inconsistencies, ...(notices.length > 0 ? { notices } : {}) };
}

/**
 * 共有頂点でつながっていない境を、地物の組と形ごとに 1 件ずつ返す（`consistency-seams.ts`）。
 * 保存は止めない。
 *
 * 時間がかかるので、ファイルを開くときは、画面に出した後で
 * {@link detectUnsharedSeamInconsistencySteps} を区切りながら進める。
 */
export function detectUnsharedSeamInconsistencies(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
): Inconsistency[] {
  return finishProcessSteps(detectUnsharedSeamInconsistencySteps(histories, calendar));
}

/**
 * {@link detectUnsharedSeamInconsistencies} を、区切りながら進める版。途中で編集されても、
 * 渡された記録を最後まで調べる。
 */
export function* detectUnsharedSeamInconsistencySteps(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
): Generator<void, Inconsistency[], void> {
  return yield* unsharedSeamRowSteps(histories, distinctAnchorTimes(histories, calendar), calendar);
}

function* unsharedSeamRowSteps(
  histories: readonly FeatureHistory[], times: readonly TimePoint[], calendar: Calendar,
): Generator<void, Inconsistency[], void> {
  const seams = yield* detectUnsharedSeamSteps(histories, times, calendar);
  return seams.map((seam) => ({
    kind: INCONSISTENCY.UnsharedSeam,
    featureIds: seam.featureIds,
    featureNames: seam.featureNames,
    atTime: seam.atTime,
    detail: seam.detail,
  }));
}

/**
 * 保存された領土リングのうち、壊れたものと、普通の輪と記録されたまま世界を一周するものを返す。
 * 地物と輪の id ごとに 1 件で、最初の歴史の錨の年を付ける。その年に地物が存在しなくても返す。
 * 頂点の無い輪は、別の検査に任せる。
 *
 * 世界を一周する輪を平らな輪として測ると、面積が無い・自己交差と読まれるので、
 * 別の種類（{@link INCONSISTENCY.WorldCirclingRing}）で返す。
 */
export function detectTerritoryRingNotices(
  histories: readonly FeatureHistory[], calendar: Calendar,
): Inconsistency[] {
  const findings = new Map<FeatureId, Map<RingId, Inconsistency>>();
  for (const history of histories) for (const entry of history.series.entries) {
    const { features, vertices } = entry.anchor.snapshot;
    for (const feature of features) {
      if (feature.kind !== FEATURE_KIND.Leaf) continue;
      for (const ring of feature.shape.rings) {
        if (ring.kind !== RING_KIND.Territory) continue;
        let own = findings.get(feature.id);
        const prior = own?.get(ring.id);
        if (prior?.atTime !== undefined && compare(prior.atTime, entry.start, calendar) <= 0) continue;
        const coordinates = ringCoordinates(ring.vertexIds, vertices);
        if (coordinates === undefined) continue;
        // 一周と記録された輪が一周していなければ、壊れた輪とする。一周していれば、普通の輪と同じ
        // 検査をする。
        const recorded = ring.circlingSide !== undefined;
        const flaws = recorded ? circlingRingFlaws(ring, coordinates) : undefined;
        const circling = !recorded && ringCirclesWorld(coordinates);
        const detail = recorded
          ? flaws && grownFlaw(flaws, NO_FLAWS)
          : circling ? undefined : firstRingFlaw(coordinates);
        const unreadable = recorded && flaws === undefined;
        if (!circling && !unreadable && detail === undefined) continue;
        if (own === undefined) findings.set(feature.id, own = new Map());
        own.set(ring.id, {
          kind: circling ? INCONSISTENCY.WorldCirclingRing : INCONSISTENCY.BrokenTerritoryRing,
          featureIds: [feature.id],
          featureNames: [visibleFeatureName(feature) ?? ''],
          atTime: entry.start,
          ringId: ring.id,
          ...(detail === undefined ? {} : { detail }),
        });
      }
    }
  }
  return [...findings.values()].flatMap(own => [...own.values()]);
}

/** 壊れた領土リング（{@link detectTerritoryRingNotices} のうち、世界を一周するものを除く）。 */
export function detectBrokenTerritoryRings(
  histories: readonly FeatureHistory[], calendar: Calendar,
): Inconsistency[] {
  return detectTerritoryRingNotices(histories, calendar).filter((row) => row.kind === INCONSISTENCY.BrokenTerritoryRing);
}

/**
 * 極を囲んで世界を一周する領土リング（{@link detectTerritoryRingNotices} のうち、
 * その種類だけ）。
 */
export function detectWorldCirclingRings(
  histories: readonly FeatureHistory[], calendar: Calendar,
): Inconsistency[] {
  return detectTerritoryRingNotices(histories, calendar).filter((row) => row.kind === INCONSISTENCY.WorldCirclingRing);
}

/** 隣り合う頂点が同じ位置にある線情報を、地物ごとに 1 件、最初の歴史の錨の年で返す。 */
export function detectLineZeroLengthEdges(
  histories: readonly FeatureHistory[], calendar: Calendar,
): Inconsistency[] {
  const findings = new Map<FeatureId, { readonly at: TimePoint; readonly row: Inconsistency }>();
  for (const { series } of histories) for (const { start, anchor: { snapshot } } of series.entries) {
    for (const feature of snapshot.features) {
      if (feature.kind !== FEATURE_KIND.Line) continue;
      const known = findings.get(feature.id);
      if (known !== undefined && compare(known.at, start, calendar) <= 0) continue;
      const { vertexIds } = feature;
      if (!vertexIds.some((id, i) => i > 0 && isZeroLengthVertexEdge(snapshot.vertices, vertexIds[i - 1]!, id))) continue;
      findings.set(feature.id, {
        at: start,
        row: {
          kind: INCONSISTENCY.LineZeroLengthEdge,
          featureIds: [feature.id],
          featureNames: [visibleFeatureName(feature) ?? ''],
          atTime: start,
        },
      });
    }
  }
  return [...findings.values()].map(({ row }) => row);
}

/** {@link INCONSISTENCY.RecordOutsideOwnSeries} の `detail`。 */
export const RECORD_OUTSIDE_OWN_SERIES_DETAIL = 'record-outside-own-series';

/**
 * 持ち主ではない地物が載っている歴史の錨を探す。歴史ごとに 1 件で、`featureIds` は持ち主、
 * 載っている地物（最初に現れた順）の順。持ち主の居ない歴史は除く。
 */
export function detectRecordsOutsideOwnSeries(histories: readonly FeatureHistory[]): Inconsistency[] {
  const out: Inconsistency[] = [];
  for (const h of histories) {
    const guests = guestIdsOf(h);
    if (guests.length === 0) continue;
    const features: Feature[] = [];
    for (const e of h.series.entries) for (const f of e.anchor.snapshot.features) features.push(f);
    const featureIds = [h.featureId, ...guests];
    out.push({
      kind: INCONSISTENCY.RecordOutsideOwnSeries,
      featureIds,
      featureNames: namesOf(features, featureIds),
      detail: RECORD_OUTSIDE_OWN_SERIES_DETAIL,
    });
  }
  return out;
}
