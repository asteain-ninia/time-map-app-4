// 読み込みのときの修復の、画面によらない部分。検査の報告を行に直し、選んだ直し方を持ち、
// まとめて当てて、もう一度検査する。
//
// 不整合を見つけること・直し方の一覧・直すことは、`domain/persistence` が持つ。直し方は、
// 不整合ごとに `repairOptionsFor` から取る。渡されたプロジェクトは書き換えない。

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

/** 修復の画面の 1 行。`index` は報告の中の順番で、選んだ直し方をこの行に結び付ける。 */
export interface RepairRow {
  /** 報告の中の順番。 */
  readonly index: number;
  readonly inconsistency: Inconsistency;
  /** この不整合に選べる直し方。 */
  readonly options: readonly RepairOption[];
  /** 選択肢の並びを変えた理由（1 行。無ければ省略）。画面の行に出す。 */
  readonly note?: string;
  readonly slices?: readonly TimePoint[];
}

/**
 * 行を作るときに見る、読み込んだプロジェクト。画面と、直す処理は、同じ `context` で行を
 * 作ること。違うと、既定の直し方が食い違う。
 */
export interface RepairRowContext {
  readonly project: DomainProject;
  readonly calendar: Calendar;
  /** 1 回目に選んだ方法。もう一度出すときに、解消しなかった行の既定に戻さないために使う。 */
  readonly tried?: readonly TriedRepair[] | undefined;
}

/** 1 回目の画面で、ある不整合に選んだ方法。 */
export interface TriedRepair {
  readonly inconsistency: Inconsistency;
  readonly optionId: RepairOptionId;
}

/** 画面の行と選んだ方法から、もう一度出す画面へ渡す {@link TriedRepair} を作る。 */
export function triedRepairsFrom(rows: readonly RepairRow[], choices: RepairChoices): TriedRepair[] {
  const out: TriedRepair[] = [];
  for (const row of rows) {
    const optionId = choices.get(row.index);
    if (typeof optionId === 'string' && optionId !== CHOOSE_SUBTRACTION) out.push({ inconsistency: row.inconsistency, optionId });
  }
  return out;
}

/** 報告から、行を作る。 */
export function buildRepairRows(report: ConsistencyReport, context?: RepairRowContext): RepairRow[] {
  const grouped = context === undefined ? report.inconsistencies.map((inconsistency) => ({ inconsistency, slices: undefined })) : groupOverlapPeriods(report.inconsistencies, context.project, context.calendar);
  const rowOf = ({ inconsistency, slices }: (typeof grouped)[number], index: number, leafDefault: LeafDefault): RepairRow => {
    if (context === undefined) {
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
 * 「下位領域を持つ末端」の行の、地物ごとの既定（直轄領を作る地物は入れない）。直轄領を作れるか、
 * 作る必要があるかは、ほかの行の直し方で変わる。だから、全部の行を既定のまま当てた結果で決める。
 */
function leafDefaults(rows: readonly RepairRow[], context: RepairRowContext): ReadonlyMap<FeatureId | undefined, LeafDefault> {
  const { project, calendar } = context;
  const out = new Map<FeatureId | undefined, LeafDefault>();
  const leafRows = rows.filter((row) => isLeafWithChildren(row.inconsistency));
  const choices = new Map(defaultRepairChoices(rows));
  // 1. 末端の行を残したまま、ほかの行だけを直す。それで解ける地物に直轄領を作ると、要らない地物が
  //    増える。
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
 * 不整合 1 件の文。関係する地物を名前で呼び、内部の ID は出さない。
 *
 * `namer`（{@link buildRepairNamer}）があれば、1 件ずつ名前で呼ぶ。名前が無ければ「名前のない
 * 面（1500年に作成）」、同じ名前が並べば作成年を添える。歴史の行は「〈名前〉の歴史」と呼ぶ。
 * 持ち主の居ない歴史は、中の地物の名前で呼ぶ。
 *
 * `namer` が無ければ、報告の名前の欄を使う。空なら「名前のない地物」、ID が入っていれば「名前の
 * 分からない地物」と呼ぶ。名前があっても ID を入れてくる種類があるので、名前が無いとは言わない。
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
 * 報告の名前の欄だけで呼ぶ。対象ごとに名前があるかを見る。名前を数えてから引き算すると、
 * 同じ名前の地物が 2 件あるときに数が合わない。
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
 * 不整合の細かい理由（`detail` の符号）を、画面の文に直す。知らない符号なら `null`（そのまま
 * 見せない）。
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

/** `detail` の符号 → 画面の文。数を含むものは、上の関数が組み立てる。 */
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
};

/** 直し方の文。ふつうは `option.label` を使い、名前や件数を入れるものだけを、ここで組み立てる。 */
export function repairOptionText(
  option: RepairOption,
  inc?: Inconsistency,
  namer?: RepairNamer,
): string {
  // 持ち主の居ない歴史を捨てる直し方には、中の地物の記録の件数を入れる。無いと、
  // 空のものを片付けるように見える。
  if (option.id === REPAIR_OPTION.DropOrphanHistory && inc !== undefined && namer !== undefined) {
    const members = inc.featureIds.reduce(
      (sum, id) => sum + (namer.historyMembers(id)?.length ?? 0),
      0,
    );
    return REPAIR_OPTION_TEXT.dropOrphanHistoryWithCount(members);
  }
  // 除外するのは重なりの行で先に示した地物。選択する前に、実際の対象と全期間を明示する。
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

/**
 * どの行も、最初の直し方を選んだ状態から始める。直し方は、おすすめの順に並んでいる。1 つしか無い
 * 行には選ぶ欄が出ないので、ここで選んでおかないと［修復して読み込む］を押せない。
 */
export function defaultRepairChoices(rows: readonly RepairRow[]): RepairChoices {
  let choices = EMPTY_REPAIR_CHOICES;
  for (const row of rows) {
    const first = row.options[0];
    if (first !== undefined) choices = setRepairChoice(choices, row.index, first.id);
  }
  return choices;
}

/** 不整合の種類の名前。 */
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

/** 選んだ直し方。行の順番 → 直し方の id。無い行は、まだ選んでいない。 */
export const CHOOSE_SUBTRACTION = 'choose-subtraction' as const;
export type RepairChoice = RepairOptionId | SubtractChoice | typeof CHOOSE_SUBTRACTION;
export type RepairChoices = ReadonlyMap<number, RepairChoice>;

/** 何も選んでいない状態。 */
export const EMPTY_REPAIR_CHOICES: RepairChoices = new Map();

/** 1 行の直し方を選ぶ。新しい表を返す。 */
export function setRepairChoice(
  choices: RepairChoices,
  index: number,
  optionId: RepairChoice,
): RepairChoices {
  const next = new Map(choices);
  next.set(index, optionId);
  return next;
}

/** 全部の行で直し方を選んだか。行が無ければ真。 */
export function allChoicesMade(rows: readonly RepairRow[], choices: RepairChoices): boolean {
  for (const row of rows) {
    if (!choices.has(row.index)) return false;
  }
  return true;
}

/** 直した結果。 */
export const REPAIR_OUTCOME = {
  /** 全部直り、不整合が無くなった。 */
  Applied: 'applied',
  /** まだ選んでいない行がある。 */
  Incomplete: 'incomplete',
  /** 直したが、不整合が残っている。 */
  Unresolved: 'unresolved',
} as const;

/** 直した結果の中身。 */
export type RepairApplyResult =
  | {
      readonly outcome: typeof REPAIR_OUTCOME.Applied;
      readonly project: DomainProject;
      /** 直した行の数。「そのまま残す」の行と、先の行で解消して当てなかった行は数えない。 */
      readonly repairedRows: number;
      /** 修復で捨てた記録の件数。0 なら、何も捨てていない。 */
      readonly discardedRecords: number;
      /** 「そのまま残す」を選び、修復の後も残っている不整合（前の回の分も含む）。無ければ省略可。 */
      readonly kept?: readonly Inconsistency[];
    }
  | { readonly outcome: typeof REPAIR_OUTCOME.Incomplete }
  | {
      readonly outcome: typeof REPAIR_OUTCOME.Unresolved;
      /** 途中まで直したプロジェクト。まだ反映していない。 */
      readonly project: DomainProject;
      /** 残っている不整合。画面にもう一度出す。 */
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
 * 同じ不整合か（種類・内訳・対象の地物が同じ。年は見ない）。「そのまま残す」の持ち越しと、
 * もう一度出した画面での、前の方法との照合に使う。輪の形の違反は先頭の id で、重なりなどは
 * id の組で比べる。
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
 * 記録をそろえ直した後の検査でも、行 `inc` が見つかるか。{@link sameIssueAnyYear} で比べ、
 * 直す対象が変わらない内訳の違いは見ない。
 *
 * 年は比べない。そろえると記録の年が動くことがあり、まだ残っている行を、解消したと間違える。
 * 対象の地物が無い行は、残っているとみなす。
 */
export function stillDetected(inc: Inconsistency, detected: readonly Inconsistency[]): boolean {
  if (inc.featureIds.length === 0) return true;
  return detected.some((r) => {
    if (inc.kind !== r.kind) return false;
    switch (inc.kind) {
      // 欠けた頂点の並びや、最初の違反の説明が変わっても、同じ対象の問題が残っていれば当てる。
      // 元の問題が無くなり、別の問題だけがあるなら、もう一度聞く。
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
        // 頂点の座標の食い違いは、頂点の番号で比べる。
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
 * 選んだ直し方を、報告の順に当て、最後にもう一度検査する。渡されたプロジェクトは書き換えない。
 *
 * 先の行の直し方で解消した行には、続けて当てない。例えば、記録を自分の歴史へ移すと、「同じ地物が
 * 複数あります」も解消する。そこへ「最上位に変更」を当てると、国から外れてしまう。解消したかは、
 * 次のときに検査し直して決める。
 * - 記録を自分の歴史へ移す行で、中身が変わった後
 * - どの年にも存在しない記録の行と、年ごとの行に入る直前（歴史が変わっていれば、それぞれ
 *   1 回だけ）
 * - 重複した地物の行の前（所属の検査だけ）
 *
 * 全体の検査は、1 行ごとには行わない。実データの 76 行で 100 秒近くかかる。
 *
 * 返すもの:
 * - `Applied`: 全部選んであり、最後の検査で不整合が無い。このときだけ反映する。
 * - `Incomplete`: まだ選んでいない行がある。
 * - `Unresolved`: 不整合が残っている（`remaining`）。
 *
 * 「そのまま残す」を選んだ行は、残っていてもよい。もう一度出した画面では聞き直さないよう、
 * `previouslyKept` で渡す。最後の検査にも残っているものは、`kept` で返す。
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
  /** 検査し直すのは、それぞれ 1 回まで。 */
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
  // 年は、今の錨からでなく、利用者が選んだ元の行から取る。変更の無い修復では作らない。
  let originalTimes: ReadonlyMap<Normalized, TimePoint> | undefined;
  const sampleTimes = (): ReadonlyMap<Normalized, TimePoint> =>
    originalTimes ??= new Map(rows.flatMap(({ inconsistency }) => {
      if (!isDuplicateFeature(inconsistency) || inconsistency.atTime === undefined) return [];
      return [[normalize(inconsistency.atTime, calendar), inconsistency.atTime] as const];
    }));
  for (const row of rows) {
    const optionId = choices.get(row.index);
    // ここには来ない（型のための確かめ）。
    if (optionId === undefined || optionId === CHOOSE_SUBTRACTION) return { outcome: REPAIR_OUTCOME.Incomplete };
    if (typeof optionId !== 'string') {
      requests.push({ inconsistency: row.inconsistency, choice: optionId });
      continue;
    }
    const overlapDrop = optionId === REPAIR_OPTION.DropOverlappingFeature && isSpatialOverlap(row.inconsistency);
    // 年ごとの行に入る直前に、1 回だけ。先の行で歴史が変わっていたら検査し直し、解消した行には
    // 当てない。もう検査した歴史なら、し直さない。
    if (row.inconsistency.atTime !== undefined && !isDuplicateFeature(row.inconsistency) && !overlapDrop && !timeRowRecheckDone) {
      timeRowRecheckDone = true;
      recheckIfChanged();
    }
    // どの年にも存在しない記録の行の直前にも、1 回だけ検査し直す。先の行で存在するようになった
    // 直轄領を消さないため。この行の直し方は、ほかの記録を存在させることが無いので、
    // 行ごとには要らない。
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

  // 最後の検査で不整合が無いときだけ受け入れる。「そのまま残す」の行は除いて数える。
  if (lastRemaining.ok && lastRemaining.inconsistencies.length === 0) {
    // ほかの行の修復で解消したものは、残した記録に数えない。
    const stillKept = kept.filter((k) => checked.inconsistencies.some((inc) => coveredBy(k, inc)));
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
