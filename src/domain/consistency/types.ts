// 編集を確定する手続きの型。手続きは状態 `S` の中身を知らず、必要な計算は
// {@link ConsistencyPorts} を通して呼ぶ。

import type { FeatureId } from '../ids';
import type { GeoMultiPolygon } from '../geometry/types';
import type { TimePoint } from '../time/time-point';
import type { Command } from '../command/command';

/** 編集案。1 つの地物の歴史の錨の、編集後の全体を持つ。`snapshot` の中身は、手続きでは見ない。 */
export interface EditProposal<Snapshot> {
  readonly featureId: FeatureId;
  /** 歴史の錨の時点。 */
  readonly anchorTime: TimePoint;
  readonly snapshot: Snapshot;
}

export function createEditProposal<Snapshot>(
  featureId: FeatureId,
  anchorTime: TimePoint,
  snapshot: Snapshot,
): EditProposal<Snapshot> {
  return { featureId, anchorTime, snapshot };
}

export const CONFLICT_KIND = {
  /** 末端地物どうしの重なり。 */
  TerminalOverlap: 'terminal-overlap',
} as const;

export type ConflictKind = (typeof CONFLICT_KIND)[keyof typeof CONFLICT_KIND];

/** 重なりが続く期間。`until` の年からは重ならない。`null` なら、記録の終わりまで続く。 */
export interface ConflictSpan {
  readonly from: TimePoint;
  readonly until: TimePoint | null;
}

/**
 * 重なりの時期。`point` は、その年だけを調べたもの。`range` は、新しい年まで調べたもので、
 * 途切れれば期間が複数になる。`from` は最初の期間の始まり。
 */
export type ConflictTime =
  | { readonly kind: 'point'; readonly at: TimePoint }
  | { readonly kind: 'range'; readonly from: TimePoint; readonly spans: readonly ConflictSpan[] };

export interface ConflictParticipant {
  readonly featureId: FeatureId;
  readonly displayName: string;
}

/** 競合 1 件。どの地物どうしが、いつ、どこで重なるか。 */
export interface Conflict {
  readonly id: string;
  readonly kind: ConflictKind;
  readonly time: ConflictTime;
  /**
   * 削る年（古い順）。形の編集の検出時だけ設定される。より新しい年にだけ重なる組は、編集した年に
   * 片方が存在せず、その年では削れない。設定されていなければ、確定する年で削る。同じ組が続く年は、
   * どちらかの形が変わる年だけが入る。
   */
  readonly slices?: readonly TimePoint[];
  readonly a: ConflictParticipant;
  readonly b: ConflictParticipant;
  /** 重なりの範囲。離れた断片もすべて含む。 */
  readonly overlap: GeoMultiPolygon;
  /**
   * どの年でも、重なりが座標の目盛りより細い断片だけか（`spatial/overlap.ts` の
   * `OverlapPair.belowGrid`）。上限まで削って残ったのがこれだけなら、確定を拒否しない。
   */
  readonly belowGrid?: true;
}

/** 重なりの解決 1 件。`priorityFeatureId` を残し、`adjustFeatureId` から重なりを削る。 */
export interface Resolution {
  /** 対象の {@link Conflict.id}。 */
  readonly conflictId: string;
  readonly priorityFeatureId: FeatureId;
  readonly adjustFeatureId: FeatureId;
}

/** 重なりと、その解決。{@link ConsistencyPorts.applyResolution} に渡す。 */
export interface ResolutionRow {
  readonly conflict: Conflict;
  readonly resolution: Resolution;
}

export const PROCESS_STATUS = {
  Committed: 'committed',
  ConflictsPending: 'conflicts-pending',
  Rejected: 'rejected',
} as const;

/** 断った理由の種類。 */
export const REJECTION_KIND = {
  /** 時刻の検査で断られた。 */
  TimeViolation: 'time-violation',
  /** 編集の制約に反する。 */
  ConstraintViolation: 'constraint-violation',
  /** 上限まで削っても、重なりが残った。 */
  ConvergenceFailure: 'convergence-failure',
  /** 起こらないはずの食い違い。 */
  Internal: 'internal-error',
} as const;

export type RejectionKind = (typeof REJECTION_KIND)[keyof typeof REJECTION_KIND];

/** 時刻の検査が返した理由。中身は手続きでは見ない。 */
export type TimeRejectionReason = unknown;

/** 確定した。次の状態と、履歴に積むコマンド 1 つを持つ。 */
export interface CommittedResult<S> {
  readonly status: typeof PROCESS_STATUS.Committed;
  readonly state: S;
  readonly command: Command<S>;
}

/**
 * 重なりがあり、確定を止めている状態。`trialState` は、重なりを見つけたときの仮の状態で、削った
 * 後ならその形が入る。画面は、重なりの図をここから描く。確定済みの状態から描くと、削る前の形が
 * 表示される。
 */
export interface ConflictsPendingResult<S = unknown> {
  readonly status: typeof PROCESS_STATUS.ConflictsPending;
  readonly conflicts: readonly Conflict[];
  /** まだ解決が選ばれていない競合。 */
  readonly unresolvedConflictIds: readonly string[];
  readonly trialState: S;
}

/** 断った。種類と、利用者に見せる文を持つ。 */
export interface RejectedResult {
  readonly status: typeof PROCESS_STATUS.Rejected;
  readonly kind: RejectionKind;
  readonly message: string;
  readonly detail?: unknown;
}

export const UNTRIMMABLE_CONFLICT_KIND = 'untrimmable-conflict';

/**
 * 削った形が作れなかったときの {@link RejectedResult.detail}。多くは、削る側がすべて覆われて何も
 * 残らないときである。画面が地物の名前を表示するのに使う。
 */
export interface UntrimmableConflict {
  readonly kind: typeof UNTRIMMABLE_CONFLICT_KIND;
  readonly conflict: Conflict;
  /** 削る側（残す側に選ばれなかったほう）。 */
  readonly adjustFeatureId: FeatureId;
}

/** 断りが「削った形が作れない」なら、その組。ほかの理由なら undefined。 */
export function untrimmableConflictOf(rejected: RejectedResult): UntrimmableConflict | undefined {
  const detail = rejected.detail;
  if (typeof detail !== 'object' || detail === null) return undefined;
  return (detail as { kind?: unknown }).kind === UNTRIMMABLE_CONFLICT_KIND ? (detail as UntrimmableConflict) : undefined;
}

export type ProcessResult<S> =
  | CommittedResult<S>
  | ConflictsPendingResult<S>
  | RejectedResult;

export type TimeCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: TimeRejectionReason };

/** 見つけた競合。無ければ空。末端地物だけを調べる。 */
export type SpatialCheckResult = readonly Conflict[];

/** 現在の計算の段。件数はその段で実際に数えられる単位だけを持つ（全体の進捗率ではない）。 */
export type ProcessProgress =
  | { readonly stage: 'prepare' | 'time' | 'constraints' | 'final-check' | 'command' }
  | { readonly stage: 'detect'; readonly slice?: { readonly current: number; readonly total: number }; readonly part?: 'scope' | 'shapes' | 'overlaps' | 'compare'; readonly pairs?: { readonly current: number; readonly total: number } }
  | { readonly stage: 'trim'; readonly round: number; readonly current: number; readonly total: number };

export type ProcessSteps<T> = Generator<ProcessProgress, T, void>;

/** 確定の手続きが呼ぶ計算。どれも渡された状態を変えない。 */
export interface ConsistencyPorts<S, Snapshot> {
  /** 編集案を当てた試しの状態を作る。 */
  readonly applyProposal: (current: S, proposal: EditProposal<Snapshot>) => S;

  /** 編集案の時刻の検査。 */
  readonly checkTime: (
    current: S,
    proposal: EditProposal<Snapshot>,
  ) => TimeCheckResult;

  /** 編集の制約の検査。違反を返し、無ければ空。 */
  readonly checkConstraints: (resultState: S) => readonly unknown[];

  /**
   * 確定する形にだけ行う検査（自己交差・長さ 0 の辺）。重なりを削れば消えることがあるので、解決を
   * 選ぶ前には行わない。先に拒否すると、利用者が解決を選べない。`trialState` は編集案を適用した
   * 直後の状態で、削ってから生じた違反だけを確認するために使う。
   */
  readonly checkBeforeCommit?: (finalState: S, trialState: S) => readonly unknown[];

  /**
   * 確定の後始末。`checkBeforeCommit` の前に呼び、確定する状態を直して返す。長くかかる所では
   * 区切る。
   */
  readonly settleBeforeCommit?: (current: S, finalState: S) => Generator<void, S, void>;

  /** 末端地物の重なりを調べる。 */
  readonly detectSpatial: (resultState: S) => SpatialCheckResult;
  /** 同じ検出を区切りながら走らせる口。純粋、無指定なら同期の検出を使う。 */
  readonly detectSpatialSteps?: (resultState: S) => ProcessSteps<SpatialCheckResult>;

  /**
   * 重なりを 1 つ削る。残す側と重なる所を、もう一方から除く。形が作れなければ `undefined`。
   *
   * `rows` は、同じ回に当てる全部の行（当てる順。この行も入る）。同じ地物を削る行が
   * 複数あるときに、残す側をまとめて見るのに使う。
   */
  readonly applyResolution: (
    state: S,
    conflict: Conflict,
    resolution: Resolution,
    rows?: readonly ResolutionRow[],
  ) => S | undefined;
  /** 同じ削りを、年ごとに区切りながら走らせる口。純粋、無指定なら同期の削りを使う。 */
  readonly applyResolutionSteps?: (
    state: S,
    conflict: Conflict,
    resolution: Resolution,
    rows?: readonly ResolutionRow[],
  ) => Generator<void, S | undefined, void>;

  /** 確定の前後の状態から、1 回で元に戻せるコマンドを作る。 */
  readonly makeCommand: (
    baseline: S,
    finalState: S,
    touched: readonly FeatureId[],
  ) => Command<S>;
}
