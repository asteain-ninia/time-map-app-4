// 重なりの解決の画面で使う純粋関数。一覧の中身、全部選んだかの判定、確定へ渡す `Resolution[]` を
// 作る。

import type { FeatureId } from '../../domain/ids';
import type {
  Conflict,
  ConflictTime,
  Resolution,
} from '../../domain/consistency/index';
import { formatTimePoint } from '../timeline/time-display';

import { CONFLICT_ROW_TEXT, CONFLICT_STRINGS } from './strings';

/** 年を日本語にする。範囲なら期間ごとに言う（「1000年から1200年になるまで、1500年から」）。 */
export function formatConflictTime(time: ConflictTime): string {
  switch (time.kind) {
    case 'point':
      return formatTimePoint(time.at);
    case 'range':
      return time.spans
        .map(({ from, until }) =>
          until === null
            ? CONFLICT_ROW_TEXT.timeSince(formatTimePoint(from))
            : CONFLICT_ROW_TEXT.timeBetween(formatTimePoint(from), formatTimePoint(until)),
        )
        .join(CONFLICT_ROW_TEXT.timeSpanSeparator);
  }
}

/** 選んだ残し方。重なりの id から、残す地物を引く。無い id は、まだ選んでいない。 */
export type ResolutionDrafts = ReadonlyMap<string, FeatureId>;

/** 何も選んでいない状態。 */
export const EMPTY_DRAFTS: ResolutionDrafts = new Map();

/** 残す地物を選ぶ（選び直しも同じ）。新しい表を返す。 */
export function setDraftPriority(
  drafts: ResolutionDrafts,
  conflictId: string,
  priorityFeatureId: FeatureId,
): ResolutionDrafts {
  const next = new Map(drafts);
  next.set(conflictId, priorityFeatureId);
  return next;
}

/** 一覧から消えた重なりの選択を捨てる。残すと、次の一覧に紛れ込む。 */
export function pruneDrafts(
  drafts: ResolutionDrafts,
  conflicts: readonly Conflict[],
): ResolutionDrafts {
  const live = new Set(conflicts.map((c) => c.id));
  const next = new Map<string, FeatureId>();
  for (const [id, prio] of drafts) {
    if (live.has(id)) next.set(id, prio);
  }
  return next;
}

/** まだ選んでいない重なりの id。 */
export function unresolvedConflictIds(
  conflicts: readonly Conflict[],
  drafts: ResolutionDrafts,
): readonly string[] {
  const out: string[] = [];
  for (const c of conflicts) {
    if (!drafts.has(c.id)) out.push(c.id);
  }
  return out;
}

/** 全部選んだか。{@link unresolvedConflictIds} と同じ見方で決める。一覧が空でも真になる。 */
export function allConflictsResolved(
  conflicts: readonly Conflict[],
  drafts: ResolutionDrafts,
): boolean {
  return unresolvedConflictIds(conflicts, drafts).length === 0;
}

/** 残す側ではないほうの地物。`priority` が 2 件のどちらでもなければ `undefined`。 */
export function adjustFeatureFor(
  conflict: Conflict,
  priorityFeatureId: FeatureId,
): FeatureId | undefined {
  if (priorityFeatureId === conflict.a.featureId) return conflict.b.featureId;
  if (priorityFeatureId === conflict.b.featureId) return conflict.a.featureId;
  return undefined;
}

/**
 * 選んだ内容から {@link Resolution} を、一覧と同じ順で作る。{@link allConflictsResolved} が
 * 真のときだけ呼ぶ。足りなければ例外にする。
 */
export function toResolutions(
  conflicts: readonly Conflict[],
  drafts: ResolutionDrafts,
): Resolution[] {
  const out: Resolution[] = [];
  for (const c of conflicts) {
    const priorityFeatureId = drafts.get(c.id);
    if (priorityFeatureId === undefined) {
      throw new Error(`conflict ${c.id} has no resolution draft`);
    }
    const adjustFeatureId = adjustFeatureFor(c, priorityFeatureId);
    if (adjustFeatureId === undefined) {
      throw new Error(
        `conflict ${c.id}: priority ${String(priorityFeatureId)} is not a participant`,
      );
    }
    out.push({ conflictId: c.id, priorityFeatureId, adjustFeatureId });
  }
  return out;
}

/** 行の状態。 */
export const ROW_STATE = {
  Unresolved: 'unresolved',
  Resolved: 'resolved',
} as const;

export type RowState = (typeof ROW_STATE)[keyof typeof ROW_STATE];

/** 一覧の 1 行。 */
export interface ConflictRowVM {
  readonly conflictId: string;
  /** 重なった年。 */
  readonly timeLabel: string;
  /** 2 件の名前（a・b の順）。 */
  readonly featureNames: readonly [string, string];
  /** 重なりの種類。 */
  readonly kindLabel: string;
  readonly state: RowState;
  /** 残す地物。まだなら undefined。 */
  readonly priorityFeatureId: FeatureId | undefined;
}

/** 一覧の全体。 */
export interface ConflictListVM {
  readonly rows: readonly ConflictRowVM[];
  /** まだ選んでいない行の数。 */
  readonly unresolvedCount: number;
  /** 全部選んだか。 */
  readonly allResolved: boolean;
}

/**
 * 一覧を作る。数は {@link unresolvedConflictIds} と同じ見方なので、［適用］の判定と食い
 * 違わない。
 */
export function buildConflictListVM(
  conflicts: readonly Conflict[],
  drafts: ResolutionDrafts,
): ConflictListVM {
  const rows: ConflictRowVM[] = conflicts.map((c) => {
    const priorityFeatureId = drafts.get(c.id);
    return {
      conflictId: c.id,
      timeLabel: formatConflictTime(c.time),
      featureNames: [c.a.displayName, c.b.displayName] as const,
      kindLabel: CONFLICT_STRINGS.kindTerminalOverlap,
      state: priorityFeatureId === undefined ? ROW_STATE.Unresolved : ROW_STATE.Resolved,
      priorityFeatureId,
    };
  });
  const unresolvedCount = unresolvedConflictIds(conflicts, drafts).length;
  return { rows, unresolvedCount, allResolved: unresolvedCount === 0 };
}
