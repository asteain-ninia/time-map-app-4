// U28 — the 所属変更 (reparent / affiliation-change) interaction hook (FR-46〜FR-49 /
// FR-94, 教訓 5.2 / 5.7 / 5.11 / 5.22 / 5.26).
//
// UI layer: holds the TRANSIENT reparent state (the chosen target leaf + the chosen
// new parent) and DRIVES the whole interaction by delegating every decision to the
// pure U28 domain logic — start → pick target → pick parent → confirm
// (= buildAffiliationProposal → U13). It never re-implements hierarchy / cycle /
// existence-period rules and never mutates shared domain state before confirm
// (教訓 5.22 確定までの非破壊).
//
// This hook is exactly the消費する ui コンシューマ the integration lens flagged as
// MISSING for 所属変更: src/domain/affiliation (allowedParentCandidates /
// buildAffiliationProposal / decision + command units) was fully unit-tested but
// UNREACHABLE — no UI subscribed to or drove it, so the 所属変更 toolbar button armed
// yet did nothing (bughunt3: reparent-dead-button; 教訓 5.7「ロジック側に関数があっても
// UI からの呼び出しがなければ機能しない」). Every completion trigger (confirm) is wired
// here to real logic, and the SINGLE `reset` 契約 runs on every exit path (cancel /
// commit / tool switch / mode switch / Escape) so the transient selection never leaks
// (教訓 5.2).

import { useCallback, useMemo, useRef, useState } from 'react';

import {
  PROCESS_STATUS,
  type EditProposal,
  type ProcessResult,
  type CommittedResult,
} from '../../domain/consistency/index';
import { buildForest } from '../../domain/hierarchy/forest';
import { displayedFeatures } from '../../domain/hierarchy/sole-direct-domain';
import type { FeatureId } from '../../domain/ids';
import { createIdGeneratorState, type IdReservation } from '../../domain/id-generator';
import { timePointKey } from '../../domain/anchor-id';
import {
  AFFILIATION_STATUS,
  buildAffiliationProposalForTargets,
  featuresWithDestination,
  gainingParentId,
  isLegalNewParent,
  parentExisting,
  parentNone,
  planMovedTargets,
  type AffiliationProposal,
  type AffiliationRejected,
  type MovedTargetPlan,
  type ParentDecision,
  PARENT_DECISION,
} from '../../domain/affiliation/index';
import type { CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import {
  toAffiliationEditProposal,
  type AffiliationSnapshot,
} from '../../domain/editing/apply-affiliation-proposal';

import { REPARENT_STRINGS } from './strings';
import {
  PREVIEW_NEEDS_OVERLAP_RESOLUTION,
  structuralKey,
  type PreviewNeedsOverlapResolution,
  type ReparentCommitOptions,
} from './preview-decision';

import type {
  ResolveFeatures,
  ResolveRecordedFeatures,
  ResolveAnchorTime,
  ResolveVertexStore,
} from '../shell/tool-ports';
import { useCarriedWithTargets } from '../shell/useCarriedWithTargets';

// --- Layer-crossing ports (the contracts; 教訓 5.33 / 5.34) ------------------

/**
 * プロジェクトの **全部の年** に存在する id（地物・頂点・輪）を取得する関数。`resolveFeatures` は
 * 確定する年のデータのみを返すため、別の年にだけ存在する地物の id は分からない。新しく作る上位領域の id
 * がそれと重複すると、確定処理でその地物の記録が置き換えられていた（B209）。
 */
export type ResolveReservedIds = () => IdReservation;

/** The U13 process-start adapter the host injects (createLiveAffiliationBinding). */
export type StartAffiliationProcess<S> = (
  proposal: EditProposal<AffiliationSnapshot>,
) => ProcessResult<S>;

export interface ReparentPreviewTrial<S> {
  readonly proposal: EditProposal<AffiliationSnapshot>;
  readonly result: CommittedResult<S>;
}
export interface UseReparentToolOptions<S> {
  readonly resolveFeatures: ResolveFeatures;
  /**
   * その時点の記録に含まれる地物。これを渡すと、その年に存在しない集約地物を移動先（新しく作る上位領域の配置先も
   * 含む）に選んだ確定処理が通る。渡さないホスト（単体テスト用の環境）では、移動先はその年に存在する地物だけになる。
   */
  readonly resolveRecordedFeatures?: ResolveRecordedFeatures | undefined;
  readonly anchorTime: ResolveAnchorTime;
  /**
   * `resolveFeatures` / `resolveRecordedFeatures` の戻り値が変わりうるときに変わる値（いま見ている時刻と確定済みの
   * 記録）。どちらも関数なので同一性では変化が伝わらない。対象を選んだまま年を動かす、または取り消すと、対象と行き
   * 先をその年の記録で取り直すため、これを依存配列に入れる（合体の `useMergeTool` と同じ。B235）。
   */
  readonly liveRevision?: unknown;
  /** Live-lookup of the vertices at the anchor time → 直轄領の形と形状の検査に使う (基準 5). */
  readonly resolveStore: ResolveVertexStore;
  /** プロジェクトの全部の年の id → 新しく作る上位領域・直轄領の採番で避ける（B209）。 */
  readonly resolveReservedIds: ResolveReservedIds;
  readonly startProcess: StartAffiliationProcess<S>;
  /** ルートが同じ参照で、時刻が同じ粒度・年月日のときだけ、試行コマンド実行後に使うための読み取り関数。 */
  readonly readPreviewRoot?: (() => S) | undefined;
  /** 確定を局面ごと断るなら真を返す（読み込みの間。理由は呼ばれた側が状態行へ出す）。 */
  readonly refuseCommit?: () => boolean;
  /** Host commit handler (教訓 5.11): swap state + re-resolve selection to the target. */
  readonly onCommitted?: (
    result: ProcessResult<S>,
    snapshot: AffiliationSnapshot,
    source: ReparentTargetSource,
  ) => void;
  /**
   * 記録する前に確認が要るなら、確認を表示して真を返す（B655）。真なら対象と行き先を選んだまま確定を押す前へ
   * 戻り、答えが確定なら `commit` を実行する。
   */
  readonly askBeforeCommit?: (result: ProcessResult<S>, commit: () => void) => boolean;
  /**
   * Host conflict handler (FR-62): open the conflict-resolution flow. `resume` は、重なりの解決を
   * やめたときに宿主が呼ぶ口（B491）。対象と行き先を選んだまま、確定を押す前へ戻る。
   */
  readonly onConflicts?: (
    result: ProcessResult<S>,
    proposal: EditProposal<AffiliationSnapshot>,
    source: ReparentTargetSource,
    resume: () => void,
  ) => void;
  /**
   * Run the host's EXPLICIT-CANCEL contract (Escape / キャンセルボタン) — the composition
   * root releases `activeTool` here, exactly as knife / drill / ring-edit do (W3-AB).
   * Without it the toolbar button stayed `aria-pressed=true` while the session was
   * disarmed, so pressing the SAME button again ran the store's press-toggle
   * (tool → null) and「何も起きない」= a dead button until another tool was visited.
   * NOT called on `resetForSwitch` (tool/mode switch already cleared) nor on
   * `clearSelection` (which keeps the session and only returns to pick-target).
   */
  readonly onCancelled?: (() => void) | undefined;
}

// --- The transient flow state (discriminated; 技術方針 2.1) -------------------

export const REPARENT_FLOW = {
  /** Not armed — no reparent session. */
  Idle: 'idle',
  /** Armed and waiting for the target feature pick (the first click). */
  PickTarget: 'pick-target',
  /** Target chosen; waiting for the new parent pick (the second click). */
  PickParent: 'pick-parent',
  /** A confirm paused on conflicts (the modal owns the next step, FR-62). */
  ConflictPaused: 'conflict-paused',
  /** A confirm was rejected (the domain refused — show why, 教訓 5.12). */
  Rejected: 'rejected',
} as const;

/**
 * 対象の集合をどこから受け取ったか（増分 7 の中身 2b）。
 *
 * - `map`   … 地図をクリックして 1 件ずつ掴んだ（従来の手順）。
 * - `marked` … 一覧で印を付けた集合をそのまま引き継いだ（V8 の「3 件をまとめて」）。
 * - `property` … 右の欄の上位領域の欄から、その地物 1 件だけを対象にした（B385）。
 * - `contextMenu` … 右クリックの単体の所属変更で、その地物1件だけを対象にした（B1119）。
 *   右の欄と右クリックは一覧の印とは無関係で、印は外さず、確定しても印は残る。
 *
 * **どちらでも確定の経路は 1 本**（{@link buildAffiliationProposalForTargets}）だが、
 * 対象を離す Escape の意味が違う ―― 印から来た対象は道具が掴んだものではないので、
 * 道具側では外さない（外すのは一覧の印を消したとき）。
 */
export const REPARENT_TARGET_SOURCE = {
  Map: 'map',
  Marked: 'marked',
  Property: 'property',
  ContextMenu: 'contextMenu',
} as const;

export type ReparentTargetSource =
  (typeof REPARENT_TARGET_SOURCE)[keyof typeof REPARENT_TARGET_SOURCE];

export type ReparentFlow = (typeof REPARENT_FLOW)[keyof typeof REPARENT_FLOW];

/**
 * 重なりで止まった所属変更に渡された、ダイアログの選択（B491）。重なりの解決をやめて確定を押す前へ戻った後、もう一度
 * ダイアログを開いたら入れ直す。
 */
export interface ReparentCarriedChoice {
  readonly decision: ParentDecision;
  readonly directDomainNameOverride?: string | undefined;
  readonly carryAcrossAbsence?: CarryAcrossAbsence | undefined;
}

export interface UseReparentToolState {
  readonly flow: ReparentFlow;
  /**
   * 所属を変える地物（複数。増分 7 の中身 2b）。空なら手順 1 の頭に居る。
   *
   * 旧版は 1 件しか持てず、**3 件をマークしても確定できずに止まっていた**（設計書 §O の
   * GPT V8）。ドメインには {@link buildAffiliationProposalForTargets} が実在するので、
   * 受け口をここで広げて素通しする。
   */
  readonly targetIds: readonly FeatureId[];
  /** 対象をどこから受け取ったか（地図で掴んだ／一覧の印を引き継いだ）。 */
  readonly targetSource: ReparentTargetSource;
  /**
   * 選んだ地物のうち、移す地物（選んだ地物そのもの。存在しないものと、一緒に選んだ地物の下にあるものは
   * 外す）。予告文と「外した件数と理由」はここから作る。
   */
  readonly plan: MovedTargetPlan;
  /** 先頭の対象（1 件のときの従来の読み方。0 件なら null）。 */
  readonly targetId: FeatureId | null;
  /** The chosen new parent feature (null until picked, or while it does not exist in the shown year). */
  readonly newParentId: FeatureId | null;
  /** The per-state Japanese guide (FR-92). */
  readonly guide: string;
  /** A rejection / info message kept until a meaningful event (教訓 5.12). null = none. */
  readonly message: string | null;
  /** Whether confirm is allowed (a target + a legal new parent are chosen). */
  readonly canConfirm: boolean;
  /**
   * Whether 最上位化 (detach / make-top-level, `parentNone`) is allowed: a target is
   * picked. The new-parent guard does NOT apply — detaching only needs a target
   * (FR-46 独立 / FR-47 解体 の構成要素). 単一フロー上の別決定 (parentNone) なので
   * existing-parent の canConfirm とは独立 (教訓 5.26).
   */
  readonly canConfirmNone: boolean;
  /** 持ち越しているダイアログの選択（B491）。止まったときの対象が 1 つも残っていなければ null。 */
  readonly carriedChoice: ReparentCarriedChoice | null;
}

export interface UseReparentToolActions<S> {
  /** Arm the tool (idempotent; clears any stale transient, 教訓 5.2). */
  readonly start: () => void;
  /**
   * 対象の集合を外部から入れ替える（一覧の印・素性欄の親欄・右クリックの入口）。空配列を渡すと手順
   * 1 の先頭へ戻る。**選択中の上位領域は保持する**（対象が増減しても「どこへ移すか」の選択は
   * 変わらないため）。
   */
  readonly setTargets: (
    featureIds: readonly FeatureId[],
    source?: ReparentTargetSource,
  ) => void;
  /** Discard the session on a tool / mode switch (the single reset 契約, 教訓 5.2). */
  readonly resetForSwitch: () => void;
  /** A map click resolved to `featureId`: pick target, then pick parent (toggles off). */
  readonly pick: (featureId: FeatureId) => void;
  /** 次の {@link pick} が移す地物を選ぶか（偽なら新しい上位領域を選ぶ）。 */
  readonly picksTargetNext: boolean;
  /** Drop the current target + parent (stay armed at PickTarget). */
  readonly clearSelection: () => void;
  /**
   * **Esc の階段 1 段目**（設計書 §D.4 / 増分 5 の手直し B1）: 選びかけの「新しい上位
   * 領域」だけを外し、**所属を変える地物（対象）は掴んだまま**手順 2 の頭へ戻る。
   *
   * 所属変更には打った点の列が無いので、「下書き」に当たるのがこの選びかけである
   * ―― 相手を選び間違えたときに、対象ごと選び直しにならない。
   */
  readonly clearNewParent: () => void;
  /** Cancel the session (Escape / cancel button) → idle transient cleared. */
  readonly cancel: () => void;
  /** Build the affiliation proposal and drive U13 (the COMPLETE trigger, 教訓 5.7). */
  readonly confirm: () => void;
  /**
   * Build a `parentNone` (最上位化 / detach) proposal and drive U13 — the make-top-level
   * COMPLETE trigger (教訓 5.7). Mirrors {@link confirm} but with the `parentNone`
   * decision and NO new-parent guard (detaching only needs a target). This is the UI
   * entry point the domain `parentNone` variant had no consumer for (bughunt wiring gap).
   */
  readonly confirmNone: () => void;
  /**
   * **3 択のどれでも確定する 1 本**（増分 7 の中身 1）。`existing` / `create` /
   * `none` を同じ経路へ流す ―― {@link confirm} と {@link confirmNone} はこの糖衣である。
   *
   * `directDomainNameOverride` は分け残し（直轄領）の名前の上書き（G-4 / FR-37 must）。
   * 空文字・未指定なら既定名称「<元名> 直轄領」を使う。
   */
  /**
   * 確定できたら `true`、断られたら `false`（反証 2-12）。断られたときに板を閉じると
   * **入力した名前も選んだ行き先も消える**ので、呼び出し側はこの値で「板を畳むか」を
   * 決める。
   */
  readonly confirmWith: (
    decision: ParentDecision,
    options?: ReparentCommitOptions,
  ) => boolean;
  /**
   * 確定を試す。確定まで進めば提案と結果を、重なりの解決で止まれば {@link PREVIEW_NEEDS_OVERLAP_RESOLUTION} を、
   * 断られる・試せないなら null を返す。
   */
  readonly previewTrialWith: (
    decision: ParentDecision,
    options?: ReparentCommitOptions,
  ) => ReparentPreviewTrial<S> | PreviewNeedsOverlapResolution | null;
  readonly discardPreview: () => void;
}

export type UseReparentTool<S> = UseReparentToolState & UseReparentToolActions<S>;

/** 対象が 0 件のときの共有の空配列（同一性を保って再レンダーを増やさない）。 */
const EMPTY_TARGETS: readonly FeatureId[] = [];

/** Map a domain {@link AffiliationRejected} to its user-facing message (教訓 5.12). */
function rejectionMessage(rejection: AffiliationRejected): string {
  return rejection.message;
}

export function useReparentTool<S>(options: UseReparentToolOptions<S>): UseReparentTool<S> {
  const { resolveFeatures, resolveReservedIds, anchorTime, startProcess, refuseCommit } = options;
  const resolveStore = options.resolveStore;
  const readPreviewRoot = options.readPreviewRoot;
  const resolveRecordedFeatures = options.resolveRecordedFeatures;
  const liveRevision = options.liveRevision;
  const onCommitted = options.onCommitted;
  const askBeforeCommit = options.askBeforeCommit;
  const onConflicts = options.onConflicts;
  const onCancelled = options.onCancelled;

  const previewTrial = useRef<{
    root: S;
    time: ReturnType<ResolveAnchorTime>;
    key: string;
    structuralKey: string;
    mintTime: number;
    proposal: EditProposal<AffiliationSnapshot>;
    result: CommittedResult<S>;
  } | null>(null);
  // 同じ対象の同じ押下を二度実行しない（再描画で対象が空になる前も）。
  const consumedTargets = useRef<readonly FeatureId[] | null>(null);
  const [flow, setFlow] = useState<ReparentFlow>(REPARENT_FLOW.Idle);
  const [targetIds, setTargetIds] = useState<readonly FeatureId[]>(EMPTY_TARGETS);
  const [targetSource, setTargetSource] = useState<ReparentTargetSource>(
    REPARENT_TARGET_SOURCE.Map,
  );
  const [pickedParentId, setPickedParentId] = useState<FeatureId | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [carriedChoice, setCarriedChoice] = useCarriedWithTargets<ReparentCarriedChoice>(targetIds);
  const targetId = targetIds[0] ?? null;
  // 選んだ行き先がいまの年に存在しなければ、まだ選んでいないのと同じに扱う（存在する年へ戻れば戻る）。下位領域が
  // 存在しないだけの集約地物は、その年の記録にあるので行き先にできる。
  const newParentId = useMemo(() => {
    if (pickedParentId === null) return null;
    const here = [...resolveFeatures(), ...(resolveRecordedFeatures?.() ?? [])];
    return here.some((f) => f.id === pickedParentId) ? pickedParentId : null;
  }, [pickedParentId, resolveFeatures, resolveRecordedFeatures, liveRevision]);

  const reset = useCallback((next: ReparentFlow): void => {
    previewTrial.current = null;
    setFlow(next);
    setTargetIds(EMPTY_TARGETS);
    setTargetSource(REPARENT_TARGET_SOURCE.Map);
    setPickedParentId(null);
    setMessage(null);
  }, []);

  const start = useCallback((): void => {
    reset(REPARENT_FLOW.PickTarget);
  }, [reset]);

  const resetForSwitch = useCallback((): void => {
    reset(REPARENT_FLOW.Idle);
  }, [reset]);

  // W3-AB: an EXPLICIT cancel also leaves the tool (the host releases `activeTool`), so the
  // toolbar's pressed state and the session's armed state stay ONE truth and the next press
  // of the SAME button re-arms (教訓 5.2 全経路で破棄 + 単一の真実源). Same規約 as knife /
  // drill / ring-edit / merge; `resetForSwitch` deliberately does NOT run it.
  const cancel = useCallback((): void => {
    reset(REPARENT_FLOW.Idle);
    onCancelled?.();
  }, [reset, onCancelled]);

  const clearSelection = useCallback((): void => {
    setTargetIds(EMPTY_TARGETS);
    setTargetSource(REPARENT_TARGET_SOURCE.Map);
    setPickedParentId(null);
    setMessage(null);
    setFlow((f) => (f === REPARENT_FLOW.Idle ? f : REPARENT_FLOW.PickTarget));
  }, []);

  /**
   * 対象の集合を外から入れ替える（一覧の印・素性欄の親欄・右クリック）。
   *
   * **選びかけの上位領域は保つ** ―― 対象が 1 件増えても「どこへ移すか」の答えは
   * 変わらないので、そこまで捨てると印を 1 つ足すたびに選び直しになる。
   */
  const setTargets = useCallback(
    (featureIds: readonly FeatureId[], source: ReparentTargetSource = REPARENT_TARGET_SOURCE.Map): void => {
      const next = [...new Set(featureIds)];
      setTargetIds(next.length === 0 ? EMPTY_TARGETS : next);
      setTargetSource(source);
      setMessage(null);
      setFlow((f) =>
        f === REPARENT_FLOW.Idle
          ? f
          : next.length === 0
            ? REPARENT_FLOW.PickTarget
            : REPARENT_FLOW.PickParent,
      );
    },
    [],
  );

  // **Esc の階段 1 段目**（増分 5 の手直し B1）。選びかけの上位領域だけを外す。断りや
  // 競合の途中でも意味があるので flow は PickParent へ戻す（対象は掴んだままなので、
  // 次にやることは「新しい上位領域を選ぶ」である）。
  const clearNewParent = useCallback((): void => {
    setPickedParentId(null);
    setMessage(null);
    setFlow((f) => (f === REPARENT_FLOW.Idle ? f : REPARENT_FLOW.PickParent));
  }, []);

  // A map click. While idle, ignore. The FIRST pick chooses the target; the SECOND
  // chooses the new parent (clicking the same target again toggles it back to the
  // pick-target phase, 教訓 5.12). Re-picking a parent replaces the prior choice.
  const startsOver = flow === REPARENT_FLOW.Rejected || flow === REPARENT_FLOW.ConflictPaused;
  const picksTargetNext = startsOver || targetIds.length === 0;
  const pick = useCallback((featureId: FeatureId): void => {
    setFlow((f) => {
      if (f === REPARENT_FLOW.Idle) return f;
      // After a rejection / paused-conflict the transient still holds the FAILED target +
      // new parent. The user's NEXT click is a fresh start, not a continuation: without
      // resetting, that click would be (mis)read as a new-parent pick against the stale
      // target (or toggle the stale target off). Drop the stale selection and treat this
      // click as a fresh TARGET pick (教訓 5.12 — a meaningful event clears the failure).
      if (f === REPARENT_FLOW.Rejected || f === REPARENT_FLOW.ConflictPaused) {
        setMessage(null);
        setTargetIds([featureId]);
        setTargetSource(REPARENT_TARGET_SOURCE.Map);
        setPickedParentId(null);
        return REPARENT_FLOW.PickParent;
      }
      if (targetIds.length === 0) {
        setMessage(null);
        setTargetIds([featureId]);
        setTargetSource(REPARENT_TARGET_SOURCE.Map);
        return REPARENT_FLOW.PickParent;
      }
      if (targetIds.includes(featureId)) {
        // **N-12**（増分 7 の中身 10）: 旧版はここで **黙って対象を外して**いた ――
        // 同じ地物を 2 回押すのは「もう 1 度確かめた」であることが多く、外れたことに
        // 気づかないまま次のクリックが「新しい対象」として読まれていた。
        //
        // **もう外さない。** 対象はそのままにして「同じ地物です」と言う。外す手は
        // ［選択を解除］と Escape（Esc の階段の 2 段目）に既にある ―― 取り返しの
        // つく操作の入口を 3 つ持つ必要は無く、黙って消える経路だけを塞ぐ。
        setMessage(REPARENT_STRINGS.samePickNotice);
        return f;
      }
      setMessage(null);
      setPickedParentId(featureId);
      return REPARENT_FLOW.PickParent;
    });
  }, [targetIds]);

  /**
   * 選んだ地物のうち、移動対象となる地物（確定の提案と同じ `planMovedTargets`）。行き先はダイアログで
   * 決まるため、すでに行き先に属しているかはここでは確認しない。**確定の直前にもう 1 度再計算する**ので、
   * ここは画面に表示する予告用の値である（教訓 5.6: 判断は結果状態で）。地図に出ない直轄領は、存在しない地物と
   * 同じく外す。
   */
  const plan = useMemo(
    () => planMovedTargets(displayedFeatures(resolveFeatures()), targetIds, null),
    [resolveFeatures, targetIds, liveRevision],
  );

  // The legality verdict over the LIVE features at the anchor time (教訓 5.26: the SAME
  // single predicate buildAffiliationProposal re-runs at confirm). Drives canConfirm so
  // the button is honest about whether a confirm would be accepted (target + legal new
  // parent: not self, not a descendant cycle, existence periods compatible).
  const canConfirm = useMemo(() => {
    if (flow === REPARENT_FLOW.Idle) return false;
    if (targetIds.length === 0 || newParentId === null) return false;
    const forest = buildForest(resolveFeatures());
    // 確定の提案と同じ処理を通した、移動対象の地物ごとに確認する（教訓 5.26）。すでに行き先の直下にあるものは
    // 移動しない。
    const { movedIds } = planMovedTargets(resolveFeatures(), plan.movedIds, parentExisting(newParentId));
    return movedIds.length > 0 && movedIds.every((id) => isLegalNewParent(forest, id, newParentId).ok);
    // resolveFeatures reads live; targetIds/newParentId are the reactive drivers. flow
    // is included so a post-commit re-arm recomputes.
  }, [flow, targetIds, plan, newParentId, resolveFeatures, liveRevision]);

  // 最上位化 (detach) only needs a target — `parentNone` carries no new-parent legality
  // (循環/存在期間 are vacuous when the parent reference is removed, 教訓 5.26). Honest
  // about whether a confirmNone would be accepted.
  const canConfirmNone = useMemo(
    () => flow !== REPARENT_FLOW.Idle && targetIds.length > 0,
    [flow, targetIds],
  );

  // Shared build → drive helper (single confirm path, 教訓 5.7). Builds the proposal for
  // `decision`, threading the LIVE vertexStore so buildAffiliationProposal's post-reparent
  // 形状=和 check (checkAggregateShapes via validateHierarchy) runs (基準 5 /
  // FR-35) — omitted previously, so the shape check was silently skipped on every
  // reparent (bughunt). idState is a fresh generator; the proposal avoids the ids of the live
  // features AND, through `reservedIds`, every id anywhere in the project's histories — the
  // live features are only the cut at the anchor time, so a feature that exists in another
  // year would otherwise be invisible to the minting (B209).
  //
  // **複数対象は `buildAffiliationProposalForTargets` の 1 呼び出しで確定する**（増分 7 の
  // 中身 2b）。1 件ずつ回すと「3 件ぶんの新しい上位領域」が 3 つ生まれ、取り消しも 3 手に
  // なる ―― ドメインの `create` は **新規集約を 1 度だけ生成**して全対象を再親付けする
  // 契約なので、まとめて渡すことがそのまま「1 つの取り消し単位」になる。
  const prepareProposal = useCallback((
    targets: readonly FeatureId[],
    decision: ParentDecision,
    commitOptions?: ReparentCommitOptions,
    mintTime: number = Date.now(),
  ): EditProposal<AffiliationSnapshot> | string => {
      const features = resolveFeatures();
      const at = anchorTime();
      // **確定の直前にもう 1 度洗い直す**（増分 7 の中身 2b）。印を付けてから年を動かす・
      // 別の編集で消える、が起こりうるので、押した瞬間の実物で決める（教訓 5.6）。
      const fresh = planMovedTargets(displayedFeatures(features), targets, null);
      if (fresh.movedIds.length === 0) {
        return REPARENT_STRINGS.noTargetsLeft;
      }
      const override = commitOptions?.directDomainNameOverride;
      // 行き先がその年に存在しない集約地物なら、提案の処理が参照する地物に、その行き先とそれより上位の存在しない
      // 集約地物を加える（押す前の予告と同じ処理。`affiliation/candidates.ts` の注記）。移動対象の選定は、その
      // 年に存在する地物だけで行う。
      const recorded = resolveRecordedFeatures?.();
      const proposalFeatures =
        recorded === undefined ? features : featuresWithDestination(features, recorded, gainingParentId(decision));
      const result = buildAffiliationProposalForTargets(proposalFeatures, fresh.movedIds, decision, {
        idState: createIdGeneratorState(),
        now: () => mintTime,
        reservedIds: resolveReservedIds(),
        vertexStore: resolveStore(),
        ...(override !== undefined && override !== '' ? { directDomainNameOverride: override } : {}),
        ...(commitOptions?.carryAcrossAbsence === undefined
          ? {}
          : { carryAcrossAbsence: commitOptions.carryAcrossAbsence }),
      });
      if (result.status === AFFILIATION_STATUS.Rejected) {
        return rejectionMessage(result);
      }

      const proposal: AffiliationProposal = result.proposal;
      return toAffiliationEditProposal(proposal, at);
  }, [resolveFeatures, anchorTime, resolveRecordedFeatures, resolveReservedIds, resolveStore]);

  const driveProposal = useCallback((
      targets: readonly FeatureId[],
      source: ReparentTargetSource,
      decision: ParentDecision,
      commitOptions?: ReparentCommitOptions,
    ): boolean => {
      if (refuseCommit?.() === true || consumedTargets.current === targets) return false;
      // 根・時刻・構造上の決定が変わったら試行結果を採用しない。名前・種別だけが変わったときは
      // 新しい値で再生成する。同じ入力なら以前に試行した命令をそのまま再利用できる。
      const trial = previewTrial.current;
      const valid = trial !== null && readPreviewRoot !== undefined &&
        trial.root === readPreviewRoot() && timePointKey(trial.time) === timePointKey(anchorTime()) &&
        trial.structuralKey === JSON.stringify([targets,structuralKey(decision,commitOptions)]);
      if (trial !== null && !valid) {
        setMessage(REPARENT_STRINGS.previewRecordsStale);
        return false;
      }
      const exact = valid && trial.key === JSON.stringify([targets,decision,commitOptions ?? {}]);
      previewTrial.current = null;
      const editProposal = exact ? trial.proposal
        : prepareProposal(targets, decision, commitOptions, valid ? trial.mintTime : undefined);
      if (typeof editProposal === 'string') {
        setMessage(editProposal);
        setFlow(REPARENT_FLOW.Rejected);
        return false;
      }
      const processResult = exact ? trial.result : startProcess(editProposal);
      const resume = (): void => {
        // 確定を押す前へ戻るので、同じ対象をもう一度確定できるようにする。
        consumedTargets.current = null;
        setFlow(REPARENT_FLOW.PickParent);
        // 選んでいた行き先は、地図で選んだときと同じ状態に戻す（上の帯・地図の強調表示・ダイアログの初期値も
        // 連動する）。新規作成・最上位へ移動するときは空にし、地図で行き先を選び直したら既存から選ぶ分岐が
        // 開くようにする。
        setPickedParentId(decision.kind === PARENT_DECISION.Existing ? decision.parentId : null);
        setCarriedChoice({ decision, ...commitOptions });
      };
      switch (processResult.status) {
        case PROCESS_STATUS.Committed: {
          const commit = (): void => {
            consumedTargets.current = targets;
            onCommitted?.(processResult, editProposal.snapshot, source);
            reset(REPARENT_FLOW.PickTarget); // re-arm fresh for another reparent (教訓 5.2).
          };
          if (askBeforeCommit?.(processResult, commit) === true) resume();
          else commit();
          // 確認の画面が次の一手を持つときも、行き先のダイアログは畳む。
          return true;
        }
        case PROCESS_STATUS.ConflictsPending:
          consumedTargets.current = targets;
          setFlow(REPARENT_FLOW.ConflictPaused);
          onConflicts?.(processResult, editProposal, source, resume);
          // 競合の板が次の一手を持つので、3 択の板は畳んでよい。
          return true;
        case PROCESS_STATUS.Rejected:
          setMessage(processResult.message);
          setFlow(REPARENT_FLOW.Rejected);
          return false;
      }
    },
    [
      prepareProposal,
      readPreviewRoot,
      anchorTime,
      startProcess,
      onCommitted,
      askBeforeCommit,
      onConflicts,
      reset,
      refuseCommit,
      setCarriedChoice,
    ],
  );

  /**
   * **3 択のどれでも確定する 1 本**（増分 7 の中身 1）。`existing` / `create` / `none` を
   * 同じ経路へ流すので、直轄領の生成も確定後の選択も 3 択で同じ形になる。
   */
  const discardPreview = useCallback(() => { previewTrial.current = null; }, []);
  const previewTrialWith = useCallback((
    decision: ParentDecision,
    commitOptions?: ReparentCommitOptions,
  ): ReparentPreviewTrial<S> | PreviewNeedsOverlapResolution | null => {
    previewTrial.current = null;
    if (targetIds.length === 0) return null;
    const root = readPreviewRoot?.();
    const time = anchorTime();
    const mintTime = Date.now();
    // 例外であっても古い命令は復活させない。板の既存の「確かめられない」表示へ。
    try {
      const proposal = prepareProposal(targetIds,decision,commitOptions,mintTime);
      if (typeof proposal === 'string') return null;
      const result = startProcess(proposal);
      // 重なりの解決で停止する試行結果は保持しない（確定時は試行結果を使わず、もう一度重なりを調べて
      // 解決画面を開く）。
      if (result.status === PROCESS_STATUS.ConflictsPending) return PREVIEW_NEEDS_OVERLAP_RESOLUTION;
      if (result.status !== PROCESS_STATUS.Committed) return null;
      if (readPreviewRoot !== undefined && root !== undefined) {
        if (readPreviewRoot() !== root || timePointKey(anchorTime()) !== timePointKey(time)) return null;
        previewTrial.current = { root,time,mintTime,key:JSON.stringify([targetIds,decision,commitOptions ?? {}]),
          structuralKey:JSON.stringify([targetIds,structuralKey(decision,commitOptions)]),proposal,result };
      }
      return {proposal,result};
    } catch {
      return null;
    }
  }, [targetIds,prepareProposal,startProcess,readPreviewRoot,anchorTime]);
  const confirmWith = useCallback(
    (
      decision: ParentDecision,
      commitOptions?: ReparentCommitOptions,
    ): boolean => {
      if (targetIds.length === 0) return false;
      return driveProposal(targetIds, targetSource, decision, commitOptions);
    },
    [targetIds, targetSource, driveProposal],
  );

  // Confirm 既存上位領域 (the picked parent, FR-46/48). buildAffiliationProposal re-runs
  // the SAME legality predicate (教訓 5.26), moves the chosen features themselves (集約地物 with its 下位領域),
  // auto-prunes emptied aggregates, and re-validates U08 hierarchy consistency — refusing
  // without touching shared state on any violation (教訓 5.22).
  const confirm = useCallback((): void => {
    if (newParentId === null) return;
    confirmWith(parentExisting(newParentId));
  }, [newParentId, confirmWith]);

  // Confirm 最上位化 (detach to top level, `parentNone`, FR-46 独立 / 解体の構成要素).
  // Only a target is required — no new parent guard (the parent reference is removed).
  const confirmNone = useCallback((): void => {
    confirmWith(parentNone);
  }, [confirmWith]);

  const guide = useMemo(
    () =>
      targetIds.length === 0
        ? REPARENT_STRINGS.guidePickTarget
        : newParentId === null && carriedChoice === null
          ? REPARENT_STRINGS.guidePickParent
          : REPARENT_STRINGS.guideConfirm,
    [targetIds, newParentId, carriedChoice],
  );

  return {
    flow,
    targetIds,
    targetSource,
    plan,
    targetId,
    newParentId,
    guide,
    message,
    canConfirm,
    canConfirmNone,
    carriedChoice,
    start,
    setTargets,
    resetForSwitch,
    pick,
    picksTargetNext,
    clearSelection,
    clearNewParent,
    cancel,
    confirm,
    confirmNone,
    confirmWith,
    previewTrialWith,
    discardPreview,
  };
}
