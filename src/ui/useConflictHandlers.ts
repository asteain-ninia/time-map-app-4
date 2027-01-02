// 確定が重なりで止まったときの処理を持つ hook。ツールごとに重なりの解決のパネルを開き、
// パネルの確定とキャンセルを受ける。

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

/** 確定が重なりで止まっている間に持つ状態。 */
interface PausedConflict {
  readonly pending: ConflictsPendingResult<DomainRoot>;
  /** ［適用］を区切って進める関数。処理中も［キャンセル］と Esc で取りやめられる。 */
  readonly applyResolutionsWithProgress: ApplyResolutionsWithProgress<DomainRoot>;
  /** 適用を押した時点で基準を捕捉し、それ以降の変化だけを古い扱いにする関数。 */
  readonly captureCurrent: () => () => boolean;
  /**
   * いま使っているツールの確定で止まっているか。ツールなら、パネルが閉じたら選び直して、止まった
   * 状態を破棄する。存続期間の編集・頂点の削除・ドラッグなら選び直さない。ツールの描きかけはこの
   * 確定と関係がなく、選び直すと消える。
   */
  readonly pausedTool: boolean;
  /**
   * ツールで描いた形から作られた確定か。終了や文書の入れ替えの確認で、「描きかけ」と「重なりの
   * 解決を待っている変更」を区別するのに使う。
   */
  readonly drawnShape: boolean;
  /** 一覧の印を対象にした確定（所属変更・合体）。確定したら、直接の確定と同じく印を捨てる。 */
  readonly spendsMarks?: true;
  /** 所属変更で移す地物。確定したら、地物一覧で移した先の上位領域の行を開く。 */
  readonly movedIds?: readonly FeatureId[];
  /**
   * 合体（結合）で 1 つになった対象の地物。「どの年にも存在しなくなった集約地物」の文で
   * 数えない。
   */
  readonly mergedAwayIds?: readonly FeatureId[];
  /** 存続期間の編集で編集した地物。どの年にも存在しなくなったときのメッセージでは、理由を表示しない。 */
  readonly editedFeatureId?: FeatureId;
  /**
   * 解決して確定したときに、解決の文の前に付ける文。省略すると `done`（「分割を
   * 実行しました。」など）を使う。
   */
  readonly resolvedNote?: (after: DomainRoot, done: string) => string;
  /** コマンドがすでに自動配色を含むか。真なら配色し直さない。 */
  readonly recolored?: boolean;
  /**
   * 追加の保存中に頼まれたが、行わなかった操作。パネルが閉じたら、結果の文の後ろに続けて
   * 知らせる。
   */
  readonly unperformedRequest?: SaveNavigationKind;
  /**
   * キャンセルしたときと、結果が元の記録と同じだったときに、ツールを確定の前の状態へ戻す関数。
   * 追加・分割・穴あけは点を打つ状態へ、輪郭・結合・所属変更は対象を選んだ状態へ戻る。
   * 初期化すると描いたものが消えるので、初期化は記録したときだけ行う。`text` は、戻ったときに
   * 状態行に出す文。
   */
  readonly resumeTool?: { readonly run: () => void; readonly text: (typeof RESUMED_TEXT)[keyof typeof RESUMED_TEXT] };
  /** 止まった提案の年。確定するとき、この年で配色し直す。 */
  readonly anchorTime: TimePoint;
  /** 確定した後の選択の指定。重なりが無かったときと同じ地物を選ぶ。 */
  readonly preference?: NextTargetPreference;
  /** 頂点や地物の移動なら、番号が替わった頂点の対応。頂点の選択を保つのに使う。 */
  readonly vertexRenamesIn?: (after: DomainRoot) => ReadonlyMap<VertexId, VertexId> | undefined;
  /**
   * 頂点や地物の移動なら、動かした頂点の番号の対応。確定したら、共有を外した直後の吸着の抑制も
   * 新しい番号へ移す。移さないと、次に動かしたときに元の相手へすぐ吸着する。吸着で共有になった
   * 分は含めない。
   */
  readonly movedVertexRenames?: ReadonlyMap<VertexId, VertexId>;
  /**
   * 確定したときに、頂点の選択を外す持ち主。形が残る頂点の削除でだけ入る。消えた頂点は確定の
   * 結果に載らず、選択の見直しでは外れない。
   */
  readonly clearVertexOwner?: FeatureId;
  /** 追加なら、新しい地物の ID。確定したら、上位領域を整えられなかったかを確かめるのに使う。 */
  readonly addedFeatureId?: FeatureId;
  /** 面の端をつないで一周の輪郭に書き直した追加なら、その地物。確定したら知らせる。 */
  readonly endsJoinedIn?: FeatureId;
  /** その追加で両極を結ぶ広い側の輪をつないだか。 */
  readonly poleSpanJoined?: true;
  readonly croppedIn?: FeatureId;
  /** 追加・分割・穴あけ・結合で新しくできる地物。解決した後、どの年にも無ければ結果のメッセージに含める。 */
  readonly createdIds?: readonly FeatureId[];
}

/** 止まっている確定と、記録した後に右サイドバーの入力を片づける口。 */
export type ConflictPending = PausedConflict & DraftFollowUp;

/**
 * ［適用］を押した時点の状態を記録し、その後の変化だけを古いとみなすための関数。重なりの解決を
 * 開くすべての呼び出し元から渡す。無いと、断られた選び方を覚える案内が出ない。
 */
export function captureCurrentFor(
  store: ReturnType<typeof createSessionStore<DomainRoot>>,
): () => () => boolean {
  return (): (() => boolean) => {
    const captured = store.getState();
    // 計算中の年の判定が許す、同じ粒度・年月日への書き込みでは結果を捨てない。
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
  /** 断られた選び方を覚えるための照合の口。移動の入口でも必ず渡す。 */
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
 * 小さな地図に出す、重なりの相手の形を、重なりの年で引く。末端地物の形を引けなければ、
 * 重なりの形を代わりに使う。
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
  /** 選んだ結果、どの年にも存在しなくなる上位領域のメッセージ（記録する前の確認に出す）。 */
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
  // 追加の保存中に頼まれて行わなかった操作を知らせる。パネルが出ている間に表示すると結果の文に
  // 上書きされるので、閉じるときに後ろへ続ける。
  const announceUnperformedRequest = useCallback(
    (state: ConflictPending | null) => {
      if (state?.unperformedRequest === undefined) return;
      statusMessageStoreRef.current?.noticeAfter(ADD_STRINGS.saveNavigationNotApplied(state.unperformedRequest));
    },
    [statusMessageStoreRef],
  );

  // ツールをいったん外して選び直し、下書きを捨てる。確定で選んだ地物は残す。外すときと選び直すときの
  // 両方に選択を渡すので、空の選択が途中で画面に出ない。
  const reArmActiveTool = useCallback(() => {
    const s = store.getState();
    const tool = s.activeTool;
    const retained = s.selection;
    s.setActiveTool(null, retained);
    queueMicrotask(() => {
      store.getState().setActiveTool(tool, retained);
    });
  }, [store]);

  // 小さな地図に出す形を取得する関数を作る。確定済みの根ではなく、重なりを調べた仮の根から
  // 取得する。繰り返し呼び出すときは、前回の結果で削った形が出る。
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
      // 基準は、パネルを開いた時点ではなく［適用］を押した時点で取得する。開いている間の無関係な
      // 変化で古い状態とみなされると、やり直しがずっと失敗する。
      const captureCurrent = captureCurrentFor(store);
      setConflictState({
        pending: result,
        applyResolutionsWithProgress: hostBootstrap.applyResolutionsWithProgressFor(proposal),
        captureCurrent,
        pausedTool: true,
        drawnShape: true,
        anchorTime: proposal.anchorTime,
        preference: { featureId: proposal.featureId },
        // 板を通った確定も、追加の確定と同じ入口を通す。
        addedFeatureId: proposal.featureId,
        ...(proposal.snapshot.endsJoined === true ? { endsJoinedIn: proposal.featureId } : {}),
        ...(proposal.snapshot.poleSpanJoined ? { poleSpanJoined: true } : {}),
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
      // 確定したら、元の地物を引き継ぐ片を選ぶ。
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
      // 確定したら、結合でできた地物を選ぶ。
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
      // 確定したら、所属を変えた地物を選ぶ。
      const targetId = proposal.snapshot.targetIds[0];
      setConflictState({
        pending: result,
        applyResolutionsWithProgress: reparentBootstrap.applyResolutionsWithProgressFor(proposal),
        captureCurrent: captureCurrentFor(store),
        pausedTool: true,
        drawnShape: false,
        // チェックを対象にした確定だけが、チェックを外す。右サイドバーから 1 件だけ変えたときは
        // 残す。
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
      // 確定したら、編集した面を選ぶ。面ごと消えたときは、選ぶものが無い。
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
              // より新しい年の歴史の錨へは反映しないことを、直接の確定と同じ文で表示する。
              resolvedNote: (after: DomainRoot, done: string) =>
                done + ringEditNotInNewerText(before, after, fid, proposal.anchorTime),
            }
          : {}),
        // やめたら、確定の前の状態へ戻す。打った点は残る。
        resumeTool: { run: resume, text: RESUMED_TEXT.tool },
      });
    },
    [ringEditBootstrap, store],
  );

  const onDrillConflicts = useCallback(
    (result: ProcessResult<DomainRoot>, proposal: EditProposal<DrillEditProposal>, resume: () => void) => {
      if (result.status !== PROCESS_STATUS.ConflictsPending) return;
      // 確定したら、新しくできた地物を選ぶ。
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
   * 何も記録せずに閉じ、止まっていた操作を確定の前の状態へ戻す。`why` は、取りやめたのか、
   * 変更が無かったのか。
   */
  const closeWithoutRecording = useCallback((why: 'cancelled' | 'unchanged') => {
    // やめたことを状態行に表示する。ツールが確定の前へ戻れるなら、初期化せずに戻し、何が
    // 残っているかを表示する。
    const resume = conflictState?.resumeTool;
    statusMessageStoreRef.current?.notice((resume?.text ?? RESOLVED_STRINGS)[why]);
    announceUnperformedRequest(conflictState);
    setConflictState(null);
    if (resume !== undefined) resume.run();
    else if (conflictState?.pausedTool === true) reArmActiveTool();
  }, [reArmActiveTool, announceUnperformedRequest, conflictState]);

  const recordResolved = useCallback(
    (result: ProcessResult<DomainRoot>, answered: readonly Conflict[]) => {
      // 結果が元の記録と同じなら、履歴に積まない。
      if (result.status === PROCESS_STATUS.Committed && sameRecords(store.getState().domain, result.state, false)) {
        closeWithoutRecording('unchanged');
        return;
      }
      // 配色は、止まった提案の年で合わせ直す。
      const conflictAt = conflictState?.anchorTime ?? store.getState().currentTime;
      // 追加なら、上位領域を整えられなかったかを確かめる。
      const addedId = conflictState?.addedFeatureId;
      // 共有解除時の吸着の抑止も新しい番号へ付け替える（直接の確定と同じ順で、記録の前に）。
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
          editedFeatureId: conflictState?.editedFeatureId,
        });
      }
      // 取り消しの名前には、最後に答えた重なりの解決を出す。断られたときの履歴の先頭は別の
      // 操作なので、先頭が変わったときだけ付ける。
      const topAfter = historyRef.current.undoStack.at(-1);
      if (topAfter !== undefined && topAfter !== topBefore) {
        undoFrameLabelsRef.current.rename(topAfter, RESOLVED_STRINGS.undoLabel);
        conflictState?.onCommitted?.();
      }
      // 消した頂点は選択の見直しでは外れないので、記録の後でここで外す。地物の選択は残す。
      const clearOwner = conflictState?.clearVertexOwner;
      if (clearOwner !== undefined && result.status === PROCESS_STATUS.Committed) {
        store.getState().replaceVertexSelection(clearOwner, []);
      }
      // どの重なりを解決したかを状態行に残す。止まっていた操作の名前の後ろに続ける。止まったときの
      // 一覧（`pending.conflicts`）から作ると、2 回目からの質問で答えた組が抜けるので、答えた全部の
      // 組から数える。
      if (result.status === PROCESS_STATUS.Committed && conflictState !== null) {
        const resolvedText = conflictResolvedMessage(answered);
        const done = `${RESULT_STRINGS.done(commandLabelJa(result.command.label))}${SENTENCE_END}`;
        // 上位領域を整えられなかった追加では、後ろの文が「地物を追加しました」から始まるので、
        // 操作の名前は付けない。
        const head = addNote !== null ? '' : conflictState.resolvedNote?.(result.state, done) ?? done;
        const resolved = resolvedText === null ? null : `${head}${resolvedText}`;
        // 上位領域を整えられなかったことは、解決の文が無くても言う。
        const text = addCommitStatusText(resolved, addNote);
        if (text !== null) {
          statusMessageStoreRef.current?.success(text);
          // `recordCommit` が続けた文は上書きしたので、もう一度続ける。
          if (gone !== '') statusMessageStoreRef.current?.noticeAfter(gone);
          const neverCreated = neverCreatedText(conflictState.createdIds ?? [], answered, result.state);
          if (neverCreated !== '') statusMessageStoreRef.current?.noticeAfter(neverCreated);
        }
      }
      // 重なりの解決で形が無くなった追加（`neverCreatedText`）では言わない。
      if (result.status === PROCESS_STATUS.Committed && conflictState?.endsJoinedIn !== undefined &&
          featureByIdAt(result.state, conflictAt, conflictState.endsJoinedIn) !== undefined) {
        statusMessageStoreRef.current?.noticeAfter(conflictState.poleSpanJoined ? APP_STRINGS.addedPoleSpanJoined : APP_STRINGS.addedEndsJoined);
      }
      if (result.status === PROCESS_STATUS.Committed && conflictState?.croppedIn !== undefined &&
          featureByIdAt(result.state, conflictAt, conflictState.croppedIn) !== undefined) {
        statusMessageStoreRef.current?.noticeAfter(APP_STRINGS.addedCropped);
      }
      if (addDepthNote !== null) statusMessageStoreRef.current?.noticeAfter(addDepthNote);
      announceUnperformedRequest(conflictState);
      // 移した先の上位領域の行を、地物一覧で開く。
      if (result.status === PROCESS_STATUS.Committed && conflictState?.movedIds !== undefined) {
        openMovedDestinationsInLedger(store, conflictState.movedIds);
      }
      // 確定したらチェックを外す。ツールを選び直す前に外さないと、存在しない地物を対象に引き継ぐ。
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
      // 入力中の地物が存在しなくなるときは、記録する前に確認する。答えるまでツールは止めておき、
      // ［元の場所に戻る］なら確定の前へ戻す。先にツールを戻すと、描いた点を捨てるかをもう
      // 一度確認することになる。入力そのものを記録する操作と、捨ててよいと答え済みの操作では
      // 確認しない（`DraftSettledReason`）。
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
      getCalendar(domain.settings.calendarId), conflictState.editedFeatureId,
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
