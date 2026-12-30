// 確定が重なりで止まったときの処理（ツールごとに重なりの解決パネルを開く）と、パネルの確定・キャンセル・ツールの
// 初期化を持つ hook と、パネルを開いている間に App が保持する状態の型。App.tsx の 1 か所から呼び出す。

import { ringEditNotInNewerText } from './ring-edit/newer-anchors';
import {
  useCallback,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { ConflictShapes } from './conflict/preview';
import type { ApplyResolutionsWithProgress } from './conflict/useConflictResolution';
import {
  PROCESS_STATUS,
  type Conflict,
  type ConflictsPendingResult,
  type EditProposal,
  type ProcessResult,
} from '../domain/consistency/index';
import { displayedFeatureAt, featureByIdAt, leafTargetShapeAt } from './live-lookup';
import type { NextTargetPreference } from '../domain/selection';
import type { GeoMultiPolygon } from '../domain/geometry/types';
import type { WorldArea } from '../domain/world-ring/world-ring';
import type { TimePoint } from '../domain/time/time-point';
import { getCalendar } from '../domain/time/calendar';
import { timePointKey } from '../domain/anchor-id';
import type { FeatureId, VertexId } from '../domain/ids';
import type { DomainRoot } from './consistency-context';
import type { RecordAddCommit, RecordCommit } from './commit-ports';
import type { DraftFollowUp } from './property/draft-status';
import type { AskBeforeDraftOwnerVanishes } from './property/draft-vanish-guard';
import { createSessionStore } from './state/store';
import type { History } from '../domain/command/history';
import type { UndoFrameLabels } from './state/undo-frame-label';
import type { StatusMessageStore } from './shell/status-message';
import type { AddSnapshot } from '../domain/add/index';
import type { SplitEditProposal } from '../domain/knife/index';
import type { MergeProposal } from '../domain/merge/index';
import type { AffiliationSnapshot } from '../domain/editing/apply-affiliation-proposal';
import { REPARENT_TARGET_SOURCE, type ReparentTargetSource } from './reparent/useReparentTool';
import type { FeatureSnapshot as RingFeatureSnapshot } from '../domain/editing/index';
import type { DrillEditProposal } from '../domain/drill/index';
import { RESOLVED_STRINGS, RESUMED_TEXT } from './conflict/strings';
import { conflictResolvedMessage, neverCreatedText } from './conflict/resolved-message';
import { addCommitStatusText } from './add-settle-note';
import { sameRecords } from './same-records';
import { goneByResolutionLines } from './property/end-here-impact';
import { openMovedDestinationsInLedger } from './discovery/open-moved-destinations';
import { ADD_STRINGS, type SaveNavigationKind } from './add/strings';
import { RESULT_STRINGS, commandLabelJa } from './shell/command-result';
import { APP_STRINGS, SENTENCE_END } from './shell/strings';
import type {
  AddBootstrap,
  DrillBootstrap,
  KnifeBootstrap,
  MergeBootstrap,
  ReparentBootstrap,
  RingEditBootstrap,
} from './tool-bootstraps';

/**
 * The state the App holds while a confirmation is paused on conflicts (U35). The
 * `applyResolutionsWithProgress` adapter is already bound to the paused proposal, so the modal
 * is generic over the domain root only (it never sees the snapshot type).
 */
interface PausedConflict {
  readonly pending: ConflictsPendingResult<DomainRoot>;
  /** ［適用］を区切って進める口。進んでいる間も［キャンセル］と Esc で取りやめられる（B490）。 */
  readonly applyResolutionsWithProgress: ApplyResolutionsWithProgress<DomainRoot>;
  /** 適用を押した時点で基準を捕捉し、その後の変化だけを古い扱いにする口。 */
  readonly captureCurrent: () => () => boolean;
  /**
   * 確定の途中で止まっているのが、いま使っている道具か。道具なら、ダイアログが閉じたら構え直して、止まった状態を
   * 捨てる。右の欄の存続期間の編集・頂点の削除・ドラッグなら構え直さない。そのとき道具が持っている描きかけはこの
   * 確定と関係がなく、構え直すと確認なしに消えるか、切り替えていないのに「捨てますか」と確認が表示されることになる。
   */
  readonly pausedTool: boolean;
  /**
   * 止まっている確定が、道具で描いた形（図形・分断線・輪郭）から作られたか。終了時や文書の入れ替え
   * 時の確認では、この値を使って「描きかけ」と「重なりの解決を待っている変更」を区別する（B456）。
   */
  readonly drawnShape: boolean;
  /** 一覧の印を対象にした確定（所属変更・合体）。確定したら、直接の確定と同じく印を捨てる。 */
  readonly spendsMarks?: true;
  /** 所属変更で移す地物。確定したら、直接の確定と同じく、地物一覧で移した先の上位領域の行を開く（B589）。 */
  readonly movedIds?: readonly FeatureId[];
  /**
   * 合体（結合）の対象に選ばれて 1 つに統合された地物。確定後に、どの年にも存在しなくなった集約地物についての
   * 文では数えない（`RecordCommitOptions`）。
   */
  readonly mergedAwayIds?: readonly FeatureId[];
  /**
   * 解決して確定したときに、解決内容の文の前に付ける文（確定後のルートから生成する）。省略すると `done`（「分割を
   * 実行しました。」）を使う。渡すときは、重なりがなかったときの結果の文に揃え、`done` をそのまま使うか独自の文に置き
   * 換えるかを選ぶ（B85）。
   */
  readonly resolvedNote?: (after: DomainRoot, done: string) => string;
  /** 確定した命令がもう自動配色を含むか（右サイドバーの［保存］。記録するときに合わせ直さない）。 */
  readonly recolored?: boolean;
  /**
   * 追加の保存処理の進行中に要求されたが、実行しなかった操作（B489）。ダイアログが閉じたら、
   * 適用・キャンセルのどちらの場合も、結果の文の後ろに続けて表示する。
   */
  readonly unperformedRequest?: SaveNavigationKind;
  /**
   * キャンセルしたとき、または解決した結果が元の記録と同じだったときに、停止していたツールを確定押下前の状態へ
   * 戻す関数（B491。所有者の裁定 2026-12-23。B519）。追加・分割・穴あけは点を打つ状態へ、輪郭・結合・所属変更は
   * 対象を選択した状態へ戻る。初期化すると描いたものや選んだものがすべて消えるため、初期化は記録したときだけ
   * 行う。`text` は、戻ったときに状態行に表示する文（何が残っていて次に何ができるか）。
   */
  readonly resumeTool?: { readonly run: () => void; readonly text: (typeof RESUMED_TEXT)[keyof typeof RESUMED_TEXT] };
  /**
   * fr100: the PAUSED proposal's anchor time, stashed so the eventual modal commit
   * recolors at the SAME time the edit anchors at (コマンドの anchorTime — the view
   * time cannot drift while the modal owns input, but the proposal time is the
   * truth).
   */
  readonly anchorTime: TimePoint;
  /**
   * The selection preference for the eventual commit (教訓 5.11). A direct add /
   * knife commit promotes the new feature / inheritor; a commit that went THROUGH
   * the conflict modal must promote the SAME element, so we carry it from the
   * paused edit and forward it on conflict commit (it was being lost before). Typed
   * as the full {@link NextTargetPreference} so a vertex-delete conflict can also
   * carry a surviving vertex set (the other tools only ever set `featureId`).
   */
  readonly preference?: NextTargetPreference;
  /** 止まっていたのが頂点・地物の移動なら、解決した記録で番号が替わった頂点の対応。選んでいる頂点を選んだままにする。 */
  readonly vertexRenamesIn?: (after: DomainRoot) => ReadonlyMap<VertexId, VertexId> | undefined;
  /**
   * 止まっていたのが頂点・地物の移動なら、移動した頂点の旧番号から新番号への対応。確定したら、
   * 共有を外した直後の吸着の抑制も新しい番号へ付け替える（直接の確定と同じ。付け替えないと、次に
   * 動かしたときに元の相手へすぐ吸着し直す）。吸着で共有になった分は含めない。
   */
  readonly movedVertexRenames?: ReadonlyMap<VertexId, VertexId>;
  /**
   * The vertex-owner whose vertex selection MUST be cleared once THIS conflict
   * commits — set ONLY by a SURVIVE vertex-delete (bughunt5 HOLE-1). All selected
   * vertices were deleted, but reresolve cannot prune them (makeCommand reports
   * deletion at feature-history level, not per vertex), so the modal-commit path must
   * clear them explicitly, mirroring the DIRECT survive commit's
   * recordCommit → clearVertexSelection order. Absent for every other tool
   * (a conflict commit with no owner clears nothing).
   */
  readonly clearVertexOwner?: FeatureId;
  /**
   * 止まっていたのが **面・線・点の追加** なら、その新しい地物の id。ダイアログを通った確定でも、
   * 直接の確定と同じ処理（上位領域を整えられなかったら通知する）を通すために使う。ほかの道具では
   * 無い。
   */
  readonly addedFeatureId?: FeatureId;
  /** 止まっている追加が、左右の端がつながる形を一周の輪郭に書き直したものなら、その地物。確定したら、直接の確定と同じく知らせる（B665）。 */
  readonly endsJoinedIn?: FeatureId;
  readonly croppedIn?: FeatureId;
  /** 追加・分割・穴あけ・結合で新しくできる地物。解決した後、どの年にも無ければ結果の文で言う（B738）。 */
  readonly createdIds?: readonly FeatureId[];
}

/** 止まっている確定と、記録した後に右サイドバーの入力を片づける口。 */
export type ConflictPending = PausedConflict & DraftFollowUp;

/**
 * 適用を押した時点で基準を記録し、その後の変化だけを古いものとして扱うための関数。重なりの解決画面を
 * 開くすべての入口で使う（B468: この関数がないと、拒否された選択を記憶する案内が出ない）。
 */
export function captureCurrentFor(
  store: ReturnType<typeof createSessionStore<DomainRoot>>,
): () => () => boolean {
  return (): (() => boolean) => {
    const captured = store.getState();
    // 計算中の年の関門が許す、同じ粒度・年月日への書き込みでは結果を捨てない。
    const capturedTimeKey = timePointKey(captured.currentTime);
    return (): boolean => {
      const live = store.getState();
      return live.domain === captured.domain && timePointKey(live.currentTime) === capturedTimeKey &&
        live.projectLoadNonce === captured.projectLoadNonce && live.mode === captured.mode &&
        live.activeTool === captured.activeTool && live.activeFeature === captured.activeFeature;
    };
  };
}

/** 面・頂点の移動（ドラッグ）が重なりで止まったときに板へ渡す状態の組み立て。 */
export interface EditConflictArgs {
  readonly pending: ConflictsPendingResult<DomainRoot>;
  readonly applyResolutionsWithProgress: ApplyResolutionsWithProgress<DomainRoot>;
  /** 断られた選び方を覚えるための照合の口。移動の入口でも必ず渡す（B468）。 */
  readonly captureCurrent: () => () => boolean;
  readonly anchorTime: TimePoint;
  readonly featureId?: FeatureId | undefined;
  readonly vertexRenamesIn?: PausedConflict['vertexRenamesIn'] | undefined;
  readonly movedVertexRenames?: ReadonlyMap<VertexId, VertexId> | undefined;
  readonly resolvedNote?: ConflictPending['resolvedNote'] | undefined;
}

export function editConflictPending(args: EditConflictArgs): PausedConflict {
  const { pending, applyResolutionsWithProgress, captureCurrent, anchorTime, featureId, vertexRenamesIn, movedVertexRenames, resolvedNote } = args;
  return {
    pending,
    applyResolutionsWithProgress,
    captureCurrent,
    pausedTool: false,
    drawnShape: false,
    anchorTime,
    // 確定したら共有解除の吸着の抑えも付け替える（直接の確定と同じ）。
    ...(movedVertexRenames !== undefined ? { movedVertexRenames } : {}),
    ...(featureId !== undefined
      ? {
          preference: { featureId },
          ...(vertexRenamesIn !== undefined ? { vertexRenamesIn } : {}),
        }
      : {}),
    ...(resolvedNote !== undefined ? { resolvedNote } : {}),
  };
}

/**
 * Resolve one conflict participant's leaf shape at the conflict time for the
 * minimap preview. Falls back to the conflict overlap when the feature is absent
 * / not a leaf so the preview always has geometry (FR-63 参考表示). The time is the
 * conflict's pinned point (or range start) — the same instant the detection ran.
 */
function shapeForConflictParticipant(
  root: DomainRoot,
  conflict: Conflict,
  featureId: FeatureId,
): { readonly shape: GeoMultiPolygon; readonly world?: WorldArea } {
  const time = conflict.time.kind === 'point' ? conflict.time.at : conflict.time.from;
  const shape = leafTargetShapeAt(root, time, displayedFeatureAt(root, time, featureId)?.id ?? featureId) ?? conflict.overlap;
  return 'world' in shape ? { shape: shape.range, world: shape.world } : { shape };
}

/** {@link useConflictHandlers} が組み立て（App.tsx）から受け取るもの。 */
export interface ConflictHandlersDeps {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly setConflictState: Dispatch<SetStateAction<ConflictPending | null>>;
  readonly conflictState: ConflictPending | null;
  readonly hostBootstrap: AddBootstrap<DomainRoot>;
  readonly knifeBootstrap: KnifeBootstrap<DomainRoot>;
  readonly mergeBootstrap: MergeBootstrap<DomainRoot>;
  readonly reparentBootstrap: ReparentBootstrap<DomainRoot>;
  readonly ringEditBootstrap: RingEditBootstrap<DomainRoot>;
  readonly drillBootstrap: DrillBootstrap<DomainRoot>;
  readonly historyRef: MutableRefObject<History<DomainRoot>>;
  readonly recordAddCommit: RecordAddCommit;
  readonly recordCommit: RecordCommit;
  readonly undoFrameLabelsRef: MutableRefObject<UndoFrameLabels<DomainRoot>>;
  readonly statusMessageStoreRef: MutableRefObject<StatusMessageStore | null>;
  readonly askBeforeDraftOwnerVanishes: AskBeforeDraftOwnerVanishes;
}

export interface ConflictHandlers {
  readonly onAddConflicts: (
    result: ProcessResult<DomainRoot>,
    proposal: EditProposal<AddSnapshot>,
    unperformed?: SaveNavigationKind,
    resumeDrawing?: () => void,
  ) => void;
  readonly onKnifeConflicts: (
    result: ProcessResult<DomainRoot>,
    proposal: EditProposal<SplitEditProposal>,
    resume: () => void,
  ) => void;
  readonly onMergeConflicts: (
    result: ProcessResult<DomainRoot>,
    proposal: EditProposal<MergeProposal>,
    resume: () => void,
  ) => void;
  readonly onReparentConflicts: (
    result: ProcessResult<DomainRoot>,
    proposal: EditProposal<AffiliationSnapshot>,
    source: ReparentTargetSource,
    resume: () => void,
  ) => void;
  readonly onRingEditConflicts: (
    result: ProcessResult<DomainRoot>,
    proposal: EditProposal<RingFeatureSnapshot>,
    drawnShape: boolean,
    resume: () => void,
    endsJoined: boolean,
  ) => void;
  readonly onDrillConflicts: (
    result: ProcessResult<DomainRoot>,
    proposal: EditProposal<DrillEditProposal>,
    resume: () => void,
  ) => void;
  readonly shapesFor: (conflict: Conflict, trialState: DomainRoot) => ConflictShapes;
  /** `answered` は、確定までに残す地物を選んだ全部の組（2 回目からの質問で答えた組も入る）。 */
  readonly onConflictCommitted: (result: ProcessResult<DomainRoot>, answered: readonly Conflict[]) => void;
  readonly onConflictCancel: () => void;
  /** 選んだ結果で、どの年にも存在しなくなる上位領域の文（記録する前の確認に出す。B576）。 */
  readonly goneByResolution: (result: ProcessResult<DomainRoot>) => readonly string[];
}

export function useConflictHandlers({
  store,
  setConflictState,
  conflictState,
  hostBootstrap,
  knifeBootstrap,
  mergeBootstrap,
  reparentBootstrap,
  ringEditBootstrap,
  drillBootstrap,
  historyRef,
  recordAddCommit,
  recordCommit,
  undoFrameLabelsRef,
  statusMessageStoreRef,
  askBeforeDraftOwnerVanishes,
}: ConflictHandlersDeps): ConflictHandlers {
  // Re-arm the active tool after a paused-conflict modal closes, discarding any
  // transient tool draft (教訓 5.2 全経路で破棄) WHILE retaining the committed
  // selection. Toggling the tool null→prev funnels both controllers through
  // resetForSwitch (discard) then start (fresh session) ACROSS a microtask
  // boundary so React's keyed effects observe both transitions. BUT the store's
  // setActiveTool reset契約 clears selection by default, which would wipe the
  // feature a conflict commit JUST promoted (教訓 5.11 — selection must survive a
  // structure-change commit).
  //
  // ROOT FIX (bughunt round-2): pin the captured selection to BOTH toggle steps
  // via setActiveTool's preserveSelection arg. Earlier code cleared at the null
  // step and only restored AFTER the microtask re-arm, so the store transiently
  // held activeFeature=null between the two transitions — a synchronous broadcast
  // that re-rendered the property panel / sidebar empty and requested an extra
  // empty-selection canvas redraw before self-correcting one microtask later. By
  // preserving the selection in the SAME transition that changes activeTool, only
  // the TOOL DRAFT is discarded; no subscriber ever observes an empty frame.
  // 追加の保存の進み具合の間に頼まれた操作は、重なりで止まった時点で行わないと決まっている
  // （`AddToolController` の `heldRequestKind`）。ダイアログが出している間に言うと結果の文に
  // 上書きされるので、閉じるときに結果の文の後ろへ続ける（B489）。
  const announceUnperformedRequest = useCallback(
    (state: ConflictPending | null) => {
      if (state?.unperformedRequest === undefined) return;
      statusMessageStoreRef.current?.noticeAfter(ADD_STRINGS.saveNavigationNotApplied(state.unperformedRequest));
    },
    [statusMessageStoreRef],
  );

  const reArmActiveTool = useCallback(() => {
    const s = store.getState();
    const tool = s.activeTool;
    const retained = s.selection;
    s.setActiveTool(null, retained);
    queueMicrotask(() => {
      store.getState().setActiveTool(tool, retained);
    });
  }, [store]);

  // Build the per-conflict shapes lookup for the preview: the two participants'
  // resolved leaf shapes at the conflict time, from the TRIAL state the detection
  // ran against (the proposal applied + any difference adjustments), NOT the
  // committed root. On a re-conflict round the orchestrator hands back the
  // difference-adjusted trial root, so reading from it makes the minimap reflect
  // the current (trimmed) trial geometry instead of the stale pre-resolution
  // shapes (the re-conflict stale-minimap fix — same state the detector saw,
  // single truth source 教訓 5.6 / 5.29). `trialState` is always the live
  // DomainRoot the U13 binding threads through ProcessResult.
  const shapesFor = useCallback(
    (conflict: Conflict, trialState: DomainRoot): ConflictShapes => {
      const a = shapeForConflictParticipant(trialState, conflict, conflict.a.featureId);
      const b = shapeForConflictParticipant(trialState, conflict, conflict.b.featureId);
      return {
        aFeatureId: conflict.a.featureId,
        aShape: a.shape,
        ...(a.world === undefined ? {} : { aWorld: a.world }),
        bFeatureId: conflict.b.featureId,
        bShape: b.shape,
        ...(b.world === undefined ? {} : { bWorld: b.world }),
      };
    },
    [],
  );

  const onAddConflicts = useCallback(
    (
      result: ProcessResult<DomainRoot>,
      proposal: EditProposal<AddSnapshot>,
      unperformed?: SaveNavigationKind,
      resumeDrawing?: () => void,
    ) => {
      if (result.status !== PROCESS_STATUS.ConflictsPending) return;
      // 基準は画面を開いた時点ではなく、適用を押した時点で捕捉する。
      // 開いている間の無害な変化で古い扱いになると、再試行が永久に失敗する。
      const captureCurrent = captureCurrentFor(store);
      setConflictState({
        pending: result,
        applyResolutionsWithProgress: hostBootstrap.applyResolutionsWithProgressFor(proposal),
        captureCurrent,
        pausedTool: true,
        drawnShape: true,
        // fr100: the paused PROPOSAL's own anchor time — the modal commit recolors at
        // the time the edit anchors at, not whatever the view shows later.
        anchorTime: proposal.anchorTime,
        // 教訓 5.11: promote the added feature once the conflict commit lands.
        preference: { featureId: proposal.featureId },
        // 板を通った確定も、追加の確定と同じ入口を通す。
        addedFeatureId: proposal.featureId,
        ...(proposal.snapshot.endsJoined === true ? { endsJoinedIn: proposal.featureId } : {}),
        ...(proposal.snapshot.cropped === true ? { croppedIn: proposal.featureId } : {}),
        createdIds: [proposal.featureId],
        ...(unperformed !== undefined ? { unperformedRequest: unperformed } : {}),
        ...(resumeDrawing !== undefined
          ? { resumeTool: { run: resumeDrawing, text: RESUMED_TEXT.drawing } }
          : {}),
      });
    },
    [hostBootstrap, store],
  );

  const onKnifeConflicts = useCallback(
    (result: ProcessResult<DomainRoot>, proposal: EditProposal<SplitEditProposal>, resume: () => void) => {
      if (result.status !== PROCESS_STATUS.ConflictsPending) return;
      // Promote the inheritor (SplitEditProposal.touchedFeatureIds[0]) on commit, the
      // SAME preference a direct knife commit uses (教訓 5.11 / split selection).
      const snapshot = proposal.snapshot;
      const inheritorId = snapshot.touchedFeatureIds[0] ?? snapshot.inheritorFeatureId;
      setConflictState({
        pending: result,
        applyResolutionsWithProgress: knifeBootstrap.applyResolutionsWithProgressFor(proposal),
        captureCurrent: captureCurrentFor(store),
        pausedTool: true,
        drawnShape: true,
        anchorTime: proposal.anchorTime,
        preference: { featureId: inheritorId },
        createdIds: snapshot.newFeatures.map((f) => f.id),
        resumeTool: { run: resume, text: RESUMED_TEXT.drawing },
      });
    },
    [knifeBootstrap, store],
  );

  const onMergeConflicts = useCallback(
    (result: ProcessResult<DomainRoot>, proposal: EditProposal<MergeProposal>, resume: () => void) => {
      if (result.status !== PROCESS_STATUS.ConflictsPending) return;
      // Promote the result feature on commit, the SAME preference a direct merge
      // commit uses (教訓 5.11 / merge selection retention).
      setConflictState({
        pending: result,
        applyResolutionsWithProgress: mergeBootstrap.applyResolutionsWithProgressFor(proposal),
        captureCurrent: captureCurrentFor(store),
        pausedTool: true,
        drawnShape: false,
        spendsMarks: true,
        anchorTime: proposal.anchorTime,
        preference: { featureId: proposal.snapshot.resultFeatureId },
        mergedAwayIds: proposal.snapshot.deletedIds,
        createdIds: proposal.snapshot.createdIds,
        resumeTool: { run: resume, text: RESUMED_TEXT.tool },
      });
    },
    [mergeBootstrap, store],
  );

  const onReparentConflicts = useCallback(
    (
      result: ProcessResult<DomainRoot>,
      proposal: EditProposal<AffiliationSnapshot>,
      source: ReparentTargetSource,
      resume: () => void,
    ) => {
      if (result.status !== PROCESS_STATUS.ConflictsPending) return;
      // Promote the reparented target on commit, the SAME preference a direct reparent
      // commit uses (教訓 5.11 / reparent selection retention).
      const targetId = proposal.snapshot.targetIds[0];
      setConflictState({
        pending: result,
        applyResolutionsWithProgress: reparentBootstrap.applyResolutionsWithProgressFor(proposal),
        captureCurrent: captureCurrentFor(store),
        pausedTool: true,
        drawnShape: false,
        // 印を対象にした確定だけが印を消費する（B385。右の欄の 1 件では残す）。
        ...(source === REPARENT_TARGET_SOURCE.Marked ? { spendsMarks: true as const } : {}),
        movedIds: proposal.snapshot.targetIds,
        anchorTime: proposal.anchorTime,
        ...(targetId !== undefined ? { preference: { featureId: targetId } } : {}),
        resumeTool: { run: resume, text: RESUMED_TEXT.tool },
      });
    },
    [reparentBootstrap, store],
  );

  const onRingEditConflicts = useCallback(
    (
      result: ProcessResult<DomainRoot>,
      proposal: EditProposal<RingFeatureSnapshot>,
      drawnShape: boolean,
      resume: () => void,
      endsJoined: boolean,
    ) => {
      if (result.status !== PROCESS_STATUS.ConflictsPending) return;
      // Promote the edited leaf on commit, the SAME preference a direct ring-edit commit
      // uses (教訓 5.11). A FeatureDeleted delete carries no surviving feature, so no
      // preference is set (the deleted id drops from selection).
      const fid = proposal.snapshot.feature?.id;
      const before = store.getState().domain;
      setConflictState({
        pending: result,
        applyResolutionsWithProgress: ringEditBootstrap.applyResolutionsWithProgressFor(proposal),
        captureCurrent: captureCurrentFor(store),
        pausedTool: true,
        // 穴・飛び地の追加は輪郭を描く。削除は何も描かない。
        drawnShape,
        anchorTime: proposal.anchorTime,
        ...(fid !== undefined
          ? {
              preference: { featureId: fid },
              ...(endsJoined ? { endsJoinedIn: fid } : {}),
              // より新しい年の歴史の錨へは反映しないことを、直接の確定と同じ文で言う（B669）。
              resolvedNote: (after: DomainRoot, done: string) =>
                done + ringEditNotInNewerText(before, after, fid, proposal.anchorTime),
            }
          : {}),
        // やめたら、確定を押す前の局面へ戻す（追加の道具と同じ考え。B491）。打った点は残る。
        resumeTool: { run: resume, text: RESUMED_TEXT.tool },
      });
    },
    [ringEditBootstrap, store],
  );

  const onDrillConflicts = useCallback(
    (result: ProcessResult<DomainRoot>, proposal: EditProposal<DrillEditProposal>, resume: () => void) => {
      if (result.status !== PROCESS_STATUS.ConflictsPending) return;
      // Promote the NEW feature on commit, the SAME preference a direct drill commit
      // uses (教訓 5.11 / drill selection — the新地物 is the主役 of FR-45).
      setConflictState({
        pending: result,
        applyResolutionsWithProgress: drillBootstrap.applyResolutionsWithProgressFor(proposal),
        captureCurrent: captureCurrentFor(store),
        pausedTool: true,
        drawnShape: true,
        anchorTime: proposal.anchorTime,
        preference: { featureId: proposal.snapshot.newFeature.id },
        createdIds: [proposal.snapshot.newFeature.id],
        resumeTool: { run: resume, text: RESUMED_TEXT.drawing },
      });
    },
    [drillBootstrap, store],
  );

  /**
   * 何も記録せずに画面を閉じ、止まっていた操作を確定ボタンを押す前の状態へ戻す。`why` は、取りやめたか、
   * 変更がなかったかを示す。
   */
  const closeWithoutRecording = useCallback((why: 'cancelled' | 'unchanged') => {
    // 増分 8E: 中止したことを状態行に表示する（中断していた頂点を追加ツールが「捨てました」と
    // 表示しなくなった代わり。`AddToolController` の draftSizeRef の注記）。中断していたツールが 1
    // つ前の段階へ戻れるなら、最初からやり直さずに戻す（B491）。やり直すと描いたものが全部消える。
    // 戻った後は通常の作成中の状態になるため、何が残っているかを文章で表示する。
    const resume = conflictState?.resumeTool;
    statusMessageStoreRef.current?.notice((resume?.text ?? RESOLVED_STRINGS)[why]);
    announceUnperformedRequest(conflictState);
    setConflictState(null);
    if (resume !== undefined) resume.run();
    else if (conflictState?.pausedTool === true) reArmActiveTool();
  }, [reArmActiveTool, announceUnperformedRequest, conflictState]);

  const recordResolved = useCallback(
    (result: ProcessResult<DomainRoot>, answered: readonly Conflict[]) => {
      // 削った結果が元の記録と同じなら、「元に戻す」の履歴 1 回分として積まない（B519）。どの操作の［適用］
      // もここを通る。
      if (result.status === PROCESS_STATUS.Committed && sameRecords(store.getState().domain, result.state, false)) {
        closeWithoutRecording('unchanged');
        return;
      }
      // Forward the paused edit's selection preference so the modal commit promotes
      // the same feature a direct commit would (教訓 5.11; was being dropped).
      // fr100: recolor at the PAUSED proposal's anchor time (stashed on the conflict
      // state). The current time is only for the `null` conflict state the type allows.
      const conflictAt = conflictState?.anchorTime ?? store.getState().currentTime;
      // 止まっていたのが **追加** なら、直接の確定と同じ処理を通す（上位領域を整えられなかったら
      // 通知する）。
      const addedId = conflictState?.addedFeatureId;
      // 共有解除の吸着の抑えも新しい番号へ付け替える（直接の確定と同じ順で、記録の前に）。
      const movedRenames = conflictState?.movedVertexRenames;
      if (result.status === PROCESS_STATUS.Committed && movedRenames !== undefined && movedRenames.size > 0) {
        const s = store.getState();
        s.getUnshareSuppression().rename(s, movedRenames);
      }
      const renames = result.status === PROCESS_STATUS.Committed ? conflictState?.vertexRenamesIn?.(result.state) : undefined;
      const preference = renames === undefined ? conflictState?.preference : { ...conflictState?.preference, vertexRenames: renames };
      const topBefore = historyRef.current.undoStack.at(-1);
      let addNote: string | null = null;
      let addDepthNote: string | null = null;
      let gone: string;
      if (addedId !== undefined) {
        ({ parentNote: addNote, depthNote: addDepthNote, gone } = recordAddCommit(result, addedId, preference, conflictAt));
      } else {
        gone = recordCommit(result, preference, conflictAt, {
          recolored: conflictState?.recolored,
          mergedAwayIds: conflictState?.mergedAwayIds,
        });
      }
      // 元に戻す枠には、利用者が最後に答えた「重なりの解消」を表示する（設計書 §E.1 の V13）。
      // 履歴の先頭が変わったときだけ対象とし、拒否されたときの先頭は別の操作である。
      const topAfter = historyRef.current.undoStack.at(-1);
      if (topAfter !== undefined && topAfter !== topBefore) {
        undoFrameLabelsRef.current.rename(topAfter, RESOLVED_STRINGS.undoLabel);
        conflictState?.onCommitted?.();
      }
      // Survive vertex-delete (bughunt5 HOLE-1): the deleted vertex ids linger in the
      // selection because reresolve cannot prune them (makeCommand reports deletion at
      // feature-history level only). Clear them in the SAME order the DIRECT survive
      // commit does (recordCommit → clearVertexSelection, vertex-delete.ts) so the
      // feature stays active but no ghost vertex id survives to mis-target a later 削除.
      // recordCommit ran applyCommandResult synchronously, so the store already reflects
      // the promoted feature; this clear only drops the (now-deleted) vertex set.
      const clearOwner = conflictState?.clearVertexOwner;
      if (clearOwner !== undefined && result.status === PROCESS_STATUS.Committed) {
        store.getState().replaceVertexSelection(clearOwner, []);
      }
      // 増分 8E（設計書 §E.1 の V13 ⑦）: **どの重なりを片付けたのか**を状態行に残す。
      // `recordCommit` が出した「◯◯を実行しました」の後ろへ続ける形に組み直す ―― 止まっていた操作の名前が
      // 消えると、何を確定したのかが読めない（B85）。年は重なりを見つけた年を言う。状態行は時間では消えない（K-7）。
      // 数えるのは答えた全部の組。止まったときの一覧（`pending.conflicts`）から作ると、2 回目からの質問で
      // 答えた組が抜ける（B662）。
      if (result.status === PROCESS_STATUS.Committed && conflictState !== null) {
        const resolvedText = conflictResolvedMessage(answered);
        const done = `${RESULT_STRINGS.done(commandLabelJa(result.command.label))}${SENTENCE_END}`;
        // 上位領域を整えられなかった追加は、後ろの文が「地物を追加しました」から始まるので、操作名は付けない。
        const head = addNote !== null ? '' : conflictState.resolvedNote?.(result.state, done) ?? done;
        const resolved = resolvedText === null ? null : `${head}${resolvedText}`;
        // 上位領域を整えられなかった追加（B39）は、解消の文の後ろに文を区切って足す。解消の文が無くても言う
        // （組み立ては `add-settle-note.ts`。単体で固定）。
        const text = addCommitStatusText(resolved, addNote);
        if (text !== null) {
          statusMessageStoreRef.current?.success(text);
          // `recordCommit` が結果に続けた、無くなった上位領域の文は上書きしたので、続け直す（B572・B573）。
          if (gone !== '') statusMessageStoreRef.current?.noticeAfter(gone);
          const neverCreated = neverCreatedText(conflictState.createdIds ?? [], answered, result.state);
          if (neverCreated !== '') statusMessageStoreRef.current?.noticeAfter(neverCreated);
        }
      }
      // 重なりの解決で形が無くなった追加（`neverCreatedText`）では言わない。
      if (result.status === PROCESS_STATUS.Committed && conflictState?.endsJoinedIn !== undefined &&
          featureByIdAt(result.state, conflictAt, conflictState.endsJoinedIn) !== undefined) {
        statusMessageStoreRef.current?.noticeAfter(APP_STRINGS.addedEndsJoined);
      }
      if (result.status === PROCESS_STATUS.Committed && conflictState?.croppedIn !== undefined &&
          featureByIdAt(result.state, conflictAt, conflictState.croppedIn) !== undefined) {
        statusMessageStoreRef.current?.noticeAfter(APP_STRINGS.addedCropped);
      }
      if (addDepthNote !== null) statusMessageStoreRef.current?.noticeAfter(addDepthNote);
      announceUnperformedRequest(conflictState);
      // 直接の確定（`onReparentCommitted`）と同じく、移した先の上位領域の行を地物一覧で開く（B589）。
      if (result.status === PROCESS_STATUS.Committed && conflictState?.movedIds !== undefined) {
        openMovedDestinationsInLedger(store, conflictState.movedIds);
      }
      // 直接の確定（`onMergeCommitted`・`onReparentCommitted`）と同じく、確定したら印を捨てる。構え直しより先に
      // 捨てないと、構え直した道具が消えた地物の印をまた対象として引き継ぐ。
      if (result.status === PROCESS_STATUS.Committed && conflictState?.spendsMarks === true) {
        store.getState().clearFeatureMarks();
      }
      setConflictState(null);
      if (conflictState?.pausedTool === true) reArmActiveTool();
    },
    [recordCommit, recordAddCommit, reArmActiveTool, announceUnperformedRequest, closeWithoutRecording, conflictState, store],
  );

  const onConflictCommitted = useCallback(
    (result: ProcessResult<DomainRoot>, answered: readonly Conflict[]) => {
      // 入力中の地物が存在しなくなる場合は、どの操作でも記録する前に確認する（B655・B737）。回答があるまでツールは
      // 停止したままにし、［元の場所に戻る］が選ばれたら確定押下前の状態へ戻す。先にツールを戻すと、確定したときに
      // 描いた点を破棄するかをもう一度確認することになる。入力そのものを記録する操作と、破棄してよいとすでに回答した
      // 操作では確認しない（`DraftSettledReason`）。
      if (result.status === PROCESS_STATUS.Committed && conflictState?.draftSettled === undefined) {
        const before = store.getState().domain;
        const commit = (): boolean => {
          recordResolved(result, answered);
          return store.getState().domain !== before;
        };
        if (askBeforeDraftOwnerVanishes(result.state, commit, () => { closeWithoutRecording('cancelled'); })) {
          setConflictState(null);
          return;
        }
      }
      recordResolved(result, answered);
    },
    [recordResolved, closeWithoutRecording, askBeforeDraftOwnerVanishes, conflictState, store],
  );

  const onConflictCancel = useCallback(() => { closeWithoutRecording('cancelled'); }, [closeWithoutRecording]);
  const goneByResolution = useCallback((result: ProcessResult<DomainRoot>): readonly string[] => {
    if (result.status !== PROCESS_STATUS.Committed || conflictState === null) return [];
    const { domain } = store.getState();
    return goneByResolutionLines(
      domain, conflictState.pending.trialState, result.state, conflictState.mergedAwayIds ?? [],
      getCalendar(domain.settings.calendarId),
    );
  }, [conflictState, store]);
  return {
    onAddConflicts,
    onKnifeConflicts,
    onMergeConflicts,
    onReparentConflicts,
    onRingEditConflicts,
    onDrillConflicts,
    shapesFor,
    onConflictCommitted,
    onConflictCancel,
    goneByResolution,
  };
}
