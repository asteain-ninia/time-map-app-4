// UI layer (U39): the load-time consistency auto-repair flow model (FR-106).
//
// PURE & framework-free (受け入れ基準 7 / NFR 5.8 / 教訓 5.41): turns U14's
// load-time consistency report into a view-model, tracks the user's per-
// inconsistency repair choice, decides whether the selection is complete, and
// applies the chosen repairs through U14 and re-validates the result ONCE at the end.
// No React / Canvas / Electron here; the modal renders this and Vitest drives
// every branch without a DOM.
//
// SINGLE SOURCE OF TRUTH (spec §C / 教訓 5.30):
//   - the 7 inconsistency kinds, the per-kind repair OPTIONS, and the apply +
//     re-validation logic are owned by U14 (`domain/persistence`). This module
//     NEVER re-implements detection or repair; it builds the option list from
//     U14's `repairOptionsFor(inc)` PER INCONSISTENCY, so the choices are derived
//     dynamically per kind and never shared across kinds (過剰共有の戒め).
//   - all 7 kinds are presentable: the option list comes straight from U14, so a
//     kind is never silently dropped (省略しない, 受け入れ基準 3).
//
// 教訓 5.22 適用: repairs are applied to NEW project instances and re-validated by
// U14 before the caller reflects them; the input project is never mutated and a
// repair that does not resolve / introduces a new issue is reported (受け入れ基準 3
// 末項「確定までドメイン現状態を破壊しない」).

import { HIERARCHY_VIOLATION } from '../../domain/hierarchy/validate';
import { RING_VIOLATION, type RingViolation } from '../../domain/ring-hierarchy';
import { checkHierarchyOverTime, createSpatialOverlapProbe, distinctAnchorTimes } from '../../domain/persistence/consistency';
import type { Calendar } from '../../domain/time/calendar';
import { compare, normalize, type Normalized } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { idToString, type FeatureId } from '../../domain/ids';
import { repairTargetLabel, type RepairNamer } from './repair-names';
import { groupOverlapPeriods, isSpatialOverlap, overlapAtWithin } from './repair-overlap-periods';
import { subtractRepairPeriods, type SubtractChoice, type SubtractRejection, type SubtractRequest } from './repair-overlap-subtract';
import {
  HIERARCHY_DETAIL_POINT_LINE_PARENT,
  INCONSISTENCY,
  KEEP_REPAIR_OPTIONS,
  FORBIDDEN_SHARED_VERTEX_DETAIL,
  NEVER_EXISTS_DETAIL,
  UNSHARED_SEAM_DETAIL,
  REPAIR_OPTION,
  applyRepairWithReport,
  checkRepairConsistency,
  repairOptionsFor,
  overlapDropTarget,
  repairOptionsInContext,
  isLeafWithChildren,
  LEAF_DEFAULT,
  type LeafDefault,
  type ConsistencyReport,
  type DomainProject,
  type Inconsistency,
  type RepairOption,
  type RepairOptionId,
} from '../../domain/persistence/index';
import {
  INCONSISTENCY_LABEL_TEXT,
  REPAIR_DETAIL_TEXT,
  REPAIR_FLOW_TEXT,
  REPAIR_OPTION_TEXT,
} from './strings';

// --- view-model: one row per inconsistency ----------------------------------

/**
 * One inconsistency row for the modal (spec §C 一覧表示): the kind, the related
 * feature names/ids, the 作中時刻 / 時間範囲 (when scoped), a sub-cause detail, and
 * the per-kind repair OPTIONS to choose from (built from U14, never shared across
 * kinds). `index` is the stable key matching the report order so a choice targets
 * the right row.
 */
export interface RepairRow {
  /** Stable index = position in the report's inconsistency list. */
  readonly index: number;
  readonly inconsistency: Inconsistency;
  /** The repair options offered for THIS inconsistency's kind (U14, 動的). */
  readonly options: readonly RepairOption[];
  /** 選択肢の並びを変えた理由（1 行。無ければ省略）。板の行に出す。 */
  readonly note?: string;
  readonly slices?: readonly TimePoint[];
}

/**
 * 読み込んだプロジェクト（`context`）があれば、それを見て選択肢を並べる（2026-10-04、B39 の戻しの再検証のガード
 * B: 直轄領を作っても解けない・作らなくても解ける、子を持つ末端は「そのまま残す」が既定）。画面と適用処理は **
 * 同じ context で** 行を作ること（並びが異なると既定が食い違う）。
 */
export interface RepairRowContext {
  readonly project: DomainProject;
  readonly calendar: Calendar;
  /** 出直した板で、1 回目に選んだ方法（解消しなかった行の既定に戻さない。B79）。 */
  readonly tried?: readonly TriedRepair[] | undefined;
}

/** 1 回目の板で、ある不整合に選んだ方法。 */
export interface TriedRepair {
  readonly inconsistency: Inconsistency;
  readonly optionId: RepairOptionId;
}

/** 板の行と選んだ方法から、出直しの板へ渡す {@link TriedRepair} を作る。 */
export function triedRepairsFrom(rows: readonly RepairRow[], choices: RepairChoices): TriedRepair[] {
  const out: TriedRepair[] = [];
  for (const row of rows) {
    const optionId = choices.get(row.index);
    if (typeof optionId === 'string' && optionId !== CHOOSE_SUBTRACTION) out.push({ inconsistency: row.inconsistency, optionId });
  }
  return out;
}

/** Build the per-inconsistency rows from a U14 report (option lists from U14). */
export function buildRepairRows(report: ConsistencyReport, context?: RepairRowContext): RepairRow[] {
  const grouped = context === undefined ? report.inconsistencies.map((inconsistency) => ({ inconsistency, slices: undefined })) : groupOverlapPeriods(report.inconsistencies, context.project, context.calendar);
  const rowOf = ({ inconsistency, slices }: (typeof grouped)[number], index: number, leafDefault: LeafDefault): RepairRow => {
    if (context === undefined) {
      // 種別ごとに U14 から動的に取得 (過剰共有しない, 受け入れ基準 3).
      return { index, inconsistency, options: repairOptionsFor(inconsistency) };
    }
    const tried = (context.tried ?? [])
      .filter((t) => isSpatialOverlap(inconsistency) ? overlapAtWithin(t.inconsistency, inconsistency, context.calendar) : sameIssueAnyYear(t.inconsistency, inconsistency))
      .map((t) => t.optionId);
    const { options, note } = repairOptionsInContext(
      inconsistency,
      leafDefault,
      tried,
    );
    return { index, inconsistency, options, ...(note === undefined ? {} : { note }), ...(slices === undefined ? {} : { slices }) };
  };
  const rows = grouped.map((g, index) => rowOf(g, index, LEAF_DEFAULT.Materialize));
  if (context === undefined || !rows.some((row) => isLeafWithChildren(row.inconsistency))) return rows;
  const defaults = leafDefaults(rows, context);
  return grouped.map((g, index) =>
    rowOf(g, index, defaults.get(g.inconsistency.featureIds[0]) ?? LEAF_DEFAULT.Materialize));
}

/**
 * 「下位領域を持つ末端」の行における地物ごとの既定値（直轄領を作る地物は含めない。B933）。記録の置き場の移動・系列の
 * 並べ直し・循環する所属の解除など、ほかの行の修復によって、直轄領を作れるかどうかも作る必要があるかどうかも変わる。
 * 開いたままの記録に1行だけ適用しても分からないため、全部の行を既定値のまま適用した結果を確認する。
 */
function leafDefaults(rows: readonly RepairRow[], context: RepairRowContext): ReadonlyMap<FeatureId | undefined, LeafDefault> {
  const { project, calendar } = context;
  const out = new Map<FeatureId | undefined, LeafDefault>();
  const leafRows = rows.filter((row) => isLeafWithChildren(row.inconsistency));
  const choices = new Map(defaultRepairChoices(rows));
  // 1. 末端は残したまま、ほかの行だけを直す。それで解ける地物に直轄領を作ると、要らない地物が増える。
  if (leafRows.length < rows.length) {
    const others = new Map(choices);
    for (const row of leafRows) others.set(row.index, REPAIR_OPTION.KeepLeafWithChildren);
    const result = applyChosenRepairs(project, rows, others, calendar);
    if (result.outcome !== REPAIR_OUTCOME.Incomplete) {
      const left = checkRepairConsistency(result.project, calendar).inconsistencies;
      for (const { index, inconsistency } of leafRows) {
        if (stillDetected(inconsistency, left)) continue;
        out.set(inconsistency.featureIds[0], LEAF_DEFAULT.KeepSolvedByOthers);
        choices.set(index, REPAIR_OPTION.KeepLeafWithChildren);
      }
    }
  }
  // 2. 残りの地物に直轄領を作る。それでも残る地物は、作っても解けない。
  const result = applyChosenRepairs(project, rows, choices, calendar);
  if (result.outcome !== REPAIR_OUTCOME.Unresolved) return out;
  for (const { inconsistency } of leafRows) {
    if (stillDetected(inconsistency, result.remaining.inconsistencies)) {
      out.set(inconsistency.featureIds[0], LEAF_DEFAULT.KeepUnsolvable);
    }
  }
  return out;
}

/**
 * A short Japanese summary line for one inconsistency (FR-115). Names the related
 * features; the kind-specific label lives in {@link INCONSISTENCY_LABELS}. Pure.
 *
 * **内部の ID（`f-5-4` など）は出さない**（増分 8D / N-22・N-18、設計書 §H.1 の U-1）。
 *
 * 増分 8D の手直し: 読み込んだプロジェクトから作った `namer`（{@link buildRepairNamer}）が
 * あれば、対象を **1 件ずつ名前で** 呼ぶ。名前が無ければ「名前のない面（1500年に作成）」。
 * 同じ名前の地物が並ぶときは作成年を添えて見分ける。歴史の行（時間の矛盾・重複した歴史）は
 * 「〈名前〉の歴史」、孤立した歴史は持ち主がどの年にも居ないので、中に入っている地物の名前で
 * 「持ち主の居ない歴史（中の地物: A、B ほか N 件）」と呼ぶ。
 * `namer` が無いとき（報告しか無い呼び出し）は名前の欄を使う。空の欄は「名前のない地物」、
 * ID が入っている欄は「名前の分からない地物」と数える（名前が無いとは言わない ―― 時間の矛盾・
 * 孤立した歴史・重複した歴史は、名前があっても欄に ID を入れてくるので、分からないだけ）。
 */
export function describeInconsistency(inc: Inconsistency, namer?: RepairNamer): string {
  const target = namer === undefined ? targetNamesFromReport(inc) : targetNamesFromProject(inc, namer);
  return REPAIR_FLOW_TEXT.describe(INCONSISTENCY_LABELS[inc.kind], target);
}

/** 歴史を単位にする種類（対象は「〈持ち主〉の歴史」と呼ぶ）。 */
const HISTORY_KINDS: ReadonlySet<Inconsistency['kind']> = new Set([
  'time-conflict',
  'duplicate-owner-history',
]);

/** 孤立した歴史の中身の名前を、いくつまで並べるか。 */
const ORPHAN_MEMBER_NAMES = 3;

/** プロジェクトから名前を引いて、対象を 1 件ずつ呼ぶ。 */
function targetNamesFromProject(inc: Inconsistency, namer: RepairNamer): string {
  if (inc.kind === 'orphan-history') {
    return inc.featureIds.map((id) => orphanHistoryLabel(id, namer)).join(REPAIR_FLOW_TEXT.listSeparator);
  }
  const infos = inc.featureIds.map((id) => namer.featureInfo(id));
  const nameCounts = new Map<string, number>();
  for (const info of infos) {
    if (info.name !== null) nameCounts.set(info.name, (nameCounts.get(info.name) ?? 0) + 1);
  }
  const labels = infos.map((info) =>
    repairTargetLabel(info, info.name !== null && (nameCounts.get(info.name) ?? 0) > 1),
  );
  if (HISTORY_KINDS.has(inc.kind)) return labels.map((label) => REPAIR_FLOW_TEXT.historyOf(label)).join(REPAIR_FLOW_TEXT.listSeparator);
  return labels.length === 0 ? REPAIR_FLOW_TEXT.unknownNameTarget : labels.join(REPAIR_FLOW_TEXT.listSeparator);
}

/** 孤立した歴史の呼び名（持ち主が居ないので、中に入っている地物の名前で呼ぶ）。 */
function orphanHistoryLabel(ownerId: FeatureId, namer: RepairNamer): string {
  const members = namer.historyMembers(ownerId) ?? [];
  if (members.length === 0) return REPAIR_FLOW_TEXT.orphanEmpty;
  const shown = members.slice(0, ORPHAN_MEMBER_NAMES).map((id) => repairTargetLabel(namer.featureInfo(id)));
  const rest = members.length - shown.length;
  const more = rest > 0 ? REPAIR_FLOW_TEXT.orphanMore(String(rest)) : '';
  return REPAIR_FLOW_TEXT.orphanWithMembers(shown.join(REPAIR_FLOW_TEXT.listSeparator), more);
}

/**
 * 報告の名前欄だけを使って呼ぶ（プロジェクトが手元にないとき）。**対象ごとに** 名前があるかを
 * 確認する。名前を重複なしで数えてから引き算すると、同じ名前の地物2件が「州、名前のない地物 1 件」
 * と表示されていた（GPT 指摘 7）。
 */
function targetNamesFromReport(inc: Inconsistency): string {
  const count = Math.max(inc.featureIds.length, inc.featureNames.length);
  const named: string[] = [];
  let unnamed = 0;
  let unknown = 0;
  for (let i = 0; i < count; i += 1) {
    const raw = (inc.featureNames[i] ?? '').trim();
    const id = inc.featureIds[i];
    if (raw.length === 0) unnamed += 1;
    else if (id !== undefined && raw === idToString(id)) unknown += 1;
    else named.push(raw);
  }
  const parts = [...named];
  if (unnamed > 0) parts.push(REPAIR_FLOW_TEXT.unnamedCount(String(unnamed)));
  if (unknown > 0 || parts.length === 0) {
    parts.push(REPAIR_FLOW_TEXT.unknownCount(String(Math.max(unknown, 1))));
  }
  return parts.join(REPAIR_FLOW_TEXT.listSeparator);
}

/**
 * 不整合の **詳細な理由**（`detail` は機械向けのコード）を画面表示用の文言に変換する（増分 8D /
 * N-22）。未知のコードは **表示しない**（`null`）。英語のコードをそのまま見せるより、種類の
 * 名前だけのほうが読みやすいため。
 */
export function describeInconsistencyDetail(inc: Inconsistency): string | null {
  const detail = inc.detail;
  if (detail === undefined) return null;
  const known = DETAIL_TEXT[detail];
  if (known !== undefined) return known;
  const missing = /^missing:(.*)$/.exec(detail);
  if (missing !== null) {
    const count = missing[1]!.split(',').filter((s) => s.length > 0).length;
    return REPAIR_FLOW_TEXT.missingVertices(String(count));
  }
  if (detail.startsWith('vertex:')) return REPAIR_FLOW_TEXT.vertexDiverges;
  const count = /^count:(\d+)$/.exec(detail);
  if (count !== null) return REPAIR_FLOW_TEXT.duplicateHistories(count[1]!);
  return null;
}

/** `detail` の符号 → 画面の言葉（固定の符号だけ。数を含むものは上の関数が組み立てる）。 */
const DETAIL_TEXT: Readonly<Record<string, string>> = {
  'top-level-mismatch': REPAIR_DETAIL_TEXT.topLevelMismatch,
  cycle: REPAIR_DETAIL_TEXT.cycle,
  'dangling-parent': REPAIR_DETAIL_TEXT.danglingParent,
  [HIERARCHY_DETAIL_POINT_LINE_PARENT]: REPAIR_DETAIL_TEXT.pointLineParent,
  [NEVER_EXISTS_DETAIL.DirectDomain]: REPAIR_DETAIL_TEXT.directDomainNeverExists,
  'duplicate-id': REPAIR_DETAIL_TEXT.duplicateId,
  'leaf-empty-shape': REPAIR_DETAIL_TEXT.leafEmptyShape,
  [NEVER_EXISTS_DETAIL.Aggregate]: REPAIR_DETAIL_TEXT.aggregateNeverExists,
  'leaf-with-children': REPAIR_DETAIL_TEXT.leafWithChildren,
  'positive-area-overlap': REPAIR_DETAIL_TEXT.positiveAreaOverlap,
  'same-time-spatial-conflict': REPAIR_DETAIL_TEXT.sameTimeSpatialConflict,
  'owner-feature-absent': REPAIR_DETAIL_TEXT.ownerFeatureAbsent,
  [FORBIDDEN_SHARED_VERTEX_DETAIL.LineArea]: REPAIR_DETAIL_TEXT.lineAreaSharedVertex,
  [FORBIDDEN_SHARED_VERTEX_DETAIL.PointArea]: REPAIR_DETAIL_TEXT.pointAreaSharedVertex,
  [FORBIDDEN_SHARED_VERTEX_DETAIL.PointLine]: REPAIR_DETAIL_TEXT.pointLineSharedVertex,
  [FORBIDDEN_SHARED_VERTEX_DETAIL.PointPoint]: REPAIR_DETAIL_TEXT.pointPointSharedVertex,
  'record-outside-own-series': REPAIR_DETAIL_TEXT.recordOutsideOwnSeries,
  [UNSHARED_SEAM_DETAIL.SameCoordinate]: REPAIR_DETAIL_TEXT.sameCoordinateDifferentVertex,
  [UNSHARED_SEAM_DETAIL.TJunction]: REPAIR_DETAIL_TEXT.tJunction,
};

/**
 * 修復方法の **画面の文**（増分 8D / N-22）。ふだんは U14 の文言（`option.label`）をそのまま使い、対象の名前や
 * 件数を含める方法だけを画面側で組み立てる。
 */
export function repairOptionText(
  option: RepairOption,
  inc?: Inconsistency,
  namer?: RepairNamer,
): string {
  // 孤立した歴史を「捨てる」選択肢では、中に何件の地物の記録があるかを表示する（本体の取り込み）。
  // 持ち主がいないだけで中身は存在するため、件数を見せないと「空のものを片付ける」と誤解される
  // 恐れがある。
  if (option.id === REPAIR_OPTION.DropOrphanHistory && inc !== undefined && namer !== undefined) {
    const members = inc.featureIds.reduce(
      (sum, id) => sum + (namer.historyMembers(id)?.length ?? 0),
      0,
    );
    return REPAIR_OPTION_TEXT.dropOrphanHistoryWithCount(members);
  }
  // B91: 除外するのは重なりの行で先に示した地物。選択する前に、実際の対象と全期間を明示する。
  if (option.id === REPAIR_OPTION.DropOverlappingFeature && inc !== undefined && namer !== undefined) {
    const target = overlapDropTarget(inc.featureIds);
    if (target !== undefined) {
      const info = namer.featureInfo(target);
      const sameName = info.name !== null && inc.featureIds.some(
        (id) => id !== target && namer.featureInfo(id).name === info.name,
      );
      return REPAIR_OPTION_TEXT.dropOverlapTarget(repairTargetLabel(info, sameName));
    }
  }
  return option.label;
}

/** 件数つきの方法の文（{@link repairOptionText}）。 */
export { REPAIR_OPTION_TEXT };

/**
 * どの行も **最初の方法を選んだ状態**から始める（増分 8D / 設計書 §E.1 の V14 の手順 (b)）。
 * 修復方法の並びは「おすすめ順で、先頭が既定」（U14 の `repairOptionsFor`）。方法が 1 つしか無い
 * 行はラジオボタンを表示しないため、ここで選んでおかないと［修復して読み込む］が押せない。
 */
export function defaultRepairChoices(rows: readonly RepairRow[]): RepairChoices {
  let choices = EMPTY_REPAIR_CHOICES;
  for (const row of rows) {
    const first = row.options[0];
    if (first !== undefined) choices = setRepairChoice(choices, row.index, first.id);
  }
  return choices;
}

/** Japanese label per inconsistency kind (FR-115; all 7 kinds, 省略しない). */
export const INCONSISTENCY_LABELS = {
  'missing-vertex-reference': INCONSISTENCY_LABEL_TEXT.missingVertexReference,
  'tree-topology': INCONSISTENCY_LABEL_TEXT.treeTopology,
  'shape-preservation': INCONSISTENCY_LABEL_TEXT.shapePreservation,
  'ring-hierarchy-invalid': INCONSISTENCY_LABEL_TEXT.ringHierarchyInvalid,
  'terminal-exclusion': INCONSISTENCY_LABEL_TEXT.terminalExclusion,
  'time-conflict': INCONSISTENCY_LABEL_TEXT.timeConflict,
  'anchor-spatial-overlap': INCONSISTENCY_LABEL_TEXT.anchorSpatialOverlap,
  'orphan-history': INCONSISTENCY_LABEL_TEXT.orphanHistory,
  'duplicate-owner-history': INCONSISTENCY_LABEL_TEXT.duplicateOwnerHistory,
  'vertex-coordinate-divergence': INCONSISTENCY_LABEL_TEXT.vertexCoordinateDivergence,
  'forbidden-shared-vertex': INCONSISTENCY_LABEL_TEXT.forbiddenSharedVertex,
  'record-outside-own-series': INCONSISTENCY_LABEL_TEXT.recordOutsideOwnSeries,
  'unshared-seam': INCONSISTENCY_LABEL_TEXT.unsharedSeam,
  'broken-territory-ring': INCONSISTENCY_LABEL_TEXT.brokenTerritoryRing,
  'world-circling-ring': INCONSISTENCY_LABEL_TEXT.worldCirclingRing,
  'line-zero-length-edge': INCONSISTENCY_LABEL_TEXT.lineZeroLengthEdge,
} as const satisfies Record<Inconsistency['kind'], string>;

// --- user choices (per-inconsistency repair option) -------------------------

/**
 * The user's in-flight choices: for each inconsistency index, the chosen repair
 * option id. An index ABSENT from the map is undecided (教訓 5.18: absence is
 * membership, not a falsy value). Transient; discarded on apply-success / abort.
 */
export const CHOOSE_SUBTRACTION = 'choose-subtraction' as const;
export type RepairChoice = RepairOptionId | SubtractChoice | typeof CHOOSE_SUBTRACTION;
export type RepairChoices = ReadonlyMap<number, RepairChoice>;

/** The empty choice set (the reset value, 教訓 5.2). */
export const EMPTY_REPAIR_CHOICES: RepairChoices = new Map();

/** Set / change the chosen option for one inconsistency; returns a NEW map. */
export function setRepairChoice(
  choices: RepairChoices,
  index: number,
  optionId: RepairChoice,
): RepairChoices {
  const next = new Map(choices);
  next.set(index, optionId);
  return next;
}

/**
 * Whether EVERY inconsistency has a chosen option (受け入れ基準 3: 各不整合に対し
 * 選択). An EMPTY report is trivially complete (教訓 5.18: 空レポートは正当値 — no
 * choice needed). Decided by count, never by a falsy short-circuit.
 */
export function allChoicesMade(rows: readonly RepairRow[], choices: RepairChoices): boolean {
  for (const row of rows) {
    if (!choices.has(row.index)) return false;
  }
  return true;
}

// --- applying the chosen repairs (U14 re-validated) -------------------------

/** Why a repair-apply pass did not finish with a fully-consistent project. */
export const REPAIR_OUTCOME = {
  /** Every chosen repair applied AND the project is now fully consistent. */
  Applied: 'applied',
  /** Not every inconsistency has a chosen option yet (caller must collect more). */
  Incomplete: 'incomplete',
  /** A chosen repair did not resolve its issue / left the project inconsistent. */
  Unresolved: 'unresolved',
} as const;

/** Result of applying the chosen repairs (discriminated; 教訓 5.26 戻り値で扱う). */
export type RepairApplyResult =
  | {
      readonly outcome: typeof REPAIR_OUTCOME.Applied;
      readonly project: DomainProject;
      /** 記録を修復した行の数（「そのまま残す」と、先の行の修復で解消しており適用しなかった行は数えない。B470）。 */
      readonly repairedRows: number;
      /**
       * 修復で捨てた記録の件数（「各地物に自分の年表を作って残す」で、同じ年に自分の年表の
       * 記録と食い違っていた孤立した歴史の記録）。0 なら何も捨てていない。
       */
      readonly discardedRecords: number;
      /** 「そのまま残す」を選び、修復の後も残っている不整合（前の回の分も含む）。無ければ省略可。 */
      readonly kept?: readonly Inconsistency[];
    }
  | { readonly outcome: typeof REPAIR_OUTCOME.Incomplete }
  | {
      readonly outcome: typeof REPAIR_OUTCOME.Unresolved;
      /** The project after the partial repairs (a new instance; not yet reflected). */
      readonly project: DomainProject;
      /** The remaining report so the modal can re-present the still-broken rows. */
      readonly remaining: ConsistencyReport;
      readonly subtractionRejected?: SubtractRejection | 'new-inconsistency';
      /** ここまでに直し終えた行の数。まだ残っている行は、やり直しで数える。 */
      readonly repairedRows: number;
      /** ここまでに捨てた記録の件数（やり直しが通ったときに合わせて知らせる）。 */
      readonly discardedRecords: number;
      /** ここまでに「そのまま残す」を選んだ不整合（やり直しへ持ち越す）。無ければ省略可。 */
      readonly kept?: readonly Inconsistency[];
    };

/**
 * 同じ不整合（種類・内訳・対象の地物が同じ。年は問わない）かどうかを判定する。「そのまま残す」を
 * 選んだ行の持ち越しと、再表示した画面での前回の方法との突き合わせに使う。形状の規則違反は先頭の id
 * で、重なりなどは組（id の集合）で判定する。
 */
function sameIssueAnyYear(kept: Inconsistency, inc: Inconsistency): boolean {
  if (kept.kind !== inc.kind || kept.detail !== inc.detail) return false;
  if (kept.kind === 'shape-preservation') {
    return kept.featureIds[0] !== undefined && kept.featureIds[0] === inc.featureIds[0];
  }
  if (kept.featureIds.length === 0 || kept.featureIds.length !== inc.featureIds.length) return false;
  const a = [...kept.featureIds].map(String).sort();
  const b = [...inc.featureIds].map(String).sort();
  return a.every((id, i) => id === b[i]);
}

function sameRingViolation(a: RingViolation, b: RingViolation): boolean {
  if (a.kind !== b.kind) return false;
  if (a.ringId === b.ringId && a.relatedRingId === b.relatedRingId) return true;
  // 兄弟・離れた外周の重なりでは組に順序がない。穴と親の違反は向きを保つ。
  return (a.kind === RING_VIOLATION.SiblingsOverlap || a.kind === RING_VIOLATION.EnclavesOverlap)
    && a.ringId === b.relatedRingId && a.relatedRingId === b.ringId;
}

/**
 * 置き場の行（B58）で揃えた後も、行 `inc` が検出されているかを判定する（進め役の仮決定 21）。同じ不整合かどうかは
 * 基本は {@link sameIssueAnyYear} で判定するが、修復の対象が変わらない内訳・写しの並びでは区別しない（B444）。年は
 * 問わない。揃えると記録の年が動くことがあるため、年まで比べると、まだ残っている行を解消したと誤判定する。対象の
 * 地物を持たない行は同一かどうか判別できないため、残っているとみなす（従来どおり適用する）。重複した歴史の行は、置き
 * 場・年ごとの行より先に適用されて再検査を通らないため、専用の再照合は置かない。
 */
export function stillDetected(inc: Inconsistency, detected: readonly Inconsistency[]): boolean {
  if (inc.featureIds.length === 0) return true;
  return detected.some((r) => {
    if (inc.kind !== r.kind) return false;
    switch (inc.kind) {
      // 欠けた点の並びや最初の違反の説明が変わっても、同じ対象の問題が一部でも残っているなら
      // 適用する。元の問題がすべて解消し、別の問題だけがあるならもう一度確認する（地物を不要に
      // 除外しない）。表示文字列は分解しない。
      case INCONSISTENCY.MissingVertexReference:
        if (inc.missingVertexIds === undefined || r.missingVertexIds === undefined) return sameIssueAnyYear(inc, r);
        return inc.featureIds.length === 1 && r.featureIds.length === 1
          && inc.featureIds[0] === r.featureIds[0]
          && r.missingVertexIds.some(id => inc.missingVertexIds!.includes(id));
      case INCONSISTENCY.RingHierarchyInvalid:
        if (inc.ringViolations === undefined || r.ringViolations === undefined) return sameIssueAnyYear(inc, r);
        return inc.featureIds.length === 1 && r.featureIds.length === 1
          && inc.featureIds[0] === r.featureIds[0]
          && r.ringViolations.some(v => inc.ringViolations!.some(old => sameRingViolation(old, v)));
      case INCONSISTENCY.RecordOutsideOwnSeries:
        // 持ち主は先頭。後続の写しの数・並びは、その系列を直す方法の対象ではない。
        return inc.featureIds[0] === r.featureIds[0];
      case INCONSISTENCY.VertexCoordinateDivergence:
        // 頂点の食い違いは頂点番号で同一性が決まる。引用する地物の写しが整理
        // されても同じ頂点は残り得る。別の頂点の問題では代用しない。
        if (inc.detail?.startsWith('vertex:') === true) return inc.detail === r.detail;
        return sameIssueAnyYear(inc, r);
      default:
        return sameIssueAnyYear(inc, r);
    }
  });
}

function isDuplicateFeature(inc: Inconsistency): boolean {
  return inc.kind === INCONSISTENCY.TreeTopology && inc.detail === HIERARCHY_VIOLATION.DuplicateId;
}

function isNeverExisting(inc: Inconsistency): boolean {
  return inc.detail === NEVER_EXISTS_DETAIL.Aggregate || inc.detail === NEVER_EXISTS_DETAIL.DirectDomain;
}

/** 地物の組と、暦を補完した同じ時点で照合する。 */
function issueAtKey(inc: Inconsistency, calendar: Calendar): string {
  const at = inc.atTime === undefined ? null : normalize(inc.atTime, calendar);
  return JSON.stringify([at, [...inc.featureIds].map(String).sort()]);
}

function duplicateKeys(inconsistencies: readonly Inconsistency[], calendar: Calendar): ReadonlySet<string> {
  return new Set(inconsistencies.filter(isDuplicateFeature).map((inc) => issueAtKey(inc, calendar)));
}

/**
 * Apply the user's chosen repairs to a NEW project instance and re-validate via
 * U14 (受け入れ基準 3 / 教訓 5.22). Each chosen option is applied in report order
 * through U14's `applyRepairWithReport` (pure — the input project is never mutated),
 * and the FINAL report decides success.
 *
 * **置き場の行で解けた行には、続けてその行の直し方を当てない**（B58。進め役の仮決定 21）。「下位領域ごとの歴史の
 * 錨へ移す」で中身が変わったら、そこで 1 回だけ全体を検査し直し、まだ当てていない行のうち、もう検出されない行は
 * 飛ばす（例: 揃えると同じ下位領域が 2 か所に居なくなるので、「同じ地物が複数あります。」の行の「最上位に変更」は
 * 当てない。当てると州が全部の年で国から外れる）。検査は報告の順で、置き場の行は年ごとの行（階層の重複など）より
 * 前、孤立した歴史の行より後に並ぶ（`checkConsistency`）。孤立した歴史の行で選んだ直し方は、揃える前に当たる。
 * 歴史を変える修復で地物 id の重複が解けることもある。重複の行を当てる前にだけ、最新の歴史に対する
 * 階層の検査を用意する。置き場の検査も、同じ歴史に対して行ったものなら使い回す。
 * 置き場より前の修復（孤立した歴史の取り込み・重複した歴史の除外など）で解けた年ごとの行も同じで、
 * 年ごとの行に入る直前に最大1回だけ全体を検査し直して、解けた行（頂点欠けなど重複・重なり以外も含む）には当てない。
 * どの年にも存在しない記録の行は年を持たず、年ごとの行より前に並ぶので、その組に入る直前にも最大1回検査し直す（B610）。
 *
 * **全体の整合検査は最後に 1 回だけ回す**（置き場の行で揃えたときと、どの年にも存在しない記録の行・年ごとの行に入る直前に歴史が変わっていたときに、上の検査し直しが最大で各1回加わる）（増分 7 の手直し 2 回目 /
 * バグ狩り 2-2）。1 行ごとに全体の整合検査を前後 2 回ずつ回すと、実データの 76 行で 99.5 秒かかり、画面が
 * 止まる。受け入れの判断は最後の検査だけで決まる。Returns:
 *   - Applied   when all chosen AND the final re-check is clean,
 *   - Incomplete when a row has no chosen option (the caller collects more),
 *   - Unresolved when repairs ran but the project is still inconsistent (the
 *     caller re-presents `remaining`).
 *
 * The caller reflects the returned project into the domain ONLY on `Applied`
 * (spec §C: 修復後データが妥当である結果を受けてからドメインへ反映する).
 *
 * **「そのまま残す」を選んだ行は、残ったままでよい**（2026-10-04、B39 の再検証 3-1）。
 * 子を持つ末端の行で `KeepLeafWithChildren` を選ぶと、その地物の同じ種類の不整合は最後の
 * 検査に残っていても受け入れる（ほかの行が全部解ければ `Applied`）。前の回で残すと決めた
 * 行は `previouslyKept` で渡す（やり直しの板で聞き直さない）。残した行のうち、最後の検査にも
 * 残っているものを `kept` で返し、呼び手が読み込みのあとに件数を知らせる。
 */
export function applyChosenRepairs(
  project: DomainProject,
  rows: readonly RepairRow[],
  choices: RepairChoices,
  calendar: Calendar,
  previouslyKept: readonly Inconsistency[] = [],
): RepairApplyResult {
  if (!allChoicesMade(rows, choices)) {
    return { outcome: REPAIR_OUTCOME.Incomplete };
  }

  let current = project;
  let discardedRecords = 0;
  const repaired: Inconsistency[] = [];
  const kept: Inconsistency[] = [...previouslyKept];
  const requests: SubtractRequest[] = [];
  /** 先の修復で解けた行を見分けるための検査し直し（まだなら null。仮決定 21）。 */
  let recheck: ConsistencyReport | null = null;
  let recheckHistories: DomainProject['histories'] | undefined;
  /**
   * どの年にも存在しない記録の行と、年ごとの行を処理する直前の再検査は、それぞれ最大1回とする（同じ組の行どうしで
   * 解消した行には適用する）。
   */
  let neverExistsRecheckDone = false;
  let timeRowRecheckDone = false;
  const recheckIfChanged = (): void => {
    if (current.histories === project.histories || recheckHistories === current.histories) return;
    recheck = checkRepairConsistency(current, calendar);
    recheckHistories = current.histories;
  };
  let overlapCheck: {
    histories: DomainProject['histories'];
    keysByDay: Map<Normalized, Set<string>>;
    placementDays: ReadonlySet<Normalized>;
    pairsByDay: Map<Normalized, Map<string, boolean>>;
    probe?: { day: Normalized; check: ReturnType<typeof createSpatialOverlapProbe> };
  } | undefined;
  const stillOverlaps = (inc: Inconsistency, time: TimePoint): boolean => {
    if (overlapCheck?.histories !== current.histories) {
      const reusable = recheckHistories === current.histories ? recheck : null;
      const keysByDay = new Map<Normalized, Set<string>>();
      for (const inc of reusable?.inconsistencies ?? []) {
        if (!isSpatialOverlap(inc) || inc.atTime === undefined) continue;
        const day = normalize(inc.atTime, calendar);
        const keys = keysByDay.get(day) ?? new Set<string>();
        keys.add(issueAtKey(inc, calendar));
        keysByDay.set(day, keys);
      }
      overlapCheck = {
        histories: current.histories,
        keysByDay,
        pairsByDay: new Map(),
        placementDays: new Set(reusable === null ? [] :
          distinctAnchorTimes(current.histories, calendar).map((t) => normalize(t, calendar))),
      };
    }
    const day = normalize(time, calendar);
    const key = issueAtKey(inc, calendar);
    if (overlapCheck.placementDays.has(day)) return overlapCheck.keysByDay.get(day)?.has(key) === true;
    const [first, second] = inc.featureIds;
    if (inc.featureIds.length !== 2 || first === undefined || second === undefined) return false;
    const pairs = overlapCheck.pairsByDay.get(day) ?? new Map<string, boolean>();
    const prior = pairs.get(key);
    if (prior !== undefined) return prior;
    if (overlapCheck.probe?.day !== day) {
      // 検査結果は日ごとに残すが、大きい断面は最後の 1 日分だけ保持する。
      overlapCheck.probe = { day, check: createSpatialOverlapProbe(current.histories, calendar, time) };
    }
    const hit = overlapCheck.probe.check(first, second);
    pairs.set(key, hit);
    overlapCheck.pairsByDay.set(day, pairs);
    return hit;
  };

  let duplicateCheck: {
    readonly histories: DomainProject['histories'];
    readonly keys: ReadonlySet<string>;
  } = { histories: project.histories, keys: new Set() };
  // 時点は現在の歴史の錨からではなく、利用者が選んだ元の行から取得する。変更がない修復では
  // 構築しない。
  let originalTimes: ReadonlyMap<Normalized, TimePoint> | undefined;
  const sampleTimes = (): ReadonlyMap<Normalized, TimePoint> =>
    originalTimes ??= new Map(rows.flatMap(({ inconsistency }) => {
      if (!isDuplicateFeature(inconsistency) || inconsistency.atTime === undefined) return [];
      return [[normalize(inconsistency.atTime, calendar), inconsistency.atTime] as const];
    }));
  for (const row of rows) {
    const optionId = choices.get(row.index);
    // allChoicesMade guarantees presence; the guard keeps the type total.
    if (optionId === undefined || optionId === CHOOSE_SUBTRACTION) return { outcome: REPAIR_OUTCOME.Incomplete };
    if (typeof optionId !== 'string') {
      requests.push({ inconsistency: row.inconsistency, choice: optionId });
      continue;
    }
    const overlapDrop = optionId === REPAIR_OPTION.DropOverlappingFeature && isSpatialOverlap(row.inconsistency);
    // 年ごとの行に入る直前に 1 回だけ行う。置き場より前の修復（孤立した歴史の取り込み・重複した歴史の
    // 除外など）で歴史が変わっていたら全体を検査し直し、解消された年ごとの行（重複・重なり以外も含む）には
    // 修復方法を適用しない。置き場の行で検査済みの歴史なら追加しない（B58。仮決定 21 の一般化）。
    if (row.inconsistency.atTime !== undefined && !isDuplicateFeature(row.inconsistency) && !overlapDrop && !timeRowRecheckDone) {
      timeRowRecheckDone = true;
      recheckIfChanged();
    }
    // どの年にも存在しない記録の行（年を持たない）を処理する直前にも1回再検査する。時間の矛盾の修復などで
    // 存在するようになった直轄領を除外しないためである（B610）。この組の修復方法は「そのまま残す」と直轄領の
    // 除外だけで、ほかの記録を存在させることはないため、行ごとには再検査しない。
    if (isNeverExisting(row.inconsistency) && !neverExistsRecheckDone) {
      neverExistsRecheckDone = true;
      recheckIfChanged();
    }
    if (isDuplicateFeature(row.inconsistency)) {
      if (current.histories !== project.histories) {
        if (duplicateCheck.histories !== current.histories) {
          duplicateCheck = {
            histories: current.histories,
            keys: duplicateKeys(checkHierarchyOverTime(current.histories, calendar, [...sampleTimes().values()]), calendar),
          };
        }
        if (row.inconsistency.featureIds.length !== 0 && !duplicateCheck.keys.has(issueAtKey(row.inconsistency, calendar))) {
          continue;
        }
      }
    } else if (overlapDrop) {
      // 先の修復が重なりを解いたなら、残った側を除外しない。消えた錨の境目でも元の時点を調べる。
      const times = row.slices ?? (row.inconsistency.atTime === undefined ? [] : [row.inconsistency.atTime]);
      if (current.histories !== project.histories && !times.some((time) => stillOverlaps({ ...row.inconsistency, atTime: time }, time))) continue;
    } else if (recheck !== null && !stillDetected(row.inconsistency, recheck.inconsistencies)) {
      continue;
    }
    if (KEEP_REPAIR_OPTIONS.has(optionId)) kept.push(row.inconsistency);
    const applied = applyRepairWithReport(current, row.inconsistency, optionId, calendar);
    const changed = applied.project !== current;
    current = applied.project;
    if (changed) repaired.push(row.inconsistency);
    discardedRecords += applied.discardedRecords;
    if (changed && optionId === REPAIR_OPTION.MoveRecordsToOwnSeries) {
      recheck = checkRepairConsistency(current, calendar);
      recheckHistories = current.histories;
      const selectedTimes = sampleTimes();
      const missing = selectedTimes.size === 0 ? [] : (() => {
        const boundaries = new Set(distinctAnchorTimes(current.histories, calendar).map((t) => normalize(t, calendar)));
        return [...selectedTimes].flatMap(([day, t]) => boundaries.has(day) ? [] : [t]);
      })();
      // 置き場を直した全体検査に含まれていない時点だけを、同じ階層検査で補う。
      const supplemental = missing.length === 0 ? [] : checkHierarchyOverTime(current.histories, calendar, missing);
      duplicateCheck = {
        histories: current.histories,
        keys: duplicateKeys([...recheck.inconsistencies, ...supplemental], calendar),
      };
    }
  }
  if (requests.length > 0) {
    const before = groupOverlapPeriods(checkRepairConsistency(current, calendar).inconsistencies, current, calendar).map(row => row.inconsistency);
    const beforeTimes = distinctAnchorTimes(current.histories, calendar);
    const existedBefore = (prior: Inconsistency, inc: Inconsistency): boolean => {
      if (isSpatialOverlap(inc)) return overlapAtWithin(prior, inc, calendar);
      if (!sameIssueAnyYear(prior, inc)) return false;
      const at = inc.atTime;
      if (at === undefined) return prior.atTime === undefined && JSON.stringify(prior.timeRange) === JSON.stringify(inc.timeRange);
      const previous = [...beforeTimes].reverse().find(t => compare(t, at, calendar) <= 0);
      return previous !== undefined && prior.atTime !== undefined && compare(previous, prior.atTime, calendar) === 0;
    };
    const subtracted = subtractRepairPeriods(current, requests, calendar);
    // 差し引きが新しい不整合を生まないこと。失敗時はこの回の変更を一切渡さない。
    const after = subtracted.kind === 'ok' ? checkRepairConsistency(subtracted.project, calendar) : undefined;
    if (subtracted.kind === 'rejected' || after === undefined || after.inconsistencies.some(inc => !before.some(prior => existedBefore(prior, inc)))) {
      return { outcome: REPAIR_OUTCOME.Unresolved, project, remaining: checkRepairConsistency(project, calendar), repairedRows: 0, discardedRecords: 0, kept: previouslyKept, subtractionRejected: subtracted.kind === 'rejected' ? subtracted.reason : 'new-inconsistency' };
    }
    current = subtracted.project;
    repaired.push(...requests.map((request) => request.inconsistency));
  }
  const checked: ConsistencyReport = checkRepairConsistency(current, calendar);
  const coveredBy = (k: Inconsistency, inc: Inconsistency): boolean =>
    isSpatialOverlap(inc) ? overlapAtWithin(k, inc, calendar) : sameIssueAnyYear(k, inc);
  const stillOpen = checked.inconsistencies.filter((inc) => !kept.some((k) => coveredBy(k, inc)));
  const lastRemaining: ConsistencyReport =
    stillOpen.length === checked.inconsistencies.length
      ? checked
      : { ok: stillOpen.length === 0, inconsistencies: stillOpen };

  // The project is acceptable ONLY if the FINAL re-check is fully consistent
  // (教訓 5.18: emptiness decided by the report's flag/length, not a short-circuit) —
  // 「そのまま残す」を選んだ行の分は除いて数える。
  if (lastRemaining.ok && lastRemaining.inconsistencies.length === 0) {
    // ほかの行の修復で解消したものは、残した記録に数えない（B610）。共有頂点でつながっていない境界は、この
    // 検査では報告されない通知のみの行であるため、照合せずに残す。
    const stillKept = kept.filter((k) =>
      k.kind === INCONSISTENCY.UnsharedSeam || checked.inconsistencies.some((inc) => coveredBy(k, inc)));
    return { outcome: REPAIR_OUTCOME.Applied, project: current, repairedRows: repaired.length, discardedRecords, kept: stillKept };
  }
  return {
    outcome: REPAIR_OUTCOME.Unresolved,
    project: current,
    remaining: lastRemaining,
    repairedRows: repaired.filter((inc) => !stillDetected(inc, lastRemaining.inconsistencies)).length,
    discardedRecords,
    kept,
  };
}
