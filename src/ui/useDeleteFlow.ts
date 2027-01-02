// 地物・頂点の削除確認から確定まで。履歴と重なり解決の共有処理は App 側の処理を使う。
import { useCallback, useRef, useState, type MutableRefObject } from 'react';
import type { Command } from '../domain/command/index';
import { PROCESS_STATUS, type ProcessResult, type RejectedResult } from '../domain/consistency/index';
import { featureDisplayName } from '../domain/feature';
import { idToString, type FeatureId } from '../domain/ids';
import type { Calendar } from '../domain/time/calendar';
import type { TimePoint } from '../domain/time/time-point';
import type { RecordCommit } from './commit-ports';
import type { DomainRoot } from './consistency-context';
import type { createVertexDeleteBinding } from './consistency-binding';
import type { StartEditProcess } from './EditProcessHost';
import { forecastDeleteForRoot } from './delete-forecast';
import { tryCreateDeleteFeatureCommandForRoot, type DeleteFeatureCommand } from './delete-feature-command';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS, buildDeleteImpactView, type DeleteImpactView } from './property/index';
import type { PropertyDraftStatusStore } from './property/draft-status';
import { RESULT_STRINGS } from './shell/command-result';
import { deferredIntentStillCurrent, undoRedoIntentStillCurrent } from './shell/deferred-intent';
import { deleteTargetsHeldDrawing, drawingReplacedWhileWaiting, type HeldDrawingTarget } from './shell/draft-selection';
import { readProjectDrawing } from './shell/project-drawing';
import type { StatusMessageStore } from './shell/status-message';
import { APP_STRINGS } from './shell/strings';
import type { createSessionStore, SessionStore } from './state/store';
import { formatTimePoint } from './timeline/time-display';
import { absentSelectionAt } from './tool-bootstraps';
import { captureCurrentFor, type ConflictPending } from './useConflictHandlers';
import { projectedHeldDrawingLoss } from './useToolHost';
import { buildVertexDeletePlan, isVertexDeleteSelection, reappearsAfterSliceDelete, runEditDelete, sliceDeleteEmptiedNotice, type EditDeleteSelection } from './vertex-delete';

type Store = ReturnType<typeof createSessionStore<DomainRoot>>;
type ResolveDeleteImpact = (featureId: FeatureId) => DeleteImpactView;

/** ［削除］の確認を開いている間に App が持つもの（地物と、押した瞬間に数えた影響）。 */
export interface PendingFeatureDelete {
  readonly featureId: FeatureId;
  readonly name: string | null;
  /**
   * 押したときに 1 度だけ算出した影響。描画のたびに計算すると、ダイアログを開いている間、すべての
   * 歴史の錨を調べ続ける。
   */
  readonly view: DeleteImpactView;
  readonly approve: () => void;
}

/** 頂点を消す前の確認を開いている間に App が持つもの。 */
export interface PendingVertexDelete {
  readonly selection: EditDeleteSelection;
  /** 削除する時点（いま見ている時点）。 */
  readonly at: TimePoint;
  /**
   * この削除で、地物そのものが無くなるか。頂点が足りなくなるときだけ真。押したときに
   * `buildVertexDeletePlan` で調べる。
   */
  readonly wholeFeature: boolean;
  readonly shapeKept: boolean;
  /**
   * 地物が無くなるとき、より新しい年の記録で再び存在する年。消すのは、次の歴史の錨の
   * 手前までである。
   */
  readonly reappearsAt: TimePoint | null;
  /** 地物そのものが消えるとき、下位領域を全て失って自動で消える上位領域の予告文。無ければ空。 */
  readonly emptiedNotice: readonly string[];
  readonly approve: () => void;
}

function deleteWouldLoseHeldDrawing(
  before: SessionStore<DomainRoot>,
  featureId: FeatureId,
  command: Command<DomainRoot>,
  held: HeldDrawingTarget | null,
  drawing: ReturnType<typeof readProjectDrawing>,
): boolean {
  return held !== null && deleteTargetsHeldDrawing(featureId, held, before.activeTool, drawing) &&
    projectedHeldDrawingLoss({ ...before, domain: command.execute(before.domain).state }, held);
}

/** 全年削除の確認と確定。右欄の入力と描画中の道具の確認を先に済ませる。 */
export function useFeatureDelete(
  store: Store,
  calendar: Calendar,
  propertyDraftStatus: PropertyDraftStatusStore,
  statusMessageStore: StatusMessageStore,
  endHereDrawingTarget: MutableRefObject<HeldDrawingTarget | null>,
  commitWithPropertyDraftCheck: (
    command: DeleteFeatureCommand, at: TimePoint, onCommitted: () => void,
  ) => void,
) {
  // 確認を待っている地物の削除。Delete キー・右クリック・右サイドバーのどの経路も、同じ
  // `DeleteConfirmDialog` を通す。
  const [pendingDelete, setPendingDelete] = useState<PendingFeatureDelete | null>(null);
  /** 影響の集計は下で定義するので、ref で参照する。 */
  const resolveDeleteImpactRef = useRef<((featureId: FeatureId) => DeleteImpactView) | null>(
    null,
  );

  /** いまの年の地物の名前。存在しなければ null、名前が無ければ ID。 */
  const featureNameOf = useCallback(
    (featureId: FeatureId): string | null => {
      const s = store.getState();
      const feature = featureByIdAt(s.domain, s.currentTime, featureId);
      return feature !== undefined ? featureDisplayName(feature) : null;
    },
    [store],
  );

  /** 確認が済んだ削除を、1 回の取り消しの単位として記録する。対象がもう無ければ何もしない。 */
  const commitFeatureDelete = useCallback(
    (featureId: FeatureId): void => {
      const before = store.getState();
      if (before.refuseEditDuringLoad()) return;
      const name = featureNameOf(featureId);
      // 壊れた記録では構築時に例外が発生することがある。形を無くす確定と同じエラー文を状態行に
      // 表示する。
      const built = tryCreateDeleteFeatureCommandForRoot(before.domain, featureId);
      if (built.kind === 'absent') return;
      if (built.kind === 'refused') {
        statusMessageStore.failure(built.message);
        return;
      }
      const command = built.command;
      const proceed = (): void => {
        commitWithPropertyDraftCheck(command, before.currentTime, () => {
          statusMessageStore.success(RESULT_STRINGS.deleted(name));
        });
      };
      // 削除する地物を対象にしているツールだけに確認する。承認後も下書きは確定まで残す。
      if (deleteWouldLoseHeldDrawing(before, featureId, command, endHereDrawingTarget.current, readProjectDrawing(store))) {
        before.runAfterDraftSettled(() => {
          // コマンドは頼まれた時点の記録に対するもの。ツールの確認を待つ間に記録が変わっていたら
          // 適用しない。
          if (deferredIntentStillCurrent(before, store.getState(),
            () => statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardChangedContext), calendar)) proceed();
        }, true, 'action', true);
      } else proceed();
    },
    [store, calendar, commitWithPropertyDraftCheck, featureNameOf, statusMessageStore, endHereDrawingTarget],
  );

  const requestFeatureDelete = useCallback((featureId: FeatureId) => {
    // 確認を出す前に、対象があるかを確かめる。無ければ確認も出さない。
    const built = tryCreateDeleteFeatureCommandForRoot(store.getState().domain, featureId);
    if (built.kind === 'absent') return;
    if (built.kind === 'refused') {
      statusMessageStore.failure(built.message);
      return;
    }
    const command = built.command;
    const view = resolveDeleteImpactRef.current?.(featureId);
    if (view === undefined) return;
    const before = store.getState();
    const drawing = readProjectDrawing(store);
    const draft = propertyDraftStatus.readReplacementDraft();
    const onChanged = () => statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardChangedContext);
    const held = endHereDrawingTarget.current;
    const heldDrawing = deleteWouldLoseHeldDrawing(before, featureId, command, held, drawing);
    setPendingDelete({ featureId, name: featureNameOf(featureId), view, approve: () => {
      // 戻す・やり直すで確認した削除の影響が変わったかもしれない。古い確認で削除しない。
      const live = store.getState();
      if (!(heldDrawing
        ? deferredIntentStillCurrent(before, live, onChanged, calendar)
        : undoRedoIntentStillCurrent(before, live, onChanged, calendar))) return;
      if (!heldDrawing) {
        commitFeatureDelete(featureId);
        return;
      }
      if (drawingReplacedWhileWaiting(drawing, readProjectDrawing(store)) ||
          propertyDraftStatus.readReplacementDraft() !== draft) {
        onChanged();
        return;
      }
      commitFeatureDelete(featureId);
    } });
  }, [store, propertyDraftStatus, statusMessageStore, endHereDrawingTarget, featureNameOf, commitFeatureDelete, calendar]);
  return { pendingDelete, setPendingDelete, commitFeatureDelete, requestFeatureDelete, featureNameOf, resolveDeleteImpactRef };
}

/** 確定処理を頂点の削除と全年削除へ振り分ける。 */
export function useDeleteFunnel(
  store: Store,
  recordCommit: RecordCommit,
  askBeforeToolCommit: (result: ProcessResult<DomainRoot>, commit: () => void) => boolean,
  startEditProcess: StartEditProcess,
  vertexDeleteBinding: ReturnType<typeof createVertexDeleteBinding>,
  openConflictState: (pending: ConflictPending) => void,
  requestFeatureDelete: (featureId: FeatureId) => void,
  announceEditRejectionRef: MutableRefObject<((result: RejectedResult) => void) | null>,
  announceResult: (text: string) => void,
) {
  const runDeleteFunnel = useCallback(
    (selection: EditDeleteSelection): void => {
      runEditDelete<DomainRoot>(selection, {
        getRoot: () => store.getState().domain,
        getTime: () => store.getState().currentTime,
        startProcess: (proposal, onFinished) => startEditProcess(vertexDeleteBinding, proposal, onFinished),
        recordCommit: (result, preference) => {
          const commit = () => { recordCommit(result, preference, store.getState().currentTime); };
          // 形として成り立たず地物がなくなる削除は、その地物に入力があれば記録の前に確認する。
          if (!askBeforeToolCommit(result, commit)) commit();
        },
        openConflict: (result, proposal, preference, clearVertexOwner, carriedIn) => {
          if (result.status !== PROCESS_STATUS.ConflictsPending) return;
          openConflictState({
            pending: result,
            applyResolutionsWithProgress: vertexDeleteBinding.applyResolutionsWithProgressFor(proposal),
            captureCurrent: captureCurrentFor(store),
            pausedTool: false,
            drawnShape: false,
            // 止まった時点の年を控える。確定するときの年ではなく、提案と同じ年で配色し直すため。
            anchorTime: store.getState().currentTime,
            ...(preference !== undefined ? { preference } : {}),
            // 頂点だけが消えて地物が残るときは、確定で選択を外す持ち主を控える。
            ...(clearVertexOwner !== undefined ? { clearVertexOwner } : {}),
            // より新しい年の記録にも効く削除は、確定の文の前に、どの年まで効いたかを添える。
            resolvedNote: (after, done) => {
              const carried = carriedIn?.(after);
              return carried === undefined
                ? done
                : APP_STRINGS.vertexDeleteCarriedForwardSentence(
                    formatTimePoint(carried.from),
                    formatTimePoint(carried.to),
                    carried.anchorCount,
                  );
            },
          });
        },
        clearVertexSelection: (featureId) =>
          store.getState().replaceVertexSelection(featureId, []),
        deleteFeatureAllAnchors: requestFeatureDelete,
        // 頂点の削除が穴・飛び地の検査で断られたら、理由を状態行へ出す。
        onRejected: (rejected) => announceEditRejectionRef.current?.(rejected),
        // より新しい年の錨にも効いた削除は、どの年まで効いたかを知らせる。
        onCarriedForward: (carried) =>
          announceResult(
            APP_STRINGS.vertexDeleteCarriedForward(
              formatTimePoint(carried.from),
              formatTimePoint(carried.to),
              carried.anchorCount,
            ),
          ),
      });
    },
    [store, recordCommit, askBeforeToolCommit, startEditProcess, vertexDeleteBinding, openConflictState, requestFeatureDelete, announceEditRejectionRef, announceResult],
  );

  return runDeleteFunnel;
}

/** 頂点だけを選んでいる場合の確認と、削除の入口。 */
export function useDeleteRequest(
  store: Store,
  calendar: Calendar,
  statusMessageStore: StatusMessageStore,
  runDeleteFunnel: (selection: EditDeleteSelection) => void,
) {
  /**
   * 確認を待っている頂点の削除。残りの頂点では形が成り立たなくなると、地物ごと消えるので確認を
   * 出す。
   */
  const [pendingVertexDelete, setPendingVertexDelete] = useState<PendingVertexDelete | null>(null);

  /**
   * 削除の入口（Delete キー・編集メニュー・右クリック）。頂点を選んでいるときは確認を挟む。
   * 地物だけのときは、`deleteFeatureAllAnchors` が影響の一覧を出すので、そのまま渡す。
   */
  const requestDelete = useCallback(
    (selection: EditDeleteSelection): void => {
      // 確認ダイアログを出してから読み込みが終わると、新しいデータに適用される。ダイアログを出す
      // 前に拒否する。
      if (store.getState().refuseEditDuringLoad()) return;
      // 年を動かしても選択は保つので、この年に存在しない地物を選んでいることがある。
      // そのときは理由を言って止める。頂点の選択は年を動かすと外れるので、頂点の削除は通す。
      if (!isVertexDeleteSelection(selection)) {
        const s = store.getState();
        const absent = absentSelectionAt(s.domain, selection.activeFeature, s.currentTime, calendar);
        if (absent !== null) {
          statusMessageStore.failure(
            APP_STRINGS.deleteRefusedAbsent(absent.name, formatTimePoint(s.currentTime)),
          );
          return;
        }
      }
      if (isVertexDeleteSelection(selection)) {
        const plan = buildVertexDeletePlan(
          { getRoot: () => store.getState().domain, getTime: () => store.getState().currentTime },
          { ownerFeatureId: selection.vertexOwner, vertexIds: selection.vertexIds },
        );
        if (plan === null) return;
        if (plan.kind === 'refused') {
          // 3 つ以上の面情報が集まる点は消さない（仮決定 28）。確認ダイアログを出す前に理由を
          // 表示する。
          statusMessageStore.failure(plan.message);
          return;
        }
        const s = store.getState();
        setPendingVertexDelete({
          selection,
          at: s.currentTime,
          wholeFeature: plan.kind === 'delete-feature',
          shapeKept: plan.kind === 'survive' && plan.shapeKept,
          reappearsAt:
            plan.kind === 'delete-feature'
              ? reappearsAfterSliceDelete(s.domain, plan.featureId, s.currentTime, calendar)
              : null,
          emptiedNotice:
            plan.kind === 'delete-feature'
              ? sliceDeleteEmptiedNotice(s.domain, plan.featureId, s.currentTime, calendar)
              : [],
          approve: () => {
            // 頂点を戻す・やり直すと、残る頂点が足りるかの判断が変わる。古い影響では削除しない。
            const live = store.getState();
            if (!undoRedoIntentStillCurrent(s, live,
                () => statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardChangedContext), calendar)) return;
            runDeleteFunnel(selection);
          },
        });
        return;
      }
      runDeleteFunnel(selection);
    },
    [runDeleteFunnel, store, statusMessageStore, calendar],
  );

  return { pendingVertexDelete, setPendingVertexDelete, requestDelete };
}

/** 記録上の名前を解決する口が揃った所で影響の集計を結び付ける。 */
export function useResolveDeleteImpact(
  store: Store,
  featureNameOf: (featureId: FeatureId) => string | null,
  recordedNameOf: (featureId: FeatureId) => string | undefined,
  resolveDeleteImpactRef: MutableRefObject<ResolveDeleteImpact | null>,
): ResolveDeleteImpact {
  /**
   * 「すべての年から削除」の前に見せる影響の一覧。確定と同じコマンドの結果から数える。
   * 全部の錨を調べるので、押したときに 1 度だけ呼ぶ。
   */
  const resolveDeleteImpactFor = useCallback(
    (featureId: FeatureId): DeleteImpactView => {
      const s = store.getState();
      return buildDeleteImpactView({
        ...forecastDeleteForRoot(s.domain, featureId),
        targetName: featureNameOf(featureId) ?? idToString(featureId),
        nameOf: (id) => {
          const feature = featureByIdAt(s.domain, s.currentTime, id);
          return feature !== undefined ? featureDisplayName(feature) : recordedNameOf(id) ?? null;
        },
      });
    },
    [store, featureNameOf, recordedNameOf],
  );
  // 上の漏斗から呼べるようにする（宣言の順を入れ替えずに済ませる）。
  resolveDeleteImpactRef.current = resolveDeleteImpactFor;

  return resolveDeleteImpactFor;
}
