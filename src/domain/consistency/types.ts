// U13 — type-level contracts for the consistency-maintenance orchestration
// (FR-61 / FR-62 / FR-63 / FR-73 / FR-94 / FR-115).
//
// This module defines, as fixed type contracts (教訓5.33 / 5.34):
//   1. the value objects the process passes around (EditProposal, Conflict,
//      Resolution),
//   2. the discriminated `ProcessResult` (確定済み / 競合あり / 拒否) that makes
//      invalid process states unrepresentable (技術方針 2.1),
//   3. the *ports* (dependency interfaces) for U09 / U10 / U06 / U12. The
//      orchestrator depends only on these ports, never on the concrete
//      dependency modules, so the fixed call order and contract are pinned by
//      type and by both-side tests, and a real dependency can be adapted to the
//      port without the orchestrator reaching into its internals (spec §依存).
//
// The orchestrator is generic over the opaque domain-state root `S` (owned by
// U03 / U08), exactly like U12's command contract: U13 never inspects `S`, it
// only threads it through the ports and the produced command.

import type { FeatureId } from '../ids';
import type { GeoMultiPolygon } from '../geometry/types';
import type { TimePoint } from '../time/time-point';
import type { Command } from '../command/command';

// --- Edit proposal (FR-59: 完全状態の一体編集・部分確定禁止) -----------------

/**
 * An immutable edit proposal: the single, indivisible request to place one
 * feature's anchor into one complete target state. Even an attribute-only edit
 * carries the whole snapshot opaquely (FR-59); U13 never reads inside
 * `snapshot`, it only forwards it to U09 / U06 / U12 through the ports. A
 * proposal is the value the whole pipeline keys on (spec §編集案生成の一体性).
 *
 * `snapshot` is generic so the concrete unit (U03/U08 full-state) is injected
 * without U13 depending on its shape.
 */
export interface EditProposal<Snapshot> {
  /** The feature whose anchor is being added / edited. */
  readonly featureId: FeatureId;
  /** The anchor's time point on the axis (the start the edit confirms at). */
  readonly anchorTime: TimePoint;
  /** The complete target state for that anchor (opaque to U13). */
  readonly snapshot: Snapshot;
}

/** Build an edit proposal value (factory, never a bare literal — 教訓5.19). */
export function createEditProposal<Snapshot>(
  featureId: FeatureId,
  anchorTime: TimePoint,
  snapshot: Snapshot,
): EditProposal<Snapshot> {
  return { featureId, anchorTime, snapshot };
}

// --- Conflict (FR-62: 構造化競合リスト) --------------------------------------

/** The kinds of conflict U13 surfaces. Scope = terminal-vs-terminal overlap. */
export const CONFLICT_KIND = {
  /** Two terminal features overlap with positive area (末端重なり, FR-26). */
  TerminalOverlap: 'terminal-overlap',
} as const;

export type ConflictKind = (typeof CONFLICT_KIND)[keyof typeof CONFLICT_KIND];

/** 重なりが続く 1 つの期間。`until` の年からは重ならない（`null` は記録の終わりまで続く）。 */
export interface ConflictSpan {
  readonly from: TimePoint;
  readonly until: TimePoint | null;
}

/**
 * 重なりの時刻。`point` はその年だけを調べた検出（より新しい年を見ていないため、終わりは
 * 示さない）。`range` はより新しい年まで調べた検出で、途切れた場合は期間が複数になる。`from` は
 * 最初の期間の始まり。
 */
export type ConflictTime =
  | { readonly kind: 'point'; readonly at: TimePoint }
  | { readonly kind: 'range'; readonly from: TimePoint; readonly spans: readonly ConflictSpan[] };

/** One participant in a conflict: the feature id plus its display name. */
export interface ConflictParticipant {
  readonly featureId: FeatureId;
  /** Display name for the conflict-resolution modal (FR-62 表示名). */
  readonly displayName: string;
}

/**
 * One structured conflict location (FR-62). Carries the in-story time at which
 * the conflict holds, both terminal participants (id + display name), the
 * conflict kind, and the overlap geometry (for the minimap preview the UI
 * renders). The `id` is a stable key a {@link Resolution} targets.
 */
export interface Conflict {
  /** Stable identifier for matching a resolution to this conflict. */
  readonly id: string;
  readonly kind: ConflictKind;
  /** The in-story time (point or range) at which the conflict holds. */
  readonly time: ConflictTime;
  /**
   * 解決を掛ける年（古い順）。形の編集の検出だけが入れる。後の年にだけ重なる組は、押した年に片方が
   * 居ないので、押した年では削れない。無ければ確定の年に掛ける。同じ組が続く年は、どちらかの形が
   * 変わる年だけが入る（削った形は次の錨まで続く。ただし重なりの期間（`time` の `spans`）の終わりで止める）。
   */
  readonly slices?: readonly TimePoint[];
  /** The two terminal features that overlap. */
  readonly a: ConflictParticipant;
  readonly b: ConflictParticipant;
  /**
   * The overlap area (every piece — a single overlap may split, 教訓5.1). The
   * UI uses it for the preview; U13 keeps all pieces intact.
   */
  readonly overlap: GeoMultiPolygon;
  /**
   * どの年でも、重なりがすべて座標の目盛りより細い部分だけのもの（`spatial/overlap.ts` の
   * `OverlapPair.belowGrid`）。太い重なりと同様に確認して削る。重なりの解決で上限まで削っても残るのがこの
   * 行だけなら、確定を拒否しない（`orchestrator.ts`）。
   */
  readonly belowGrid?: true;
}

// --- Resolution (FR-63: 優先地物 + 差分ブーリアン調整) -----------------------

/**
 * A resolution policy for one conflict: keep `priorityFeatureId` intact and
 * subtract its overlap from `adjustFeatureId` (the side that gets trimmed via
 * U06 difference). Both ids must be the two participants of the targeted
 * conflict; the orchestrator validates that.
 */
export interface Resolution {
  /** The conflict this policy resolves (matches {@link Conflict.id}). */
  readonly conflictId: string;
  /** The feature kept whole. */
  readonly priorityFeatureId: FeatureId;
  /** The feature trimmed by difference against the priority feature. */
  readonly adjustFeatureId: FeatureId;
}

/**
 * 重なりの解決の 1 行: 重なりとその解決内容。確定の手続きは、今回の処理で適用するすべての行を適用順に並べて削り
 * 処理へ渡す（同じ地物を削る行をまとめて扱うため。{@link ConsistencyPorts.applyResolution}）。
 */
export interface ResolutionRow {
  readonly conflict: Conflict;
  readonly resolution: Resolution;
}

// --- Process result (判別共用体; spec §成果物) -------------------------------

export const PROCESS_STATUS = {
  Committed: 'committed',
  ConflictsPending: 'conflicts-pending',
  Rejected: 'rejected',
} as const;

/** Machine-readable rejection categories (教訓5.26: テスト可能な拒否種別). */
export const REJECTION_KIND = {
  /** U09 temporal-consistency validation failed. */
  TimeViolation: 'time-violation',
  /** An editing constraint (self-intersection / overlap / hierarchy / forbidden) failed. */
  ConstraintViolation: 'constraint-violation',
  /** The conflict-resolution loop did not converge within the limit. */
  ConvergenceFailure: 'convergence-failure',
  /** An unexpected internal inconsistency (dependency returned an impossible value). */
  Internal: 'internal-error',
} as const;

export type RejectionKind = (typeof REJECTION_KIND)[keyof typeof REJECTION_KIND];

/** Opaque time-rejection reason forwarded from U09 for the message mapping. */
export type TimeRejectionReason = unknown;

/**
 * `committed`: the edit + every resolution were applied as ONE indivisible undo
 * unit (FR-73 / FR-94). Carries the next state and the single command that was
 * (or is to be) recorded by U12, so the caller records exactly one history
 * entry.
 */
export interface CommittedResult<S> {
  readonly status: typeof PROCESS_STATUS.Committed;
  readonly state: S;
  /** The single composite command — one undo unit (受け入れ基準4). */
  readonly command: Command<S>;
}

/**
 * `conflicts-pending`: confirmation is paused. Carries the FULL list of current
 * conflicts (resolved + unresolved) so the UI modal can drive (FR-62), plus the
 * subset still missing a policy. `unresolved.length > 0` ⇒ not committable
 * (教訓5.18: emptiness decided by length, not by a falsy short-circuit).
 *
 * Also carries `trialState`: the INTERMEDIATE result state these conflicts were
 * detected against — the proposal applied to the baseline on the first round, and
 * the difference-adjusted (trimmed) state on each re-conflict round. The UI's
 * conflict-preview minimap resolves each participant's shape FROM this trial root
 * (not the committed/original root), so after a resolution round the preview
 * reflects the current trial geometry rather than the stale pre-resolution shapes
 * (single truth source, 教訓5.6 / 5.29 — the same state the detector saw). Generic
 * over the opaque state `S`; defaulted to `unknown` so consumers that ignore it
 * (the snapshot-agnostic modal/hook) need no type argument.
 */
export interface ConflictsPendingResult<S = unknown> {
  readonly status: typeof PROCESS_STATUS.ConflictsPending;
  /** Every conflict detected at this step (片落としなし, FR-62 / 教訓5.1). */
  readonly conflicts: readonly Conflict[];
  /** The ids of conflicts that still have no resolution policy. */
  readonly unresolvedConflictIds: readonly string[];
  /**
   * The intermediate trial state the conflicts were detected against (proposal
   * applied + any difference adjustments). The UI reads participant geometry from
   * here so the preview tracks the current trial, never the committed root.
   */
  readonly trialState: S;
}

/**
 * `rejected`: confirmation refused. Carries a machine-readable `kind` AND a
 * Japanese user-facing `message` (教訓5.26), plus optional structured detail.
 */
export interface RejectedResult {
  readonly status: typeof PROCESS_STATUS.Rejected;
  readonly kind: RejectionKind;
  readonly message: string;
  /** Optional machine-readable detail (e.g. the U09 reason, constraint info). */
  readonly detail?: unknown;
}

export const UNTRIMMABLE_CONFLICT_KIND = 'untrimmable-conflict';

/**
 * 残す側を選んだ重なりで、もう一方を削った形が作れなかった（多くは、削る側が全部覆われて何も残らない）ときの
 * {@link RejectedResult.detail}。画面で、削れない地物の名前を表示するのに使う（B130）。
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

/** The discriminated process result (spec §成果物). */
export type ProcessResult<S> =
  | CommittedResult<S>
  | ConflictsPendingResult<S>
  | RejectedResult;

// --- Dependency ports (the fixed contracts U13 calls) -----------------------

/** U09 result: a pass, or a temporal rejection carrying a reason. */
export type TimeCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: TimeRejectionReason };

/**
 * U10 detection result for one spatial-overlap scan over the result state. The
 * orchestrator treats an empty array as "no conflict" (教訓5.18). Each entry is
 * a structured {@link Conflict}. The port is responsible for restricting the
 * scan to TERMINAL features only (FR-26 / FR-27 / 教訓5.25); U13 fixes that
 * contract by type (it never passes aggregates) and by test.
 */
export type SpatialCheckResult = readonly Conflict[];

/** 現在の計算の段。件数はその段で実際に数えられる単位だけを持つ（全体の進捗率ではない）。 */
export type ProcessProgress =
  | { readonly stage: 'prepare' | 'time' | 'constraints' | 'final-check' | 'command' }
  | { readonly stage: 'detect'; readonly slice?: { readonly current: number; readonly total: number }; readonly part?: 'scope' | 'shapes' | 'overlaps' | 'compare'; readonly pairs?: { readonly current: number; readonly total: number } }
  | { readonly stage: 'trim'; readonly round: number; readonly current: number; readonly total: number };

export type ProcessSteps<T> = Generator<ProcessProgress, T, void>;

/**
 * The ports the orchestrator depends on. Generic over the domain state `S` and
 * the opaque anchor `Snapshot`. Each method is pure (教訓5.22: no shared-state
 * mutation before commit).
 */
export interface ConsistencyPorts<S, Snapshot> {
  /**
   * Build the candidate result state by applying `proposal` to `current`
   * WITHOUT recording history — the trial state the later steps validate
   * against. Pure: returns a new state, never mutates `current` (教訓5.22).
   * Also used to apply U06 difference adjustments before re-detection (the
   * orchestrator passes adjusted proposals back through the same port so the
   * pipeline has one application path).
   */
  readonly applyProposal: (current: S, proposal: EditProposal<Snapshot>) => S;

  /** U09 — validate the proposal's anchor temporal consistency (step 2). */
  readonly checkTime: (
    current: S,
    proposal: EditProposal<Snapshot>,
  ) => TimeCheckResult;

  /**
   * Editing-constraint re-validation (self-intersection / whole-overlap /
   * hierarchy break / forbidden) over the candidate result state (教訓5.26).
   * Returns the violations (empty ⇒ ok). Run inside the pipeline regardless of
   * UI gating. May be the same service the UI uses (单一真实源).
   */
  readonly checkConstraints: (resultState: S) => readonly unknown[];

  /**
   * 重なりの解決で消えるかもしれない制約（自己交差・長さ 0 の辺）。**確定する形**にだけ掛ける。
   * 重なりが検出されなければ確定の前に、重なりがあれば解決のあとの形に適用する（所有者の決定、
   * B127）。競合解決パネルの前では止めない。解決で交差が消える形までパネルの前で拒否すると、
   * 利用者は解決を選べない。第 2 引数は今回の試行で提案を適用した直後のルート状態で、解決で新たに
   * 生じた問題だけを見る呼び出し元が使う。違反があれば拒否し、記録しない。空または未指定なら通す。
   */
  readonly checkBeforeCommit?: (finalState: S, trialState: S) => readonly unknown[];

  /**
   * 確定時の後処理。`checkBeforeCommit` の前に、確定前のルート状態 `current` と確定する状態を受け取り、後処理を
   * 済ませた状態を返す（確定する状態・命令・結果はどれもこの後処理後の状態になる）。未指定なら何もしない。
   * 純粋関数である。長くなる所では区切る。
   */
  readonly settleBeforeCommit?: (current: S, finalState: S) => Generator<void, S, void>;

  /** U10 — detect terminal-vs-terminal spatial overlaps over the result state (step 3). */
  readonly detectSpatial: (resultState: S) => SpatialCheckResult;
  /** 同じ検出を区切りながら走らせる口。純粋、無指定なら同期の検出を使う。 */
  readonly detectSpatialSteps?: (resultState: S) => ProcessSteps<SpatialCheckResult>;

  /**
   * U06 — apply one resolution: subtract the priority feature's overlap from the
   * adjust feature, writing the adjusted (possibly multi-piece, 教訓5.1) shape
   * back into the state. Returns the new state, or `undefined` when the boolean
   * op was rejected (degenerate input) so the orchestrator can refuse rather
   * than commit a broken shape. Pure.
   *
   * `rows` は同じ回に当てる全部の行（当てる順。この行も入る）。同じ地物を削る行が複数あるとき、残す側の地物を
   * 合わせて見るのに使う。渡さなければ、この行だけを見る。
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

  /**
   * U12 — wrap the net change (current → finalState) as ONE indivisible command
   * (single undo unit, FR-73 / FR-94). The orchestrator hands the baseline and
   * final state plus the touched feature ids; the port returns a composite
   * command the caller records once.
   */
  readonly makeCommand: (
    baseline: S,
    finalState: S,
    touched: readonly FeatureId[],
  ) => Command<S>;
}
