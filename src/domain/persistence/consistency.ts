// U14 — load-time DOMAIN-CONSISTENCY checks (FR-106, 7 kinds) over an already
// STRUCTURALLY-VALID project, plus the structured report they produce.
//
// Two-stage discipline (spec §整合性): the Zod schema decides STRUCTURAL validity
// (構造); this module decides DOMAIN-SEMANTIC validity (意味) on the output of
// `deserialize`. The checks (FR-106) are:
//   (a) MissingVertexReference — a feature/ring references a vertex id absent
//       from its snapshot's vertex store.
//   (b) TreeTopology           — parent cycle / dangling parent / top-level flag
//       mismatch (delegated to U08 validateHierarchy, cycle-safe 教訓5.28). その年に
//       存在しない上位領域を指す記録は、その年は最上位と読むので言わない（B191。
//       detectTreeTopology）。
//   (c) ShapePreservation      — an aggregate carries a shape, or a leaf carries
//       none (declared-kind vs payload). [Schema makes the worst form
//       unrepresentable; this catches a leaf with an EMPTY shape, which is a
//       shapeless 末端地物 — FR violation.]
//
// **年ごとの検査は、その年に存在する地物の断面で見る**（問 2 の段 Q2-3。所有者の答え 2026-12-11「自動の消滅は
// 記録せず、表示のたびに読み取る」と問 19「確定・保存の前・開くときで同じ判定」）。断面は
// `hierarchy/existence.ts` の `existingSlice` で、地図・確定と同じ 1 本。下位領域が 1 つも存在しない年の集約地物と、
// 上位領域の記録がその年に集約地物として無い直轄領は、その年の世界に居ないだけで、食い違いではない。言うのは
// **どの年にも存在しない記録**だけで、年を持たない 1 行にする（{@link neverExistingRecords}）。記録が持つものの誤り
// （所属の誤り＝壊れた所属・輪、下位領域を持つ末端地物）は、記録の断面で見る（存在しない
// 地物の記録でも誤りは誤りで、開くときに言って直せるようにする。保存の前の確認と同じ判定）。
//   (d) TerminalExclusion      — two 末端地物 overlap with positive area at the
//       same time (delegated to U10 detectTerminalOverlaps; aggregates excluded,
//       教訓5.25).
//   (e) 親領域と下位領域の和の不一致 — 集約地物は形を持たず、形は下位領域の和なので、食い違う形が
//       無い。和の中の穴（囲まれた外国の土地・誰も居ない所）は隙間と数えない（所有者の答え 2026-12-11 の
//       問 6）。集約地物が形を持つ記録は (c) が言う。
//   (f) TimeConflict           — a feature's anchor series violates the U09 time
//       invariants (delegated to U09 validateSeries).
//   (g) AnchorSpatialOverlap   — distinct features' SAME-TIME states overlap in
//       space (the inter-anchor counterpart of (d), across whole features).
//
// Every detection is delegated to the owning unit's predicate (単一真実源, 教訓
// 5.30): we never re-implement geometry, hierarchy, or time invariants here. This
// module is the DETECTION-AND-REPORT framework only (spec §やらないこと: 幾何述語
// は委譲する).
//
// The report is structured (kind + related feature names/ids + 作中時刻/範囲 +
// detail) so a UI can render it and tests can assert on it. Empty report = no
// inconsistency (教訓5.18: emptiness decided by length, not a falsy short-circuit).
//
// Pure & framework-free.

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

// --- inconsistency kinds (FR-106 7 種) --------------------------------------

export const INCONSISTENCY = {
  MissingVertexReference: 'missing-vertex-reference',
  TreeTopology: 'tree-topology',
  ShapePreservation: 'shape-preservation',
  TerminalExclusion: 'terminal-exclusion',
  TimeConflict: 'time-conflict',
  AnchorSpatialOverlap: 'anchor-spatial-overlap',
  /**
   * A FeatureHistory whose owner feature (history.featureId) is absent from EVERY
   * one of its own anchor snapshots: a zombie/orphan series carrying no actual
   * feature state. This arises when a feature is dropped from snapshots but its
   * history is left behind, and is detected so a load / repair never silently
   * keeps an empty timeline (FR-106 拡張).
   */
  OrphanHistory: 'orphan-history',
  /**
   * A leaf feature's ring hierarchy (territory↔hole alternation + geometry) is
   * invalid: a dangling/cyclic parentRingId, a hole not contained in its parent,
   * crossing/overlapping rings, etc. (U07 validateRingHierarchy). The schema only
   * fixes the WORST forms unrepresentable (a parentless hole, a duplicate ring id);
   * the territory→hole→territory alternation and the per-ring geometry are runtime
   * invariants the schema cannot express, so a corrupt shape — e.g. a hole whose
   * parentRingId names no existing territory ring — passes structural validation.
   * resolveLeafShape then SILENTLY DROPS that orphan hole (it is bucketed under a
   * parent id that no territory ring carries, so it is never emitted), and the
   * feature loads as a hole-free / partially-invisible area with NO inconsistency
   * reported. Detected here per leaf so the load / repair never silently keeps a
   * wrong-looking feature (FR-106 拡張; Codex bug-hunt true-positive).
   */
  RingHierarchyInvalid: 'ring-hierarchy-invalid',
  /**
   * Two or more FeatureHistory entries share ONE owner featureId. A feature must
   * own exactly one timeline (its series is the single source of its state through
   * time, 教訓5.30); duplicate owners mean an edit-time lookup cannot deterministically
   * route an edit to the right history (Codex U44 true-positive — an edit at a later
   * period can land in an earlier duplicate). Detected so a corrupt / hand-edited
   * file never silently loads with an ambiguous timeline (FR-106 拡張).
   */
  DuplicateOwnerHistory: 'duplicate-owner-history',
  /**
   * One VertexId resolves to DIFFERENT coordinates in two effective anchor snapshots
   * at the SAME time. A vertex body is the single source of a point's position (R6); a
   * SHARED vertex (a boundary vertex two features cite) must hold ONE coordinate across
   * every history effective at that time. Divergence means a move was applied to only
   * one history's snapshot store (the neighbour kept the stale coordinate, U44 bug-hunt
   * true-positive). The time-slice consistency pass concatenates all effective histories'
   * vertices into ONE store where last-write-wins would SILENTLY pick one coordinate and
   * hide the disagreement, so the divergence is detected explicitly here BEFORE the concat
   * collapses it — surfacing the partial-revert/boundary-tear rather than masking it
   * (FR-106 拡張).
   */
  VertexCoordinateDivergence: 'vertex-coordinate-divergence',
  /**
   * 頂点を共有できない組（線情報と面情報、点情報とほかの地物、点情報どうし）が同じ頂点 id を参照している。
   * 共有頂点を作れるのは面情報どうしと線情報どうしだけで（FR-30）、編集ツールはこの組を作成しない。手で
   * 書いたファイルや壊れたファイルを読み込み時に見つけるための検査であり、修復機能は持たない。年をまたいで
   * 検査する（頂点 id は年をまたいで同じ頂点を指し、より新しい年への引き継ぎも id で追うため、別の
   * 年どうしでも同じ id なら連動する）。どの組かは `detail` に格納される
   * （{@link FORBIDDEN_SHARED_VERTEX_DETAIL}）。
   */
  ForbiddenSharedVertex: 'forbidden-shared-vertex',
  /**
   * 歴史の錨に、その系列の持ち主ではない地物が載っている（B58。決まり「錨には、その系列の持ち主の地物だけが
   * 載る」、2026-12-10 の所有者の回答）。取り込みの道具が作る「上位領域の錨の中に下位領域がまとめて書かれた」
   * 形と、守りの枝が作りうる B238 の形を検出する。系列ごとに 1 件で、`featureIds` は［持ち主, 載っている地物
   * …］。持ち主のいない系列は検出しない（{@link INCONSISTENCY.OrphanHistory} の対象）。検出は
   * {@link detectRecordsOutsideOwnSeries}。
   */
  RecordOutsideOwnSeries: 'record-outside-own-series',
  /**
   * 隣り合う面情報どうし（線情報どうし）が、見た目には境界を共有しているのに共有頂点でつながっていない（座標が同じで
   * id が違う頂点・T 字の継ぎ目）。片方の境界を動かすと裂ける。地物の組と形ごとに 1 件で、`atTime` は最初に見つかった
   * 年。どの形かは `detail`（{@link UNSHARED_SEAM_DETAIL}）。検出は {@link detectUnsharedSeamInconsistencies}
   * （`checkConsistency` の `notices`）。修復の対象には含めない（通知のみ）。
   */
  UnsharedSeam: 'unshared-seam',
  /** B323: 保存済みの領土リングそのものの傷。修復ではなく知らせだけ。 */
  BrokenTerritoryRing: 'broken-territory-ring',
  /**
   * B660: 通常の輪と記録されているのに、極を囲んで世界を一周する領土リング（隣り合う頂点を短いほうでつなぐと、
   * 一周して戻ったときに経度が 360 度ずれる輪）。アプリはこの形状を作成しない（FR-07）。手で書いたファイルや変換した
   * ファイルにのみ存在し、塗り・当たり判定・面積が正しく出ない。一周と記録された輪（`circlingSide`。技術方針 §6.27）
   * は正しく扱われるため含めない。壊れた領土リングとは区別して、地物の名前と年を添えて通知する。修復ではなく
   * 通知のみ。
   */
  WorldCirclingRing: 'world-circling-ring',
  /**
   * B420: 隣り合う頂点が同じ位置にある線情報（長さ 0 の辺。FR-32）。編集の確定処理ではこの辺が新しくできることを
   * 拒否するが、手で書いたファイルや、修復で頂点の位置をそろえた記録には残る。線が自分と交わることや、離れた頂点が
   * 同じ位置にあることは問題ではないため通知しない。修復ではなく通知のみ。
   */
  LineZeroLengthEdge: 'line-zero-length-edge',
} as const;

export type InconsistencyKind = (typeof INCONSISTENCY)[keyof typeof INCONSISTENCY];

/**
 * One detected inconsistency. Carries the kind, the related feature ids (and
 * their names, when resolvable, for a 日本語 message), and the 作中時刻 / time
 * range the issue pertains to (when time-scoped). `detail` is a machine code for
 * the specific sub-cause (e.g. which topology violation).
 */
export interface Inconsistency {
  readonly kind: InconsistencyKind;
  readonly featureIds: readonly FeatureId[];
  readonly featureNames: readonly string[];
  /** The 作中時刻 the issue was observed at, if time-scoped. */
  readonly atTime?: TimePoint;
  /** A time range [start, end] the issue spans, if range-scoped. */
  readonly timeRange?: { readonly start: TimePoint; readonly end: TimePoint | null };
  /** Machine-readable sub-cause detail (free code per kind). */
  readonly detail?: string;
  /** 説明文の並びに依らず、修復を当てる前に同じ欠けを確認する材料（B444）。 */
  readonly missingVertexIds?: readonly VertexId[];
  /** 先頭の説明だけでなく、実際の輪と違反の組を持つ（B444）。 */
  readonly ringViolations?: readonly RingViolation[];
  /** B323: 地物内で傷がある領土リングの ID。 */
  readonly ringId?: RingId;
}

export interface ConsistencyReport {
  /** 修復が必要な行が無いこと。知らせだけの行では開くことを妨げない。 */
  readonly ok: boolean;
  readonly inconsistencies: readonly Inconsistency[];
  /** B323・B324: 記録を変えない知らせ。空の場合は省略し、修復の行とは別に保つ。 */
  readonly notices?: readonly Inconsistency[];
}

// --- helpers ----------------------------------------------------------------

/** Resolve display names for a set of feature ids from a snapshot's features. */
function namesOf(features: readonly Feature[], ids: readonly FeatureId[]): string[] {
  const byId = new Map<FeatureId, Feature>(features.map((f) => [f.id, f]));
  return ids.map((id) => {
    const feature = byId.get(id);
    // 存在する地物に名前が無ければ空文字を返す（修復画面が「名前のない地物」と表示する）。その
    // 時点のデータに存在しなければ id を返す（画面側が「名前が分からない地物」と表示する）。
    return feature === undefined ? idToString(id) : (visibleFeatureName(feature) ?? '');
  });
}

// --- (a) missing vertex reference -------------------------------------------

/**
 * One effective history's own snapshot at a time slice: the features it carries
 * and the vertex store THOSE features must resolve against. Vertex ids are
 * namespaced per feature/history (a leaf's `a0` is local to that leaf), so a
 * dangling reference must be checked against the feature's OWN snapshot store —
 * never the cross-history concatenation, where another history's same-id vertex
 * would silently mask the absence (FR-106(a) cross-history masking, Codex bug-hunt
 * true-positive).
 */
interface SnapshotScope {
  readonly features: readonly Feature[];
  readonly vertices: VertexStore;
}

/**
 * Detect FR-106(a) per SNAPSHOT SCOPE: each effective history's features are
 * resolved ONLY against their own snapshot's vertex store. Within one snapshot
 * features legitimately share vertices (aggregate children share a boundary
 * vertex), so the scope is per-snapshot, not per-individual-feature — but it is
 * NEVER the merged cross-history store, which would hide a feature A's dangling
 * `a0` behind a different history's vertex that happens to share the id `a0`.
 */
function detectMissingVertices(
  scopes: readonly SnapshotScope[],
  atTime: TimePoint,
  shapeIds: readonly number[],
  memo: SweepMemo | undefined,
): Inconsistency[] {
  const out: Inconsistency[] = [];
  for (const [i, scope] of scopes.entries()) {
    const id = shapeIds[i];
    // 名前だけが異なる錨も、同じ正常な形状番号として扱う。欠落した錨は、毎回現在の名前で報告する。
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

// --- (b) tree topology (delegated to U08) -----------------------------------

/**
 * その年の 2 つの状態。`existing` は存在する地物の状態（`hierarchy/existence.ts` の規則）、`recorded` は記録の状態。
 * すべての地物が存在する年は同じもの（`existing === recorded`）。
 */
interface YearSlices {
  readonly existing: Slice;
  readonly recorded: Slice;
}

/** その年の 2 つの断面を組む（読み込みの検査と保存の前の確認が通る 1 本）。 */
function slicesAt(histories: readonly FeatureHistory[], atTime: TimePoint, calendar: Calendar): YearSlices {
  // 同じ持ち主の系列が 2 本ある記録は、修復で先の 1 本だけが残る。年ごとの検査も画面・確定処理と
  // 同じく先の系列だけを見る（B361。2 本目の中だけの誤りは、修復で消える記録の誤りとして
  // 報告しない。重複そのものの指摘は別の検査が報告する）。
  const recorded = recordedSliceAt(firstOwnerHistories(histories), atTime, calendar);
  return { existing: existingSlice(recorded), recorded };
}

/**
 * (b) の階層の検査（所属の誤り）。**記録の断面で見る**（段 Q2-3 の審査の止める指摘 1-1・1-2。原則 10「開くときと保存の
 * 前で同じ判定」）。所属は記録が持つもので、その年に存在しない地物（下位領域の居ない年の集約地物など）の記録でも、
 * 壊れた所属（どの年にも存在しない上位領域を指す）・所属の輪・点情報と線情報を指す所属は
 * 誤り。存在する地物だけで見ると、開くときは黙って通し、保存の前の確認（記録で見る）が止める形や、ふつうの所属変更の
 * 後に初めて輪が地図に出る形ができた。
 *
 * 年の断面に居ない上位領域を指す記録は、**読む側でその年は最上位と読む**ので食い違いと言わない（B191。所有者の答え
 * 2026-12-10「上位領域が存在しない年は、読む側で最上位と読む」。読み方は `hierarchy/effective-parent.ts`）。指す上位
 * 領域が**どの年にも存在しない**（`everPresent` に無い）記録は、本当に壊れた参照（`dangling-parent`）として言う。判定は
 * 断面の検査（`hierarchy/validate.ts` の `checkDanglingParents`）に `everPresent` を渡して行う。所属変更の確定の前の
 * 検査と削除の判定も同じ 1 本を通る（教訓 §5.44）。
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
    // 形の検査（下位領域の居ない集約地物・形の解決）は、頂点表も flagEmptyAggregates も渡さないので出ない。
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
 * 点情報・線情報を上位領域として指している記録の `detail`。修復の画面の文（`ui/file-ops/repair-flow.ts`）が
 * 同じ値で引く。
 */
export const HIERARCHY_DETAIL_POINT_LINE_PARENT = 'point-line-parent';

/**
 * **点情報・線情報を上位領域として指している地物**を拾う。上位領域になれるのは面情報だけ（FR-34）。下位領域を
 * 持つ地物の検査（下の `detectShapePreservation`）は形を持つ末端しか見ないので、ここで別に見る。指している側の
 * 地物ごとに 1 件を出す（直し方は「指している地物を最上位にする」で、指されている点情報・線情報は触らない）。
 * 手で書いたファイルや壊れたファイルを読み込みで止めるための検査。
 */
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

// --- (c) shape-preservation rule (末端=形状あり / 集約=形状なし) ------------

/**
 * The `detail` code for a leaf-with-children ShapePreservation finding (a leaf that
 * acquired children — the FR-35 末端→集約 mid-state). The SINGLE source of this
 * literal: the repair layer imports it to branch on the SAME value it is emitted
 * with, so a change here can never silently stop the non-destructive
 * MaterializeDirectDomain repair from being offered (教訓5.29 単一真実源).
 */
export const SHAPE_DETAIL_LEAF_WITH_CHILDREN = 'leaf-with-children';

/**
 * 形の役割の検査。形の無い末端地物は、その年に存在する地物だけを対象にする。下位領域を持つ末端地物は記録上の
 * 状態で検査する（上位領域の記録が末端地物の年の直轄領は存在しないが、その記録が上位領域を指していること
 * 自体が、上位領域が下位領域を持つ末端地物である印。仮決定 31 と B252・B253 の形。直し方の「分け残しを作る」
 * もこの行に付く）。ただし、上位領域と一緒に終わったままの年の末端地物は、その年に無いので報告しない（戻す編集が
 * 作り替える。`affiliation/leaf-parent-settle.ts`）。下位領域がいない集約地物はその年に存在しないため、ここでは報告しない（どの年にも
 * 存在しないものだけを {@link neverExistingRecords} が報告する）。
 */
function detectShapePreservation(slices: YearSlices, atTime: TimePoint): Inconsistency[] {
  const { existing, recorded } = slices;
  const forest = buildForest(recorded.features);
  const exists = existing === recorded ? undefined : new Set<Feature>(existing.features);
  const out: Inconsistency[] = [];
  for (const feature of recorded.features) {
    if (feature.kind !== FEATURE_KIND.Leaf) continue;
    // A leaf with NO rings is a shapeless 末端地物 (形状保持規則違反). The schema
    // forbids an aggregate carrying a `shape` field and a leaf lacking the field,
    // so the残る runtime violation is an EMPTY leaf shape.
    if (feature.shape.rings.length === 0 && (exists === undefined || exists.has(feature))) {
      out.push({
        kind: INCONSISTENCY.ShapePreservation,
        featureIds: [feature.id],
        featureNames: namesOf(recorded.features, [feature.id]),
        atTime,
        detail: 'leaf-empty-shape',
      });
    }
    // A leaf that has acquired children (declared-kind vs result-state divergence)
    // is a shape-role violation.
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

// --- どの年にも存在しない記録 -------------------------------------------------

/**
 * どの年にも存在しない記録の `detail`。修復の画面の文（`ui/file-ops/repair-flow.ts`）・修復の選択肢（`repair.ts`）・
 * 保存の前の確認（`pre-save.ts`）が同じ値で引く。
 * - `Aggregate`: どの年にも下位領域を持たない集約地物（種類は形の役割の違反）。
 * - `DirectDomain`: 上位領域の記録が集約地物としてある年に、記録が 1 つも無い直轄領（種類は階層の食い違い。
 *   上位領域がその年に末端地物の記録しか持たない形（仮決定 31）と、上位領域の記録が始まる前にだけ記録がある形）。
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
 * どの年にも存在しない記録（問 2 の段 Q2-3。年ごとの「下位領域の無い集約地物」「上位領域が存在しない年の直轄領」の
 * 後継）を、地物ごとに 1 件ずつ返す。存在の決まりは `hierarchy/existence.ts` の `existenceIntervals`（地図と同じ
 * 1 本）。並びは系列の並びと錨の並びで、最初に記録が現れた順。
 *
 * 印のある直轄領が、どの年にも存在しない上位領域を指す記録を持つなら返さない（年ごとの検査が記録で
 * `dangling-parent` と言い、「最上位にする」で直せる。その直し方の後に存在するかは、直した記録で決まる）。
 * 読み込みの検査と保存の前の確認が同じ 1 本を通る。純粋。
 */
export function neverExistingRecords(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
  everPresent: ReadonlySet<FeatureId> = featureIdsInAnyAnchor(histories),
): NeverExistingRecord[] {
  const index = existenceIndexOf(histories, calendar);
  const out: NeverExistingRecord[] = [];
  // 保存前の呼び出しでは全系列の id を渡す。孤立した先の系列が取り除かれると本物の親が残る場合、
  // まだ索引にない親をもとに直轄領が存在しないと報告しない（B445）。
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

/**
 * 地物 `id` の名前。記録から取得する手順は {@link featureDisplayNameIn} に統一している（名前のある
 * 記録のうち最も新しいもの。改名があれば改名後の名前を返す）。名前のある記録がなければ id を返す。
 */
function recordedNameOf(
  histories: readonly FeatureHistory[],
  id: FeatureId,
  calendar: Calendar,
): string {
  return featureDisplayNameIn(histories, id, undefined, calendar) ?? idToString(id);
}

/** {@link neverExistingRecords} を報告の行にする（年を持たない）。 */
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

// --- ring-hierarchy validity per leaf (delegated to U07) --------------------
//
// The schema makes a parentless hole and a duplicate ring id unrepresentable, but
// the territory→hole→territory alternation and per-ring geometry (hole contained
// in its parent, siblings/enclaves non-overlapping) are RUNTIME invariants U07
// owns (validateRingHierarchy). They were never wired into load-time consistency,
// so a shape with an orphan/cyclic parentRingId or a non-contained hole passed
// load and resolveLeafShape silently dropped the offending hole — the feature
// loaded as a hole-free / partially-invisible area with nothing reported. We run
// U07's single predicate per leaf here (単一真実源, 教訓5.30 — never re-implement the
// ring checks) and surface ANY violation as one RingHierarchyInvalid per leaf.

/**
 * 環階層が壊れている末端地物の、整形前の結果。地物の形状と頂点の座標だけから決まる（名前や色には
 * 一切依存しない）ので、形状が同じ時点間で再利用できる。報告文（Inconsistency）はここから時点ごとに
 * 組み立て直す。
 */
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
  // The first violation kind is the machine sub-cause (e.g. dangling-parent,
  // hole-not-contained); every violation rides on the single inconsistency so
  // the repair acts on the whole leaf rather than per-ring.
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
  // exactOptionalPropertyTypes: only set `detail` when a sub-cause exists.
  return findings.map((f) => ({
    kind: INCONSISTENCY.RingHierarchyInvalid,
    featureIds: [f.featureId],
    featureNames: namesOf(features, [f.featureId]),
    atTime,
    ...(f.detail !== undefined ? { detail: f.detail } : {}),
    ringViolations: f.violations,
  }));
}

// --- (d)+(g) terminal/anchor spatial overlap (delegated to U10) -------------
//
// (d) 末端排他 and (g) 異なる地物の同時刻状態の競合 are detected from the SAME U10
// overlap set over the SAME terminal shapes at this time slice (单一真实源). The
// overlap pairs are therefore computed ONCE here and expanded into the two report
// kinds, instead of running extractTerminalShapes + detectTerminalOverlaps twice
// over identical input (避: 同一 overlap 計算の二重実行).

function detectTerminalOverlapPairs(
  features: readonly Feature[],
  vertices: VertexStore,
): OverlapPair[] {
  const forest = buildForest(features);
  const shapes = extractTerminalShapes(forest, vertices);
  return countedOverlaps(detectTerminalOverlaps(shapes, { proveDisjointBeforeKernel: true }));
}

/** 座標の目盛りより細い重なり（削っても丸めで残る。`OverlapPair.belowGrid`）を除いた、検査が挙げる重なり。 */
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

// --- same-id vertex coordinate divergence across effective snapshots ---------
//
// The time-slice pass concatenates EVERY effective history's vertices into one store
// (checkTimeSlice → sliceVertexStore), where same-id bodies collapse last-write-wins.
// A SHARED vertex (a boundary vertex two features in two histories both cite) must hold
// ONE coordinate at a given time; if a move updated only one history's snapshot store the
// other keeps the stale coordinate, and the concat would SILENTLY pick one — partially
// reverting the move / tearing the boundary with nothing reported (U44 bug-hunt
// true-positive). We compare the bodies BEFORE the concat: the first coordinate seen per
// id is the reference, and any later body for the same id whose coordinate differs (on the
// U06 quantization grid, so sub-grid noise is not a false positive — single truth source,
// 教訓5.30) is flagged once per offending id.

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
        // Report the features that cite this divergent vertex (so the message names the
        // boundary's two sides), falling back to the raw id when none is resolvable.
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
 * 食い違いの有無は、連結前の各錨の全頂点と順序で決まる。番号の並びが一致する正常な時点だけを省く。
 * 異常がある時点は、その年の地物名と最初に食い違った順序をもとに従来どおり報告行を組み立てる。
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

// --- (g) inter-feature same-time spatial overlap ----------------------------
//
// The whole-feature counterpart of (d): we already run U10 over the terminals
// present at each anchor time, which catches the same-time overlap of distinct
// features' terminal states. (d) and (g) share the U10 predicate (单一真实源);
// (g) records the result under the AnchorSpatialOverlap kind to distinguish the
// "异なる地物の同時刻状态が競合" framing (FR-106 g) from the pure 末端排他 framing
// (FR-106 d). They are detected from the same overlap set but reported as two
// kinds so a UI / repair can offer the right options per FR wording.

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

// --- (f) time conflict per feature series (delegated to U09) -----------------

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

// --- orphan / zombie history (owner feature missing from all snapshots) -----
//
// Each FeatureHistory is keyed by the stable id of the feature it OWNS. A valid
// history must carry that owner feature as a feature in at least one of its anchor
// snapshots (the snapshots are the feature's full state through time). A history
// whose owner appears in NONE of its snapshots is a zombie series — it contributes
// no feature state yet still occupies the timeline and would be persisted as-is.
// This is the counterpart guard to the drop-feature repair (which must remove the
// owning history too); detecting it here also catches a hand-edited / corrupt file.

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

// --- duplicate-owner histories (one featureId must own one timeline) ---------
//
// Each FeatureHistory is keyed by the stable id of the feature it OWNS, and that
// ownership must be UNIQUE: a feature's series is the single source of its state
// through time (教訓5.30). When two histories carry the same featureId — a corrupt
// or hand-edited file — an edit can no longer tell which
// timeline it belongs to (`findHistoryIn` takes the first one), so it must be flagged
// so a load / repair never silently keeps an ambiguous timeline. One inconsistency is
// emitted per offending featureId, naming every history index sharing it.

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

// --- 形が同じ時刻断面では幾何の検査を使い回す (B21 読み込みの遅さ) ------------
//
// 時刻断面の掃引は「錨が打たれた異なる時刻」の数だけ回る。実データ (履歴 689 本 /
// 錨 739 個 / 異なる時刻 51) で 1 断面あたり約 1.2 秒、checkConsistency 全体で
// 約 64 秒かかっていた。重いのは「形」だけから決まる幾何の検査（末端地物の重なり
// detectTerminalOverlaps と環の入れ子 validateRingHierarchy）で、残り (欠落頂点・木構造・
// 形状保持・頂点座標の食い違い・断面の組み立て) は合計でも 1 断面 15 ms 弱しかない。
//
// ところが断面が増える主因は形の変化ではない。名前・色・種別ラベル・詳細文書は錨
// ごとに版を持つので、地物を 1 回改名するだけで錨が 1 個増え、断面も 1 本増える。
// その断面は前の断面と地物の形も頂点の座標もまったく同じで、幾何の検査を掛け直して
// も答えは変わらない。そこで断面の「形」を写した鍵を作り、鍵が一致したら幾何の
// 結果を使い回す。
//
// 鍵に入れるのは、幾何の検査が実際に読む値だけ:
//   - 地物: id / 種類 / 親 (parentId) /
//           点の頂点 id・線の頂点 id 列・面の環構成 (環 id・種別・親環・頂点 id 列)
//   - 頂点: id と座標 (錨の頂点表の並び順のまま)
// 親子関係は「形」ではないが、末端かどうかは子の有無で決まる (extractTerminalShapes は
// forest を読む) ので、鍵に入れる。
//
// 鍵に入れないのは名前・色・種別ラベル・詳細文書。どれも幾何にも親子関係にも効かない
// (hierarchy/validate.ts も「種別ラベルは決して参照しない」と明記している)。名前は
// 報告文には載るが、使い回すときは今の断面の地物から引き直すので古い名前は残らない。
//
// 使い回すのは幾何の「生の結果」(重なりの対・環階層の違反) だけで、
// 報告 (Inconsistency) は毎回その断面の atTime と地物名で組み立て直す。B227: 欠落頂点と
// 頂点座標の食い違いも、鍵に含まれる入力だけで答えが決まるので正常だった場合だけ覚える。
// 異常も他の検査も報告名・順を含め従来どおり作り直す。

/**
 * 1 つの時点で、形状だけから決まる検査結果。ここから時点ごとに Inconsistency を組み立て直すため、
 * キャッシュ側は atTime も地物名も持たない。
 */
interface SliceGeometry {
  readonly overlaps: readonly OverlapPair[];
  readonly ringViolations: readonly RingHierarchyFinding[];
}

/**
 * 走査 1 回分の一時キャッシュ。checkConsistency の呼び出しごとに作成して外部へは公開しないため、
 * この処理は純粋関数のままである（同じ入力なら同じ報告を返す）。
 */
interface SweepMemo {
  /**
   * ある時点の 1 件における地物の並び → 錨の頂点表 → 形状番号 の対応表。存在する地物の一覧は、錨の全地物を
   * 対象とする場合はその配列自体を使うため、同じ錨が複数の時点から参照されてもキーは 1 度しか作らない（地物を絞り
   * 込んだ錨は毎回作り直す）。地物の並びだけでは引かない。隣の面の共有頂点を動かすと、地物の並びは直前の錨と同じで
   * 頂点表だけが異なる錨ができるためである。
   */
  readonly shapeIdOfEntry: Map<readonly Feature[], Map<VertexStore, number>>;
  /** 形の鍵 → 形の番号。別の錨でも形が同じなら同じ番号になる (改名だけの錨がここで合流する)。 */
  readonly shapeIdOfKey: Map<string, number>;
  /** 断面の形の並び → 幾何の検査結果。 */
  readonly geometryOfSlice: Map<string, SliceGeometry>;
  /** 同じ順序の形番号列で座標の食い違いが無かった断面だけを覚える。 */
  readonly cleanVertexSlices: Set<string>;
  /** 自分の頂点表だけで全参照が解決した錨の形番号。異常の行は覚えない。 */
  readonly cleanMissingScopes: Set<number>;
  /** 最後に計算した断面の地物ごとの結果。次の断面はこれとの差だけを調べる (B137)。 */
  previous: SliceBasis | undefined;
  /** 末端地物の形の覚え。断面をまたいで同じ地物・同じ頂点なら解決し直さない。 */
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
 * 文字列をキーに組み込むための形式。長さを先頭に付けるため、id に区切り文字を含むどんな文字が
 * 入っていても別の並びと取り違えない。手で書き換えた壊れたファイルも読み込み対象なので、id が
 * 英数字だけとは仮定しない。
 */
function keyText(value: string): string {
  return `${String(value.length)}:${value}`;
}

/** 数値を鍵に載せる形。String(-0) は "0" になってしまうので -0 だけ書き分ける。 */
function keyNumber(value: number): string {
  return Object.is(value, -0) ? '-0' : String(value);
}

/**
 * ある時点の 1 件（錨のうち、その年に存在する地物と錨の頂点表）の形状を表すキー。上のコメントのとおり、
 * 幾何検査が参照する値だけを地物の並び順・頂点表の並び順のまま並べる。存在しない地物はキーを作る前に
 * 除外されているため、キーが同じであれば検査に渡す地物と頂点も同じになる。
 */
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

/**
 * ある時点の 1 件分の形状番号。同じ錨なら 2 度目以降はキーを作らず、形状が同じ別の錨（属性だけを
 * 変更した錨）には同じ番号を割り当てる。
 */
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
    // (d)+(g) share ONE overlap computation over the same terminal shapes; expand
    // into both report kinds (避: 同一 overlap 計算の二重実行).
    overlaps: detectTerminalOverlapPairs(features, vertices),
    ringViolations: findRingHierarchyViolations(features, vertices),
  };
}

// --- 断面の形が少しだけ違うときは、地物ごとに使い回す (B137) ---------------------
//
// 上の鍵は断面全体で 1 つなので、1 地物の頂点 id が 1 つ違うだけで、689 地物ぶんの幾何の
// 検査を最初からやり直していた。分割・結合のたびに隣の地物へ頂点 id だけ違う錨が増える
// (B136) ので、錨の年が 1 種増えるごとに読み込みが約 2 秒ずつ伸びた。
//
// そこで、鍵が一致しない断面は、最後に計算した断面 (SliceBasis) と地物ごとに比べ、
// 結果の変わりうる所だけを調べ直す。どちらの検査も「部分ごとに独立」している:
//   - 重なり: 組 (a, b) の結果は a と b の末端の形だけで決まる。どちらの形も前と同じで、
//     どちらも前から末端だった組は、前の結果をそのまま引き継ぐ。それ以外の組だけを
//     detectTerminalOverlaps の onlyInvolving で調べる。
//   - 環の入れ子: 末端地物 1 つごとの検査なので、地物も参照する頂点も前と同じもの (同じ
//     オブジェクト) なら前の結果を使う。
//
// 「形が同じ」は、重なりでは、解決した「自分の面」の座標が完全に同じこと
// (resolveOwnLeafArea の結果を比べる)。重なりの検査の入力は解決した面の座標だけで、
// 頂点 id は座標を引く鍵にしか使わないので、頂点 id だけ違う錨 (B136) はここで同じ形に
// なる。地物のオブジェクトと参照する頂点のオブジェクトが前と同じなら、解決せずに同じとする。
// 頂点表は全履歴を連結した表 (同じ id は後勝ち) を引くので、他の履歴の頂点に上書きされた
// 場合も「頂点が違う」として拾う。環の入れ子は頂点 id も読むので、オブジェクトの一致だけで判定する。
//
// 地物 id の重複か親子の輪がある断面 (壊れたファイル) は、どちらの側でも前の結果を使わず
// 全部を調べる (重複は buildForest の後勝ちと地物の並びがずれる。輪のある断面も安全側に倒して全部を調べる)。
//
// 結果の並び: 環の入れ子は全部を調べたときと同じ並びに組み立てる。重なりの組は、
// 引き継いだ組のあとに調べ直した組が並ぶ (中身の集合は同じ)。

/** 最後に計算した時刻断面の、地物ごとの結果。次の断面はこれとの差だけを調べる。 */
interface SliceBasis {
  readonly forest: Forest;
  /** 全履歴を連結した頂点表 (同じ id は後勝ち)。幾何の検査が読むのはこれ。 */
  readonly vertices: VertexStore;
  /** 地物ごとの「自分の面」(resolveOwnLeafArea の結果)。 */
  readonly ownAreas: ReadonlyMap<FeatureId, ShapeResolution>;
  /** 重なりの検査に渡した末端地物。 */
  readonly terminalIds: ReadonlySet<FeatureId>;
  /** 末端地物 (オブジェクト) ごとの環の入れ子の結果。壊れていなければ null。 */
  readonly ringOfLeaf: ReadonlyMap<Feature, RingHierarchyFinding | null>;
  readonly geometry: SliceGeometry;
  /** 地物 id の重複も親子の輪も無い断面か。false なら次の断面はこれを使わない。 */
  readonly regular: boolean;
}

/** 親をたどって輪に入るか。たどり終えた地物は覚えるので全体で O(地物数)。 */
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
 * 「自分の面」の解決結果が同じかどうかを判定する。解決できなかった場合は、理由が同じであれば同じとみなす。世界を
 * 一周する輪を持つ面は平面の多角形にならないだけで重なりは調べるため、記録された形状（`sameShape`）で比較する。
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
 * 1 つの時点の幾何検査の結果を、`previous`（最後に計算した時点）との差分だけ調べて組み立てる。
 * `previous` が undefined ならすべてを調べる（computeSliceGeometry と同じ結果）。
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
  /** 地物のオブジェクトも参照する頂点のオブジェクトも前の断面と同じ地物。 */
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
      // `identical` は重複のない時点（base がある時点）でしか設定されず、そのとき地物の並びと
      // forest の地物は同じオブジェクトなので、ここで引ける。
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
 * 形状が既出の時点と同じなら幾何の結果を再利用し、初めての形状なら最後に計算した時点との差分だけを
 * 調べて保存する（B137）。`memo` が undefined のときはキャッシュを持たない（走査する時点が 1
 * つだけで再利用先がない）ため、キーを作らずそのまま計算する。実データの 689 地物ではキー作成に 80
 * ms ほどかかるので、効果のない場面ではそのコストを避ける。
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

// --- the anchor-time sweep --------------------------------------------------
//
// Spatial / hierarchy checks are per-TIME-SLICE: at each distinct interval
// BOUNDARY across all features we resolve every feature's effective state (U09
// resolveAt) and run the snapshot-scoped checks on that combined state. We start
// from each anchor's OWN snapshot features (the full-state at that anchor) rather
// than trying to merge multiple series, because each anchor snapshot already
// carries the complete feature+vertex state at that time (U03 AnchorSnapshot).
//
// BOTH ends of every interval are event points: an anchor START introduces a
// state and an anchor END removes it. Collecting starts ONLY would never inspect
// the window AFTER a parent's end while a child continues — leaving a dangling
// parent / topology violation that only exists post-end undetected. So each
// non-null end is also a slice boundary (the state at `end` is the NEXT window,
// since end is exclusive and resolveAt returns the entry effective AT `end`).

/**
 * Collect every distinct interval-boundary time across all feature histories:
 * each entry's start AND its end (when bounded). Dedup is O(1) per time via a
 * Map keyed by the normalized integer (the single time-ordering truth), instead
 * of a linear membership scan, so the whole pass is ~O(A) not O(A²).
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

/**
 * Run all snapshot-scoped checks for the combined state at one time slice. The
 * combined state is the union of every feature that EXISTS at `atTime`
 * (`hierarchy/existence.ts`), with the vertices of the anchors those features
 * sit in — the same slice the map draws and the commits check (問 19).
 */
function checkTimeSlice(
  histories: readonly FeatureHistory[],
  atTime: TimePoint,
  calendar: Calendar,
  memo: SweepMemo | undefined,
  everPresent: ReadonlySet<FeatureId>,
): Inconsistency[] {
  const slices = slicesAt(histories, atTime, calendar);
  const { entries, features } = slices.existing;
  // 歴史の錨ごとの頂点表は分けたまま保持する。欠落は自身の表、食い違いは連結前の全表を調べる。
  // 形状番号は地物・参照・頂点の本体・並びまで反映している。同じ番号の並びなら連結後の表も
  // 同じなので、幾何のキャッシュがヒットする場合は引数に渡す頂点表を作る必要がない（B227）。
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
 * B445: 先の系列が孤立していれば、孤立の修復はそちらだけを削除し、本来の持ち主の系列を残す。B361 の
 * 年ごとの状態・有効な記録の判定は変えず、親が全く存在しないという診断だけ本来の系列を数える。
 * 通常の重複で後ろの系列にしか存在しない別の地物は従来どおり数えない。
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
    // 写しを抱えた本物の系列には、先を取り除いて初めて現れる所属・循環などもあり得る。
    // その場合は B361 の修復の収束を優先し、置き場が揃うまで診断を省かない。
    if (guestIdsOf(h).length === 0) present.add(h.featureId);
    orphanOwners.delete(h.featureId);
  }
  return present;
}

/**
 * 階層（ツリー）と形の役割の検査だけを、読み込みの検査と**同じ時刻の切り方**（`distinctAnchorTimes`）・
 * **同じ断面**（その年に存在する地物。{@link slicesAt}）・**同じ判定**（`detectTreeTopology`・
 * `detectShapePreservation`）で回す。保存の直前の検査（`pre-save.ts`）が「その錨の区間で親が居るか」を読み込みと
 * 食い違わずに見るための口（増分 7 の手直し 2 回目 / GPT #4・B67）。形の検査（重なり）は重いので回さない。
 * どの年にも存在しない記録は年ごとの検査ではないので、ここには入らない（{@link neverExistingRecords}）。純粋。
 */
export function checkHierarchyOverTime(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
  /** 修復前の行の再検査では、今は錨の境目でなくなった時点も明示する。 */
  atTimes?: readonly TimePoint[],
): Inconsistency[] {
  const out: Inconsistency[] = [];
  // 「どの年にも存在しないか」も時点の判定と同じく先の系列だけで調べる（B361）。2 本目にだけ
  // 存在する上位領域を指す記録は、2 本目を削除する修復の後で初めて報告対象にするのではなく、
  // 最初から報告対象にする（修復で新しい項目が増えると、修復の流れが止まるため）。ただし、先が
  // 孤立した系列ならその修復で本物が残る（B445）。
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
 * 同じ時点（有効な地物・履歴順に重ねた頂点表）から、指定した末端 2 件だけを空間検査へ渡す。U10 は
 * 小さい id の面と相手の経度写しを組ごとに比較するため、他の面の有無で判定は変わらない。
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

// --- forbidden shared vertex ----------------------------------------------------

/**
 * 頂点を共有できない組の `detail`（どの種類どうしか）。修復の画面の文（`ui/file-ops/repair-flow.ts`）が
 * 同じ値で引く。
 */
export const FORBIDDEN_SHARED_VERTEX_DETAIL = {
  LineArea: 'line-area-shared-vertex',
  PointArea: 'point-area-shared-vertex',
  PointLine: 'point-line-shared-vertex',
  PointPoint: 'point-point-shared-vertex',
} as const;

/** 頂点を引く地物の種類（集約地物は頂点を引かない）。並びは報せるときの順（点・線・面）。 */
type VertexOwnerKind = typeof FEATURE_KIND.Point | typeof FEATURE_KIND.Line | typeof FEATURE_KIND.Leaf;
const OWNER_RANK: Readonly<Record<VertexOwnerKind, number>> = {
  [FEATURE_KIND.Point]: 0,
  [FEATURE_KIND.Line]: 1,
  [FEATURE_KIND.Leaf]: 2,
};

/** `a` が `b` 以下の順の種類の組が頂点を共有できないなら、その `detail`。共有できる組（面どうし・線どうし）は null。 */
function forbiddenSharingDetail(a: VertexOwnerKind, b: VertexOwnerKind): string | null {
  if (a === FEATURE_KIND.Point) {
    if (b === FEATURE_KIND.Point) return FORBIDDEN_SHARED_VERTEX_DETAIL.PointPoint;
    return b === FEATURE_KIND.Line ? FORBIDDEN_SHARED_VERTEX_DETAIL.PointLine : FORBIDDEN_SHARED_VERTEX_DETAIL.PointArea;
  }
  if (a === FEATURE_KIND.Line && b === FEATURE_KIND.Leaf) return FORBIDDEN_SHARED_VERTEX_DETAIL.LineArea;
  return null;
}

//
// 共有頂点を作れるのは面情報どうしと線情報どうしだけである（FR-30）。それ以外の組が同じ頂点 id を
// 参照していれば、その組を 1 件ずつ報告する（頂点ごと・年ごとには出さない。同じ組が何百もの頂点・
// 何十もの錨で重なっても 1 件とする）。名前は記録から取得する共通の規則（`latestRecordedNames`）に
// 従い、名前のある記録のうち最も新しいものを使う。組の並びは点・線・面の順（同じ種類どうしは id の
// 順）とする。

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
  // 1) 点情報・線情報が引く頂点。どちらも無ければ（実データの大半）面情報を歩かない。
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

// --- entry point ------------------------------------------------------------

/**
 * Run the FR-106 consistency checks over a deserialized project and return a
 * structured report. `ok: true` means no repair-required rows, so the project
 * may load without repair (受け入れ基準6); notice-only rows may still exist.
 * The project is never
 * mutated (pure). Time conflicts are per-series; the spatial/hierarchy checks are
 * per distinct anchor time-slice.
 */
export function checkConsistency(project: DomainProject, calendar: Calendar): ConsistencyReport {
  return runConsistency(project, calendar, true);
}

/**
 * 修復項目だけを対象とした検査。ファイルを開くときと、修復を繰り返すときに使う。通知件数は、開いた
 * 記録に対して一度だけ数える（`ui/file-ops/file-commands.ts` の `reportNoticesOf`）。
 */
export function checkRepairConsistency(project: DomainProject, calendar: Calendar): ConsistencyReport {
  return runConsistency(project, calendar, false);
}

function runConsistency(project: DomainProject, calendar: Calendar, includeNotices: boolean): ConsistencyReport {
  const inconsistencies: Inconsistency[] = [];

  // (f) time conflicts: one pass per feature series.
  for (const h of project.histories) {
    inconsistencies.push(...detectTimeConflicts(h, calendar));
  }

  // Orphan / zombie histories: owner feature absent from all its snapshots.
  inconsistencies.push(...detectOrphanHistories(project.histories));

  // Duplicate-owner histories: two timelines keyed by one featureId.
  inconsistencies.push(...detectDuplicateOwnerHistories(project.histories));

  // 歴史の錨に、その系列の持ち主ではない地物が含まれている（B58。系列ごとに 1 件）。読み込み処理では、見え方が
  // 変わらない場合は画面に表示する前に確認せず自動修正する（`repair.ts` の `autoRepairOnLoad`）。
  // 自動修正しない場合は画面に表示される。
  inconsistencies.push(...detectRecordsOutsideOwnSeries(project.histories));

  // 頂点を共有できない組（線情報と面情報、点情報とほかの地物。年をまたいで 1 組 1 件）。
  inconsistencies.push(...detectForbiddenSharedVertices(project.histories, calendar));

  // どの年にも存在しない記録（年を持たない 1 件）。置き場の項目の後に並べる（修復のダイアログは置き場の項目を先に
  // 適用する）。「どの年にも存在しないか」は時点の判定と同じく先の系列だけで調べる（B361）。親の参照だけは孤立した
  // 系列の修復で残る本物を数える（B445、上の checkHierarchyOverTime と同じ）。
  const first = firstOwnerHistories(project.histories);
  const recordedIds = featureIdsInAnyAnchor(first);
  const everPresent = parentReferenceIds(project.histories, first, recordedIds);
  inconsistencies.push(...detectNeverExisting(project.histories, calendar, recordedIds));

  // (a)(b)(c)(d)(e)(g): per distinct anchor time-slice over the combined state. 一時
  // キャッシュはこの呼び出しの中だけで有効で、走査が終われば破棄される（呼び出しをまたいだ状態は
  // 持たないため、同じ入力なら常に同じ報告を返す）。時点が 1 つしかなく再利用先がない場合は、一時
  // キャッシュを持たない（形状のキーを作る分だけコストが増えるため）。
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

// --- 共有頂点でつながっていない境 ------------------------------------------------

/**
 * 共有頂点でつながっていない境（座標が同じで id が違う頂点・T 字の継ぎ目）を、地物の組と形ごとに 1 件ずつ
 * 返す。時刻の切り方は読み込みの検査と同じ（`distinctAnchorTimes`）。検出の本体は `consistency-seams.ts`。
 *
 * `checkConsistency` に知らせだけの行として入れる。保存前の関門には入れない（B324 の所有者裁定）。純粋。
 *
 * 開くときは、この同期の口を使わない。記録の多いファイルでは時間がかかるので、開いた記録を画面に出した後で
 * {@link detectUnsharedSeamInconsistencySteps} を区切りながら回す（`ui/file-ops/file-commands.ts`）。
 */
export function detectUnsharedSeamInconsistencies(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
): Inconsistency[] {
  return finishProcessSteps(detectUnsharedSeamInconsistencySteps(histories, calendar));
}

/**
 * {@link detectUnsharedSeamInconsistencies} を段階的に進める版（結果は同じ）。最初の段階までに時刻の区切り
 * （`distinctAnchorTimes`）を作成する。渡された記録を最後まで処理し、途中で編集されてもやり直さない。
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

// --- 領土リングそのものの傷（B323） --------------------------------------

/**
 * 保存された領土リングの知らせ（壊れた領土リングと、普通の輪と記録されたまま世界を一周する領土リング）を、同じ地物・輪の ID ごとに一度返す。
 * 同じ輪が後の年でも知らせる形なら最初の錨を指す。存在の有無で記録の傷を隠さない。
 * 頂点の体が無い輪は、従来の参照の検査に任せる。
 *
 * 世界を一周する輪（B660）は、輪の傷の数え方がこの輪を平らな輪として測って出す傷（面積が無い・自己交差）では
 * 言わず、別の種類（{@link INCONSISTENCY.WorldCirclingRing}）で返す。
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
        // 一周すると記録された輪は、記録どおりに一周しなければ壊れた輪として報告し、一周すれば通常の輪と同じ
        // 不備だけを報告する。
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

/** B323: 傷のある領土リング（{@link detectTerritoryRingNotices} のうち、世界を一周する輪を除いたもの）。 */
export function detectBrokenTerritoryRings(
  histories: readonly FeatureHistory[], calendar: Calendar,
): Inconsistency[] {
  return detectTerritoryRingNotices(histories, calendar).filter((row) => row.kind === INCONSISTENCY.BrokenTerritoryRing);
}

/** B660: 極を囲んで世界を一周する領土リング（{@link detectTerritoryRingNotices} のうち、その種類だけ）。 */
export function detectWorldCirclingRings(
  histories: readonly FeatureHistory[], calendar: Calendar,
): Inconsistency[] {
  return detectTerritoryRingNotices(histories, calendar).filter((row) => row.kind === INCONSISTENCY.WorldCirclingRing);
}

// --- 線情報の長さ 0 の辺（B420） ------------------------------------------

/**
 * 隣り合う頂点が同じ位置にある線情報を、地物ごとに 1 件、最初の歴史の錨の年で返す。判定は編集を確定する際のチェックと
 * 同じ。
 */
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

// --- 記録の置き場（B58） ------------------------------------------------------

/** {@link INCONSISTENCY.RecordOutsideOwnSeries} の `detail`。 */
export const RECORD_OUTSIDE_OWN_SERIES_DETAIL = 'record-outside-own-series';

/**
 * 決まり「錨には、その系列の持ち主の地物だけが載る」の違反を、系列ごとに 1 件ずつ返す。`featureIds` は［持ち主,
 * 載っている地物（最初に現れた順）…］。判定には揃える関数と同じ述語（`affiliation/own-series.ts` の
 * `guestIdsOf`）を使う。持ち主のいない系列（孤立した系列）は検出しない（その中身は「孤立した歴史」の行が扱う）。
 * 直し方は修復の「下位領域ごとの歴史の錨へ移す」。`checkConsistency` から呼ばれる。純粋関数。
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
