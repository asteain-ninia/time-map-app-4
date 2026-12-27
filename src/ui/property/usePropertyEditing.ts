// 右サイドバーのプロパティの編集を確定へ結ぶ hook 2 つ。素性・色・資料の保存と「この年に歴史の錨を作る」
// （usePropertyEditDispatch）、存続期間の編集（useAnchorIntervalDispatch）。組み立て（App.tsx）が呼ぶ。

import { continuesPrevious } from '../../domain/affiliation/dissolved-direct-domain';
import { lostDirectDomainInputs } from '../../domain/affiliation/direct-domain-inputs';
import { aggregatesGoneBetween, visibleRestoredChildren } from '../../domain/affiliation/interval-edit';
import {
  type AnchorIntervalEditDispatch,
  type IntervalCommitHandlers,
  type ImmediateIntervalIntent,
  type IntervalBoundaryIntent,
  type IntervalRejectReason,
  type PropertySaveStep,
  cascadedImpactLines,
  cascadedImpactsFrom,
  cascadedImpactsOf,
  EDIT_PLAN_STRINGS,
  editTimeOf,
  type EditDispatch,
  featureWithEditValues,
  intervalRejectionMessage,
  refusesSavingTogether,
  ANCHOR_INTERVAL_OP,
  PROPERTY_STRINGS,
  RESTORE_PARENT_CHOICE,
  summarizeNames,
  intervalDoneStatus,
  anchorDeleteRefusalMessage,
} from './index';
import { featureByIdAt, featuresAt, liveExistenceIndex } from '../live-lookup';
import type { CascadedEnd } from '../../domain/affiliation/interval-edit';
import { type FeatureId, asVertexId, asRingId, idToString } from '../../domain/ids';
import type { DomainRoot } from '../consistency-context';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { commandLabelJa, RESULT_STRINGS, type UiCommandLabel, UI_COMMAND_LABEL } from '../shell/command-result';
import { createLiveEditBinding } from '../consistency-binding';
import type { TimePoint } from '../../domain/time/time-point';
import { absentSelectionAt, type SharedIdMint } from '../tool-bootstraps';
import type { FeatureSnapshot } from '../../domain/editing/index';
import { createEditProposal, PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/index';
import { formatTimePoint } from '../timeline/time-display';
import { type CommandRefusal, COMMAND_REFUSAL, COMMAND_ID, type CommandRegistry } from '../shell/commands';
import { canEdit } from '../shell/permissions';
import { compare as compareTimePoints } from '../../domain/time/normalized';
import { deferredIntentStillCurrent } from '../shell/deferred-intent';
import { vanishesAt } from './draft-vanish-guard';
import { activeHeldDrawingTarget, type HeldDrawingTarget } from '../shell/draft-selection';
import { rejectionOfThrow } from '../rejection-of-throw';
import { EditRefusedError } from './edit-refusal';
import { removedAnchorChangesText } from './removed-anchor-changes';
import { directDomainInputLines, directDomainInputsGroup } from './direct-domain-inputs-impact';
import { promotedChildrenGroup, promotedChildrenLines } from './promoted-children-impact';
import { PROPERTY_TEXT } from './messages';
import { featureDisplayNameIn } from '../../domain/editing/containing-history';
import { featureDisplayName } from '../../domain/feature';
import { propertyEditLabel } from './edit-label';
import { anchorCreatedText, propertySaveResultText } from './save-result';
import {
  createLiveIntervalBinding,
  editRecordSteps,
  recordEditCommandLabel,
  previewAnchorIntervalForRoot,
  rootAfterSteps,
  intervalChangeOf,
  stepOnAnchorAt,
} from '../consistency-interval-binding';
import { APP_STRINGS, SENTENCE_END } from '../shell/strings';
import { buildUnendConfirmation, extendedIntervalOf } from './unend-confirm';
import { anchorDeleteOutcomeAcross } from './existence-status';
import { createSessionStore } from '../state/store';
import type { Calendar } from '../../domain/time/calendar';
import type { ImpactConfirmDialogProps, ImpactGroup } from '../shell/ImpactConfirmDialog';
import type { StatusMessage, StatusMessageStore } from '../shell/status-message';
import type { PropertyDraftStatusStore } from './draft-status';
import { captureCurrentFor, type ConflictPending } from '../useConflictHandlers';
import type { RecordCommand, RecordCommit } from '../commit-ports';
import type { StartEditProcess } from '../EditProcessHost';

/**
 * 存続期間の編集で一緒に終わる、編集した地物 `featureId` 以外の集約地物。どの年にも存在しなくなるものは、操作の列と
 * 重なりの解決が全部済んだ記録 `after` から数える（途中の姿では残っていた・消えていた上位領域を言い違えない）。
 * ［保存］の前の確認と、確定した後の状態行が通す。
 */
function cascadedOthers(
  root: DomainRoot,
  after: DomainRoot,
  cascaded: readonly CascadedEnd[],
  featureId: FeatureId,
  calendar: Calendar,
): readonly CascadedEnd[] {
  const gone = aggregatesGoneBetween(root.histories, after.histories, featureId, calendar);
  const goneIds = new Set(gone.map((c) => c.featureId));
  return [
    ...cascaded.filter((c) => c.featureId !== featureId && !c.existsNowhere && !goneIds.has(c.featureId)),
    ...gone,
  ];
}

/** {@link IntervalCommitHandlers} に、重なりの解決を通らずに記録したときの受け口を足したもの。 */
export type HostIntervalCommitHandlers = IntervalCommitHandlers & {
  /**
   * 重なりの解決で止まらずに記録した。`onCommitted` の後に呼ぶ。重なりの解決で確定したときの文はその画面の側が
   * 出すので、「この年で終了する」は自分の成功の文をここでだけ出す。
   */
  readonly onRecorded?: () => void;
};

/**
 * 合成ルートが持つ存続期間の編集の口（B131）。戻り値は、呼んだ実行の中で記録まで済んだか。断り・計算の途中・
 * 重なりの解決や確認で止まったときは偽で、結果は受け口へ届く。
 */
export interface HostAnchorIntervalDispatch extends AnchorIntervalEditDispatch {
  dispatchAnchorInterval(intent: ImmediateIntervalIntent, handlers: HostIntervalCommitHandlers): boolean;
  readonly intervalConfirmation?: Omit<ImpactConfirmDialogProps, 'onModalChange'> | null;
}

/** {@link usePropertyEditDispatch} が組み立て（App.tsx）から受け取るもの。 */
export interface PropertyEditDispatchDeps {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly sharedMint: SharedIdMint;
  readonly calendar: Calendar;
  readonly recordCommit: RecordCommit;
  readonly anchorExistsAt: (featureId: FeatureId, at: TimePoint) => boolean;
  readonly statusMessageStore: StatusMessageStore;
  readonly propertyDraftStatus: PropertyDraftStatusStore;
  readonly recordCommand: RecordCommand;
  readonly registry: CommandRegistry;
  /** 作図の道具（輪郭・分割・穴あけ）が対象にしている地物。 */
  readonly heldDrawingTarget: { readonly current: HeldDrawingTarget | null };
  /** 確定の結果の文の控え。この描画で道具から届く破棄の知らせを、後ろへ続けるために置く。 */
  readonly operationResultRef: MutableRefObject<StatusMessage | null>;
}

export interface PropertyEditDispatchHost {
  readonly describeAbsentTarget: (d: DomainRoot, t: TimePoint, id: FeatureId) => { readonly name: string | null } | null;
  readonly requestCreateAnchorHere: (
    featureId: FeatureId,
    at?: TimePoint,
    move?: (afterMove: () => void, discardedDraft?: string) => void,
  ) => void;
  readonly propertyEditDispatch: EditDispatch;
}

export function usePropertyEditDispatch({
  store,
  sharedMint,
  calendar,
  recordCommit,
  anchorExistsAt,
  statusMessageStore,
  propertyDraftStatus,
  recordCommand,
  registry,
  heldDrawingTarget,
  operationResultRef,
}: PropertyEditDispatchDeps): PropertyEditDispatchHost {
  // HB3-14 — attribute editing. The U32 property form's SAVE assembled a
  // PropertyEditIntent and handed it to editDispatch, but the composition root passed
  // NO editDispatch to buildSidebarContent, so save fell to the honest throwing stub
  // (editNotWired) — attribute editing did nothing (教訓 5.7). Wire a real dispatch: it
  // builds the after-state feature (new attributes + color, SAME geometry), wraps it as a
  // U24 {@link FeatureSnapshot} EditProposal at the edit-target anchor time, runs the SAME
  // fixed-order U13 pipeline add/knife/move use (createLiveEditBinding → applyEditProposal),
  // and records ONE U12 undo unit. A Rejected result throws so the form surfaces 保存に失敗
  // rather than a silent no-op (HB-3 honest-failure discipline).
  // 素性の保存は行き先で **意味がまるで違う**（増分 2 / 設計書 §D.3）ので、状態行に出す
  // 操作名も分ける。束ねは label ごとに 1 つずつ作る（label は束ねの生成時に固定される）。
  const propertyEditBindings = useMemo(() => {
    const access = {
      getRoot: () => store.getState().domain,
      // U4 study fix — id minters for the U06 resolution write-back (shared series).
      // A pure attribute edit has unchanged geometry so a conflict is unlikely, but
      // the binding contract (DomainRootAccess) should never hand U13 a pipeline
      // whose resolution arm is structurally dead.
      nextVertexId: () => asVertexId(sharedMint('v')),
      nextRingId: () => asRingId(sharedMint('r')),
    };
    return {
      // 保存の操作名は変えた欄に合わせる（1-11）。束ねは label ごとに 1 つ。
      byLabel: new Map<UiCommandLabel, ReturnType<typeof createLiveEditBinding>>(
        [
          UI_COMMAND_LABEL.Edit,
          UI_COMMAND_LABEL.EditName,
          UI_COMMAND_LABEL.EditKind,
          UI_COMMAND_LABEL.EditReference,
          UI_COMMAND_LABEL.EditColor,
          UI_COMMAND_LABEL.EditNote,
        ].map((label) => [label, createLiveEditBinding(access, label)] as const),
      ),
      createAnchor: createLiveEditBinding(access, UI_COMMAND_LABEL.CreateAnchor),
    };
  }, [store, sharedMint]);
  /**
   * 「この年に歴史の錨を作成」を **鍵盤・メニュー・右クリック・素性欄の 4 経路から同じ 1 本へ
   * 流す**入口（増分 2 の中身 3。教訓 5.13 / 5.30）。
   *
   * **押せない理由を決めるのはこの 1 つの関数だけ**であり、コマンドの `canRun`、鍵盤から
   * 断られたときの理由表示、右クリックの出し分けのすべてがこれを使う（増分 2 の手直し
   * A5。教訓 5.30 過少共有と過剰共有）。戻り値は「断る理由」か null（押せる）。
   * **権限（読むだけ）はここに入れない** — それは permissions.ts の EDITING_COMMANDS が
   * 一括で行う（教訓 5.13。ここに 2 つ目の権限判定を書かない）。
   */
  // 選んだまま存在しない年の地物の名前を引く口。上の帯と、自前の対象欄を持つ道具（所属変更・結ぶ・
  // 分割・穴あけ・輪郭）が同じものを使う（B158）。
  const describeAbsentTarget = useCallback(
    (d: DomainRoot, t: TimePoint, id: FeatureId) => absentSelectionAt(d, id, t, calendar),
    [calendar],
  );

  /**
   * 「この年に歴史の錨を作成」（Ctrl+K, 実装計画 増分 2 の中身 3 / 設計書 §D.3）。
   *
   * **保存ボタンとは別のコマンドである。** 素性欄の保存は `isNoOpEdit` の関門を持ち、
   * 値が同じなら dispatch しない（教訓 5.24: 幽霊の取り消しを作らない）。だから
   * 「1500 年から同じ姿が続くことを記録したい」は保存ボタンでは表せず、専用の経路が
   * 要る（設計書 §O の GPT V6）。中身は「現在時刻の実効スナップショットをそのまま
   * 新しい錨にする」＝ 値を変えない編集案を `applyPastEdit` へ通すことである。
   * 取り消しは 1 手（既存の recordCommit がそのまま 1 単位にする）。
   */
  const createAnchorHere = useCallback(
    (featureId: FeatureId, at: TimePoint): void => {
      const feature = featureByIdAt(store.getState().domain, at, featureId);
      if (feature === undefined) return;
      const snapshot: FeatureSnapshot = { feature, vertices: [] };
      const proposal = createEditProposal(featureId, at, snapshot);
      const result = propertyEditBindings.createAnchor.startProcess(proposal);
      if (result.status === PROCESS_STATUS.Committed) {
        recordCommit(result, { featureId }, at);
      }
    },
    [store, propertyEditBindings, recordCommit],
  );

  const createAnchorRefusalFor = useCallback(
    (featureId: FeatureId | null, at = store.getState().currentTime): string | null => {
      if (featureId === null) return EDIT_PLAN_STRINGS.createAnchorHereNoTarget;
      // 選んだまま存在しない年（B26）。その年の姿が無いので、写して錨を作れない。旧版は Ctrl+K と
      // レールの右クリックが何も言わずに終わっていた。
      if (featureByIdAt(store.getState().domain, at, featureId) === undefined) {
        return EDIT_PLAN_STRINGS.createAnchorHereAbsent(formatTimePoint(at));
      }
      if (anchorExistsAt(featureId, at)) {
        return EDIT_PLAN_STRINGS.createAnchorHereDisabledReason(formatTimePoint(at));
      }
      return null;
    },
    [store, anchorExistsAt],
  );

  /**
   * 断った理由を状態行へ出す（設計書 §H.5「次の一手を見せる」）。**鍵盤から押しても
   * 素性欄から押しても同じ文が出る**（バグ狩り #2 / 反証 F5: Ctrl+K が黙って終わっていた）。
   */
  const reportCreateAnchorRefusal = useCallback(
    (reason: CommandRefusal): void => {
      if (reason === COMMAND_REFUSAL.ViewOnly) {
        statusMessageStore.failure(EDIT_PLAN_STRINGS.createAnchorHereViewOnly);
        return;
      }
      statusMessageStore.failure(
        createAnchorRefusalFor(store.getState().selection.activeFeature) ??
          EDIT_PLAN_STRINGS.createAnchorHereNoTarget,
      );
    },
    [store, statusMessageStore, createAnchorRefusalFor],
  );

  // 道具の［破棄する］は点列を消しても、その描画が反映されるまでは時刻移動の関門が
  // 確認中のまま。レールからの移動は描画の反映後に、一度だけ既存の関門へ通す。
  const [pendingAnchorMove, setPendingAnchorMove] = useState<(() => void) | null>(null);
  useEffect(() => {
    if (pendingAnchorMove === null) return;
    setPendingAnchorMove(null);
    pendingAnchorMove();
  }, [pendingAnchorMove]);

  /**
   * 素性欄のボタン・右クリック・メニューからの入口。**可否を確かめてから選択を動かす**
   * （反証 F10: 先に選択を移していたので、断られたときだけ選択が動いて戻らなかった）。
   */
  const requestCreateAnchorHere = useCallback(
    (
      featureId: FeatureId,
      at = store.getState().currentTime,
      move?: (afterMove: () => void, discardedDraft?: string) => void,
    ): void => {
      const refusal = createAnchorRefusalFor(featureId, at);
      if (refusal !== null) {
        statusMessageStore.failure(refusal);
        return;
      }
      const before = store.getState();
      const { activeFeature, activeTool } = before;
      const create = (closeDrawingTool: boolean, discardedDraft?: string): void => {
        const commit = (): void => {
          const live = store.getState();
          if (!canEdit(live.mode) || live.activeFeature !== activeFeature) return;
          // 年の移動を挟む入口では、移った先の年（at）にいるのが正しい。
          if (!deferredIntentStillCurrent({ ...before, currentTime: at }, live,
            () => statusMessageStore.failure(EDIT_PLAN_STRINGS.createAnchorHereChangedContext), calendar)) return;
          const reason = createAnchorRefusalFor(featureId, at);
          if (reason !== null) {
            statusMessageStore.failure(reason);
            return;
          }
          // 別の地物への移動が確定して初めて、元の作図道具を外す。ツールバーで道具を解除したときと同じ扱いにして、
          // 確認しない点数の描きかけも、破棄したことを知らせる。
          if (closeDrawingTool && live.activeTool === activeTool) live.setActiveTool(null, undefined, 'toolbar');
          live.setActiveFeature(featureId);
          const root = store.getState().domain;
          createAnchorHere(featureId, editTimeOf(at));
          // 時間軸の入口は年移動の添え書きが保持する。ほかの入口は確定の文に続ける。
          if (move === undefined && store.getState().domain !== root) {
            if (discardedDraft !== undefined && discardedDraft !== '') statusMessageStore.noticeAfter(discardedDraft);
            // 確認の出ない少ない点数の描画は、この後の描画でツールが手放して知らせる。
            operationResultRef.current = statusMessageStore.get();
          }
        };
        if (move === undefined) commit();
        else setPendingAnchorMove(() => () => {
          if (stillValid()) move(commit, discardedDraft);
        });
      };
      const stillValid = (): boolean => {
        const live = store.getState();
        if (live.refuseEditDuringLoad()) return false;
        if (!canEdit(live.mode)) {
          statusMessageStore.failure(EDIT_PLAN_STRINGS.createAnchorHereViewOnly);
          return false;
        }
        if (!deferredIntentStillCurrent(before, live,
          () => statusMessageStore.failure(EDIT_PLAN_STRINGS.createAnchorHereChangedContext), calendar)) return false;
        const reason = createAnchorRefusalFor(featureId, at);
        if (reason === null) return true;
        statusMessageStore.failure(reason);
        return false;
      };
      // 道具で「続ける」なら、この先へ進まず素性欄にも触れない。
      store.getState().runAfterDraftSettled((discardedDraft) => {
        // 作図の道具が別の地物を対象にしているなら、描きかけの有無によらず外す。残すと、選択は作った地物なのに、
        // 続けて描いた形は元の対象に入る（B385）。
        const held = activeHeldDrawingTarget(heldDrawingTarget.current, activeTool);
        const closeDrawingTool = held !== null && held.id !== featureId;
        if (!stillValid()) return;
        const owner = propertyDraftStatus.get();
        if (owner !== null && propertyDraftStatus.askBeforeChange(owner, () => {
          if (stillValid()) create(closeDrawingTool, discardedDraft);
        })) return;
        create(closeDrawingTool, discardedDraft);
      }, true, 'action');
    },
    [store, createAnchorHere, statusMessageStore, createAnchorRefusalFor, propertyDraftStatus, calendar, heldDrawingTarget, operationResultRef],
  );

  /**
   * 素性の保存（増分 2）。**編集時刻は現在時刻**で、パネルが `editTimeOf` を通して渡してくる
   * （設計書 §D.3 / 裁定 §N-2 の (A)）。保存の対象は名前・種別ラベル・参照名・見た目・
   * 作業メモ（§C.6）で、1 回の押下＝1 つの取り消し単位に収まる。
   */
  const propertyEditDispatch = useMemo<EditDispatch>(
    () => ({
      dispatchEdit: (intent) => {
        const feature = featuresAt(store.getState().domain, intent.editTime).find(
          (f) => f.id === intent.featureId,
        );
        if (feature === undefined) {
          throw new EditRefusedError(PROPERTY_TEXT.editTargetMissingAtTime);
        }
        const nextFeature = featureWithEditValues(feature, intent.attributes);
        // Attribute / style edit: geometry is unchanged, so no vertex body moves.
        const snapshot: FeatureSnapshot = { feature: nextFeature, vertices: [] };
        const proposal = createEditProposal(intent.featureId, intent.editTime, snapshot);
        const binding = propertyEditBindings.byLabel.get(propertyEditLabel(feature, nextFeature));
        if (binding === undefined) throw new EditRefusedError(PROPERTY_TEXT.attributeEditFailed);
        const before = store.getState().domain;
        const result = binding.startProcess(proposal);
        if (result.status === PROCESS_STATUS.Committed) {
          // fr100: the recolor anchors at intent.editTime (コマンドの時刻).
          if (!recordCommand(result.command, { featureId: intent.featureId }, intent.editTime)) return;
          // recordCommand は「名前の変更を行いました」まで出す。その年に錨ができたかは保存の前後の根で
          // 確かめ、できたときだけ後ろに続ける（B172）。操作名は変えないので、取り消しの文はそのまま。
          statusMessageStore.success(
            propertySaveResultText({
              before,
              after: store.getState().domain,
              featureId: intent.featureId,
              at: intent.editTime,
              calendar,
              label: result.command.label,
            }),
          );
          return;
        }
        if (result.status === PROCESS_STATUS.Rejected) {
          throw new EditRefusedError(result.message);
        }
        // detectSpatial=[] for the edit binding, so a pure attribute edit never reaches
        // ConflictsPending; surface honestly if it somehow does (never a silent success).
        throw new EditRefusedError(PROPERTY_TEXT.attributeEditFailed);
      },
    }),
    [store, propertyEditBindings, recordCommand, statusMessageStore, calendar],
  );

  // FR-85 — the プロパティタブ「地物を削除」button. The {@link DeleteFeatureButton}
  // component + the U31 delete command both existed and were unit-tested, but the button
  // was NEVER mounted in the live property panel — only the 編集メニュー / Delete キー
  // reached COMMAND_ID.EditDelete (see the EditDelete handler above, which itself notes
  // "(future) プロパティ削除ボタン"). Same wiring-gap class as HB3-11/HB3-14 (教訓 5.7
  // ロジックはあるが UI から呼ばれない). Wire the button through the SAME pure
  // createDeleteFeatureCommandForRoot path the menu/Delete-key use (single delete truth
  // source, 教訓 5.30): it deletes the shown feature across 全錨 as ONE undo unit, and an
  // absent target builds no command (no幽霊 entry, 教訓 5.24). Undo restores it.
  // 素性欄のボタンは自分で確認ダイアログを出してから呼ぶので、ここは合流点だけを呼ぶ
  // （3 経路とも同じ `DeleteConfirmDialog` と同じ結果の文言を通る = A8）。
  // 増分 2 の中身 3 — 「この年に歴史の錨を作成」（Ctrl+K）の登録。保存ボタンとは別の
  // コマンドで、**値を変えていなくても錨を 1 本増やす**（素性欄の `isNoOpEdit` に飲まれない）。
  // 押せるのは「地物を選んでいて」かつ「現在時刻にまだ錨が無い」ときだけで、既にある年で
  // 押しても何も増えない（幽霊の取り消しを作らない、教訓 5.24）。読むだけでの防ぐは permissions.ts の
  // EDITING_COMMANDS が一括で行う（教訓 5.13 — ここに 2 つ目の判定を書かない）。
  useEffect(() => {
    registry.register(COMMAND_ID.EditCreateAnchorHere, {
      run: () => {
        const live = store.getState();
        const featureId = live.selection.activeFeature;
        if (featureId === null) return;
        requestCreateAnchorHere(featureId, live.currentTime);
      },
      // 可否は `createAnchorRefusalFor` 1 本に寄せた（増分 2 の手直し A5）。ここに
      // 2 つ目の判定を書かない（教訓 5.30）。
      canRun: () => createAnchorRefusalFor(store.getState().selection.activeFeature) === null,
      // **黙って終わらせない。** 鍵盤（Ctrl+K）から断られたときも、素性欄のボタンや
      // 右クリックと同じ文が状態行に出る（バグ狩り #2 / 反証 F5）。
      onRefused: reportCreateAnchorRefusal,
    });
    return () => {
      registry.unregister(COMMAND_ID.EditCreateAnchorHere);
    };
  }, [registry, store, requestCreateAnchorHere, createAnchorRefusalFor, reportCreateAnchorRefusal]);
  return {
    describeAbsentTarget,
    requestCreateAnchorHere,
    propertyEditDispatch,
  };
}

/** {@link useAnchorIntervalDispatch} が組み立て（App.tsx）から受け取るもの。 */
export interface AnchorIntervalDispatchDeps {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly sharedMint: SharedIdMint;
  readonly calendar: Calendar;
  readonly statusMessageStore: StatusMessageStore;
  readonly propertyDraftStatus: PropertyDraftStatusStore;
  readonly setConflictState: Dispatch<SetStateAction<ConflictPending | null>>;
  readonly recordCommand: RecordCommand;
  /** 確定の計算を始める口。長い計算は区切って進み、結果はあとから届く（B490）。 */
  readonly startEditProcess: StartEditProcess;
  readonly anchorIntervalDispatchRef: MutableRefObject<HostAnchorIntervalDispatch | null>;
}

/** 終わりを外す・延ばす前の確認に出すものと、答えを持たせた同じ操作。 */
interface IntervalQuestion {
  readonly view: Omit<ImpactConfirmDialogProps, 'onModalChange' | 'onCancel' | 'onConfirm'>;
  readonly approve: (choice?: string) => IntervalBoundaryIntent;
}

/**
 * 終わりを外す・延ばす前の確認（復活裁定 3・4）。言うことが無い・空打ちが断る形なら null（断りは確定が言う）。
 * `savedRootOf` は、この操作を渡した内容に替えて［保存］の操作を全部当てた根。同じ［保存］で開始年も変えると、
 * この操作だけを当てた根とは存在する年が違うので、確認の年はこちらから数える。断られる保存なら null。
 */
function unendQuestion(
  root: DomainRoot,
  intent: Extract<IntervalBoundaryIntent, { readonly op: typeof ANCHOR_INTERVAL_OP.SetEnd }>,
  calendar: Calendar,
  savedRootOf: (approved: IntervalBoundaryIntent) => DomainRoot | null,
): IntervalQuestion | null {
  if (intent.approvedUnend === true) return null;
  const ownEntries = root.histories.find((h) => h.featureId === intent.featureId)?.series.entries;
  const ownIndex = ownEntries?.findIndex((e) => e.anchor.id === intent.anchorId) ?? -1;
  const extending =
    ownEntries !== undefined &&
    extendedIntervalOf(ownEntries, ownIndex, intent.newEnd, calendar) !== null;
  const preview = extending
    ? previewAnchorIntervalForRoot(root, {
        ...intent,
        restoreParentChoice: RESTORE_PARENT_CHOICE.Original,
      })
    : null;
  if (preview === null || !preview.ok) return null;
  const approve = (choice?: string): IntervalBoundaryIntent => ({
    ...intent,
    approvedUnend: true,
    ...(choice === RESTORE_PARENT_CHOICE.Later || choice === RESTORE_PARENT_CHOICE.Original
      ? { restoreParentChoice: choice }
      : {}),
  });
  const originalRoot = savedRootOf(approve(RESTORE_PARENT_CHOICE.Original)) ?? preview.finalState;
  // 名前引きは空打ち結果ごとに作る（選択ごとの材料で空打ち結果が違うため）。
  const nameAtFor =
    (previewState: DomainRoot) =>
    (id: FeatureId, at: TimePoint): string => {
      const present = featureByIdAt(root, at, id) ?? featureByIdAt(previewState, at, id);
      // その年に居て名前が無ければ id で呼ぶ（仮決定 74）。居なければ記録から引く。
      if (present !== undefined) return featureDisplayName(present);
      return (
        featureDisplayNameIn(previewState.histories, id, at, calendar) ??
        featureDisplayNameIn(root.histories, id, at, calendar) ??
        idToString(id)
      );
    };
  const material = buildUnendConfirmation({
    histories: root.histories,
    previewHistories: originalRoot.histories,
    intent: { ...intent, restoreParentChoice: RESTORE_PARENT_CHOICE.Original },
    calendar,
    nameAt: nameAtFor(originalRoot),
  });
  // 後の記録の所属を選ばせる形では、後の所属でも空打ちして材料を作り、
  // 選択肢ごとに持たせる。板は選んでいるほうの材料を出すので、文と確定が合う。
  // 後の所属の空打ちが断られる形（早め先が自分の下位領域で循環になる等）は、
  // その選択肢を選んだときに実行できない理由を出す。
  let choices = material?.choices;
  if (material !== null && choices !== undefined) {
    const laterIntent = { ...intent, restoreParentChoice: RESTORE_PARENT_CHOICE.Later };
    const laterPreview = previewAnchorIntervalForRoot(root, laterIntent);
    const laterRoot = laterPreview.ok
      ? savedRootOf(approve(RESTORE_PARENT_CHOICE.Later)) ?? laterPreview.finalState
      : null;
    const laterMaterial = laterRoot === null
      ? null
      : buildUnendConfirmation({
          histories: root.histories,
          previewHistories: laterRoot.histories,
          intent: laterIntent,
          calendar,
          nameAt: nameAtFor(laterRoot),
        });
    choices = {
      ...choices,
      options: choices.options.map((option) =>
        option.value === RESTORE_PARENT_CHOICE.Later
          ? {
              ...option,
              groups: laterMaterial?.groups ?? material.groups,
              blockedReason: laterPreview.ok
                ? null
                : intervalRejectionMessage(laterPreview.reason),
            }
          : { ...option, groups: material.groups, blockedReason: null },
      ),
    };
  }
  if (material === null) return null;
  return {
    view: {
      testIdPrefix: 'anchor-unend-impact',
      title:
        intent.newEnd === null
          ? PROPERTY_STRINGS.unendTitleClear
          : PROPERTY_STRINGS.unendTitleExtend,
      groups: material.groups,
      ...(choices === undefined ? {} : { choices }),
      confirmLabel:
        intent.newEnd === null
          ? PROPERTY_STRINGS.intervalClearEndLabel
          : PROPERTY_STRINGS.unendConfirmExtend,
      cancelLabel: PROPERTY_STRINGS.unendCancel,
      note: PROPERTY_STRINGS.impactUndoNote,
    },
    approve,
  };
}

/** `steps[k]` を当てる直前の根。手前の操作が断られるなら、その理由。 */
function rootBeforeStep(
  root: DomainRoot,
  steps: Parameters<typeof editRecordSteps>[1],
  k: number,
): ReturnType<typeof rootAfterSteps> {
  return k === 0 ? { ok: true, root } : rootAfterSteps(root, steps.slice(0, k));
}

/** `steps` の中に、存続期間の操作 `op` があるか。 */
const hasOp = (steps: readonly (ImmediateIntervalIntent | PropertySaveStep)[], op: ImmediateIntervalIntent['op']): boolean =>
  steps.some((s) => 'op' in s && s.op === op);

/** 確定の手続きの断り `message` に、歴史の錨の削除と［保存］のどちらの断りかを付ける（B914）。 */
function refusalText(steps: readonly (ImmediateIntervalIntent | PropertySaveStep)[], message: string): string {
  if (hasOp(steps, ANCHOR_INTERVAL_OP.EndHere)) return message;
  return `${hasOp(steps, ANCHOR_INTERVAL_OP.Delete) ? PROPERTY_STRINGS.anchorDeleteFailedPrefix : PROPERTY_STRINGS.saveFailedPrefix}${message}`;
}

/** 記録を変えられない理由の文。歴史の錨の削除なら、頭を削除の断りにする（B914）。 */
function refusalReasonText(steps: readonly (ImmediateIntervalIntent | PropertySaveStep)[], reason: IntervalRejectReason): string {
  return hasOp(steps, ANCHOR_INTERVAL_OP.Delete)
    ? intervalRejectionMessage(reason, PROPERTY_STRINGS.anchorDeleteFailedPrefix)
    : intervalRejectionMessage(reason);
}

/** `run` を走らせる。例外は断りの文に変えて受け口へ渡し、`undefined` を返す。 */
function refusingOnThrow<T>(onRefused: IntervalCommitHandlers['onRefused'], run: () => T): T | undefined {
  try {
    return run();
  } catch (err) {
    onRefused(rejectionOfThrow(err).message);
    return undefined;
  }
}

/** 歴史の錨を消すと、入力している地物 `owner` が、見ている年 `at` に存在しなくなるか（戻る先が無くなる）。 */
function deleteLosesDraft(root: DomainRoot, intent: ImmediateIntervalIntent, owner: FeatureId, at: TimePoint): boolean {
  const preview = previewAnchorIntervalForRoot(root, intent);
  return preview.ok && vanishesAt(root, preview.finalState, owner, at);
}

export function useAnchorIntervalDispatch({
  store,
  sharedMint,
  calendar,
  statusMessageStore,
  propertyDraftStatus,
  setConflictState,
  recordCommand,
  startEditProcess,
  anchorIntervalDispatchRef,
}: AnchorIntervalDispatchDeps): HostAnchorIntervalDispatch {
  const [intervalConfirmation, setIntervalConfirmation] = useState<Exclude<HostAnchorIntervalDispatch['intervalConfirmation'], undefined>>(null);
  // 確認を出しているか。答えた直後に同じ保存を続けて次の確認を出すので、描き直しを待つ state では読まない。
  const askingRef = useRef(false);
  // HB3-12 — 地物の存続期間編集. The U09 ops (changeStart / setEnd / deleteAnchor) that
  // move WHEN a feature appears / disappears on the time axis existed + were unit-tested,
  // but NOTHING called them (教訓 5.7 配線漏れ): the property panel showed存続期間 bars
  // read-only, and editing 開始年/終了年 only stored cosmetic snapshot attributes — they
  // never drove the actual anchor interval, so a feature could not be made to (dis)appear
  // at a different time. Wire the property panel's存続期間 intent through the SAME
  // whole-state-swap command path 全錨 delete uses (single command truth source, 教訓
  // 5.30): {@link createLiveIntervalBinding} runs the right U09 op on the
  // feature's series and records ONE undo unit; selection re-resolves against the new
  // interval (a feature whose start moved past the current time drops out, just like a
  // time move, 教訓 5.11). A REJECTED op (sole-anchor delete INV-5, start≥end, …) throws
  // the domain's own testable reason so the panel surfaces it honestly (no silent no-op,
  // HB-3 honest-failure discipline) and pushes NO command (no幽霊 undo entry, 教訓 5.24).
  // B131: 記録する前に、ほかの編集と同じ確定の手続き（後の年の重なり・共有頂点の座標の食い違い）を通す。
  // 束ねは 1 本で、素性欄の存続期間の欄・「この年で終了する」・時刻レールの右クリックが全部ここを通る。
  const intervalBinding = useMemo(
    () =>
      createLiveIntervalBinding({
        getRoot: () => store.getState().domain,
        // 板で削った形を書き戻すときの id（ほかの束ねと同じ通し番号）。
        nextVertexId: () => asVertexId(sharedMint('v')),
        nextRingId: () => asRingId(sharedMint('r')),
      }),
    [store, sharedMint],
  );
  /**
   * 操作を順に当てて、1 つの取り消し単位として確定する。長い計算は区切って進み、結果はあとから受け口へ届く。
   * 呼んだ実行の中で記録まで済めば真を返す。重なりの解決で止まったら、その画面の確定が文を出し、`onCommitted` を呼ぶ。
   * `edited` は、いまの根に同じ操作を当てた結果が手元にあるときに渡す。
   */
  const commitSteps = useCallback(
    (
      steps: readonly (ImmediateIntervalIntent | PropertySaveStep)[],
      handlers: HostIntervalCommitHandlers,
      edited?: ReturnType<typeof editRecordSteps>,
    ): boolean => refusingOnThrow((message) => handlers.onRefused(refusalText(steps, message)), () => {
      const { onCommitted, draftSettled, onRecorded, onRefused } = handlers;
      const root = store.getState().domain;
      const [{ featureId }] = steps as [(typeof steps)[number]];
      // 手続きの断り: 読み込みの間（B120）と、共有頂点の座標の食い違い（B131）。状態行でも言う。
      const refuse = (message: string): void => {
        const text = refusalText(steps, message);
        statusMessageStore.failure(text);
        onRefused(text);
      };
      const prepared = intervalBinding.prepare(steps, edited);
      if (!prepared.ok) {
        const { reason, alone } = prepared;
        if (alone === undefined) onRefused(refusalReasonText(steps, reason));
        else startEditProcess(intervalBinding, alone, (result) => {
          if (result === undefined) return;
          if (result.status === PROCESS_STATUS.Rejected) refuse(result.message);
          else onRefused(refusalReasonText(steps, reason));
        });
        return false;
      }
      const { proposal, cascaded, restored, leafPeriods, recolored, recolorAt, undoLabelAt } = prepared;
      const label = recordEditCommandLabel(steps);
      const deleteDone = label === UI_COMMAND_LABEL.DeleteAnchor ? RESULT_STRINGS.done(commandLabelJa(label)) + SENTENCE_END : null;
      // **黙らない**（手直し 3 回目 / 締め D）: 存続期間の欄の編集で、下位領域を全て失った
      // 集約地物が一緒に終わったら、名前と年を状態行に出す。「この年で終了する」は
      // 呼び手（`commitEndHere`）が同じことを自分の文に含めるので、ここでは言わない。
      // 重なりの解決で確定したとき（`resolved`）は、どの年にも存在しなくなった集約地物を、どの道具とも同じ所
      // （`useConflictHandlers.ts` の `onConflictCommitted`）が言うので、ここでは言わない。
      const cascadeStatus = (live: DomainRoot, resolved = false): string | null => {
        if (steps.some((s) => 'op' in s && s.op === ANCHOR_INTERVAL_OP.EndHere)) return null;
        // 名前は、終わった年には居ないこともある（延ばした期間の途中で下位領域が全部終わり、編集した
        // 上位領域自身がその年で終わる形。5 回目の 1-1）ので、その年で引けなければ記録のどこかから引く。
        const nameAt = (id: FeatureId, at: TimePoint): string => {
          const present = featureByIdAt(root, at, id) ?? featureByIdAt(live, at, id);
          // その年に居て名前が無ければ id で呼ぶ（仮決定 74）。居なければ記録から引く決まりの 1 本で。
          if (present !== undefined) return featureDisplayName(present);
          return (
            featureDisplayNameIn(live.histories, id, at, calendar) ??
            featureDisplayNameIn(root.histories, id, at, calendar) ??
            idToString(id)
          );
        };
        // 終わらせた上位領域の終わりを外す・後ろへ延ばして、下位領域を元の所属へ戻した（5 回目の 1-1）。
        // 「下位領域 n 件は、この年から最上位になります」の対で、戻した件数と年を言う。
        // 戻った年が違う子（途切れの後に現れた子）は年ごとに分けて言う（GPT の審査 4）。
        const byYear = new Map<string, { readonly from: TimePoint; names: string[]; count: number }>();
        for (const { featureId: childId, from } of visibleRestoredChildren(live.histories, featureId, restored, calendar)) {
          const key = formatTimePoint(from);
          const group = byYear.get(key) ?? { from, names: [], count: 0 };
          group.count += 1;
          const name = nameAt(childId, from);
          if (name !== '') group.names.push(name);
          byYear.set(key, group);
        }
        const restoredStatus =
          byYear.size === 0
            ? null
            : [...byYear.entries()]
                .sort((a, b) => compareTimePoints(a[1].from, b[1].from, calendar))
                .map(([year, g], k) => {
                  const sentence = PROPERTY_STRINGS.intervalRestored(g.count, summarizeNames(g.names), year);
                  // 2 文目からは頭の「存続期間を変えました。」を繰り返さない。
                  return k === 0 ? sentence : sentence.slice(PROPERTY_STRINGS.intervalChanged.length);
                })
                .join('');
        // 末端地物にした区間（B74）・ほかの集約地物が一緒に終わった文を、
        // 決まった順に続ける（`intervalDoneStatus`）。ほかの集約地物は、押す前のダイアログと同じ材料から言う（終わる年・
        // どの年にも存在しなくなるか・再び現れる年。バグ狩り hunt6 の F4 の審査）。
        const status = intervalDoneStatus(
          {
            restoredStatus,
            leafPeriods,
            others: cascadedImpactsFrom(
              cascadedOthers(root, live, cascaded, featureId, calendar).filter((c) => !resolved || !c.existsNowhere),
              nameAt,
            ),
          },
          calendar,
        );
        // 影響の文はそのままに、錨の削除だけは存続期間の保存と別の名前で言う。
        return status === null || deleteDone === null ? status : status.replace(PROPERTY_STRINGS.intervalChanged, deleteDone);
      };
      // 名前などを一緒に保存したときの、保存の文（その年に錨ができたか。B172）の材料。
      const savedAt = steps.findIndex((s) => !('op' in s));
      const saved = steps[savedAt];
      const savedInput = (live: DomainRoot) => {
        if (saved === undefined || !('editTime' in saved)) return null;
        const prior = rootBeforeStep(root, steps, savedAt);
        return prior.ok ? { before: prior.root, after: live, featureId, at: saved.editTime, calendar } : null;
      };
      const settle = (result: ProcessResult<DomainRoot>): boolean => {
        if (result.status === PROCESS_STATUS.Rejected) {
          refuse(result.message);
          return false;
        }
        if (result.status === PROCESS_STATUS.ConflictsPending) {
          // 後の年で重なる（B131）。ほかの編集と同じ板で止める。確定の文は板の確定が出す。
          setConflictState({
            pending: result,
            applyResolutionsWithProgress: intervalBinding.applyResolutionsWithProgressFor(proposal),
            captureCurrent: captureCurrentFor(store),
            pausedTool: false,
            drawnShape: false,
            anchorTime: recolorAt,
            preference: { featureId },
            recolored,
            resolvedNote: (after, done) => {
              const input = savedInput(after);
              const cascade = cascadeStatus(after, true);
              if (input === null) return cascade ?? done;
              const created = anchorCreatedText(input);
              return `${done}${created === null ? '' : `${created}${SENTENCE_END}`}${cascade ?? ''}`;
            },
            ...(onCommitted === undefined ? {} : { onCommitted, draftSettled }),
          });
          return false;
        }
        const recorded = recordCommand(
          result.command, { featureId }, recolorAt, undoLabelAt, recolored ? result.command : undefined,
        );
        if (!recorded) {
          onRefused(refusalText(steps, APP_STRINGS.editRefusedDuringLoad));
          return false;
        }
        const live = store.getState().domain;
        // 名前などを一緒に保存したら、保存の文に、存続期間の側の文を続ける。
        const input = savedInput(live);
        const status = [
          input === null ? null : propertySaveResultText({ ...input, label: result.command.label }),
          cascadeStatus(live),
        ].filter((text) => text !== null).join(SENTENCE_END);
        if (status !== '') statusMessageStore.success(status);
        onCommitted?.();
        onRecorded?.();
        return true;
      };
      let recorded = false;
      startEditProcess(intervalBinding, proposal, (result) => {
        if (result !== undefined) recorded = refusingOnThrow((message) => onRefused(refusalText(steps, message)), () => settle(result)) === true;
      });
      return recorded;
    }) === true,
    [store, recordCommand, statusMessageStore, intervalBinding, calendar, setConflictState, startEditProcess],
  );
  const anchorIntervalDispatch = useMemo<HostAnchorIntervalDispatch>(
    () => ({
      intervalConfirmation,
      dispatchAnchorInterval: (intent, handlers) => {
        // 消す歴史の錨の存続期間に入力があるか、消すと見ている年に地物が存在しなくなるなら、後では入力の続きが
        // できないので、捨ててよいかを先に聞く。影響の確認が先で、これは承認の後（B385 の順）。それ以外は、確定した
        // 後に編集対象の歴史の錨が替わったときに右サイドバーが聞き、戻れば入力が残る。
        const before = store.getState();
        const draftOwner = propertyDraftStatus.get();
        if (intent.op === ANCHOR_INTERVAL_OP.Delete && draftOwner !== null &&
            (propertyDraftStatus.intervalAnchor() === intent.anchorId ||
              deleteLosesDraft(before.domain, intent, draftOwner, before.currentTime))) {
          const asked = propertyDraftStatus.askBeforeChange(
            draftOwner,
            (discard) => commitSteps([intent], {
              onCommitted: discard,
              draftSettled: 'discardApproved',
              onRefused: (message) => statusMessageStore.failure(message),
            }),
            {
              keepDraftIfRefused: true,
              validateBeforeDiscard: () =>
                deferredIntentStillCurrent(
                  before,
                  store.getState(),
                  () => statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardChangedContext),
                  calendar,
                ),
            },
          );
          if (asked) return false;
        }
        return commitSteps([intent], handlers);
      },
      dispatchPropertySave: (steps, handlers) => refusingOnThrow((message) => handlers.onRefused(refusalText(steps, message)), () => {
        const before = store.getState();
        // 名前などと一緒には保存できない形は、確認に答えても変わらないので、聞く前に断る。断りの文は確定が選ぶ
        // （存続期間だけでも断られるなら、その理由を言う）。下のループは途中の操作までしか当てないので、選べない。
        const whole = editRecordSteps(before.domain, steps);
        if (!whole.ok && refusesSavingTogether(whole.reason)) {
          commitSteps(steps, handlers, whole);
          return;
        }
        // 確認に答えた後の断りは、右サイドバーの欄でなく状態行で言う。
        const afterAsking: IntervalCommitHandlers = {
          ...handlers,
          onRefused: (message) => statusMessageStore.failure(message),
        };
        /** 確認を 1 枚出し、答えたら（記録も入力も変わっていなければ）`proceed` へ進む。取りやめれば何も確定しない。 */
        const ask = (
          view: Omit<ImpactConfirmDialogProps, 'onModalChange' | 'onConfirm' | 'onCancel'>,
          proceed: (choice?: string) => void,
        ): void => {
          if (before.refuseEditDuringLoad() || !canEdit(before.mode) || askingRef.current) return;
          const propertyDraft = propertyDraftStatus.readReplacementDraft();
          let answered = false;
          const close = (): void => {
            answered = true;
            askingRef.current = false;
            setIntervalConfirmation(null);
          };
          askingRef.current = true;
          setIntervalConfirmation({
            ...view,
            onCancel: close,
            onConfirm: (choice) => {
              if (answered) return;
              close();
              const onChanged = () => statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardChangedContext);
              if (!deferredIntentStillCurrent(before, store.getState(), onChanged, calendar)) return;
              if (propertyDraftStatus.readReplacementDraft() !== propertyDraft) {
                onChanged();
                return;
              }
              proceed(choice);
            },
          });
        };
        // 操作の列 `applied` でほかの地物に起きることの一覧。下位領域が最上位になる（B761）・ほかの集約地物が一部の年か
        // 全部の年に存在しなくなる（B374・B765）・直轄領に付けた名前などが無くなる（B380）。断られる保存は確定が理由を言う。
        const impactGroupsOf = (applied: ReturnType<typeof editRecordSteps>): readonly ImpactGroup[] => {
          if (!applied.ok || !steps.some((s) => 'op' in s)) return [];
          const { featureId } = steps[0]!;
          const others = cascadedOthers(before.domain, applied.finalState, applied.cascaded, featureId, calendar);
          const lost = lostDirectDomainInputs(before.domain.histories, applied.finalState.histories, calendar);
          return [
            promotedChildrenGroup(promotedChildrenLines(before.domain, applied.finalState, featureId, calendar)),
            {
              testId: 'cascaded',
              heading: PROPERTY_STRINGS.endHereImpactHeadingCascaded,
              lines: cascadedImpactLines(cascadedImpactsOf(before.domain, others, calendar)),
            },
            directDomainInputsGroup(directDomainInputLines(before.domain, lost, calendar)),
          ];
        };
        // 終わりを外す・延ばす確認が要るなら、その操作の手前まで当てた根で材料を作り、ほかの地物に起きることも同じ
        // 確認で言う（1 回の［保存］で確認は 1 枚だけ。終わりの変更は 1 回の［保存］に 1 つ）。
        const endAt = steps.findIndex((s) => 'op' in s && s.op === ANCHOR_INTERVAL_OP.SetEnd);
        if (endAt >= 0) {
          const prior = rootBeforeStep(before.domain, steps, endAt);
          if (!prior.ok) {
            handlers.onRefused(intervalRejectionMessage(prior.reason));
            return;
          }
          const step = stepOnAnchorAt(prior.root, steps, endAt);
          const savedRootOf = (approvedStep: IntervalBoundaryIntent): DomainRoot | null => {
            const applied = editRecordSteps(before.domain, steps.map((s, i) => (i === endAt ? approvedStep : s)));
            return applied.ok ? applied.finalState : null;
          };
          const question =
            'op' in step && step.op === ANCHOR_INTERVAL_OP.SetEnd
              ? unendQuestion(prior.root, step, calendar, savedRootOf)
              : null;
          if (question !== null) {
            const { view, approve } = question;
            const approved = (choice?: string): readonly PropertySaveStep[] =>
              steps.map((s, i) => (i === endAt ? approve(choice) : s));
            const withImpact = (groups: readonly ImpactGroup[], choice?: string): readonly ImpactGroup[] =>
              [...groups, ...impactGroupsOf(editRecordSteps(before.domain, approved(choice)))];
            ask(
              view.choices === undefined
                ? { ...view, groups: withImpact(view.groups) }
                : {
                    ...view,
                    choices: {
                      ...view.choices,
                      options: view.choices.options.map((option) => ({
                        ...option,
                        groups: withImpact(option.groups ?? view.groups, option.value),
                      })),
                    },
                  },
              (choice) => { commitSteps(approved(choice), afterAsking); },
            );
            return;
          }
        }
        const groups = impactGroupsOf(whole);
        if (groups.some((g) => g.lines.length > 0)) {
          const { featureId } = steps[0]!;
          const target = featureByIdAt(before.domain, before.currentTime, featureId);
          ask(
            {
              testIdPrefix: 'interval-save-impact',
              title: PROPERTY_STRINGS.intervalSaveTitle(
                target === undefined ? idToString(featureId) : featureDisplayName(target),
              ),
              groups,
              confirmLabel: PROPERTY_STRINGS.intervalSaveConfirm,
              cancelLabel: PROPERTY_STRINGS.impactCancel,
              note: PROPERTY_STRINGS.impactUndoNote,
            },
            () => { commitSteps(steps, afterAsking, whole); },
          );
          return;
        }
        commitSteps(steps, handlers, whole);
      }),
      describeIntervalChange: (intents) => intervalChangeOf(store.getState().domain, intents),
      // 押す前の板のための空打ち（B78・1-3）。確定と同じ組み立てを通して、記録はしない。消した後に
      // 消した錨の年でこの地物がどうなるか（最初の錨なら次の錨まで存在しない）も、同じ空打ちの結果から決める。
      describeAnchorDelete: (intent, deletedStart) => {
        const root = store.getState().domain;
        const result = previewAnchorIntervalForRoot(root, intent);
        if (!result.ok) {
          // 確定が必ず断る歴史の錨は、板を開かずに確定と同じ断りの文を言う（どの断りかは `anchorDeleteRefusalMessage`）。
          const refusal = anchorDeleteRefusalMessage(result.reason);
          return refusal === undefined ? { cascaded: [], outcome: null } : { cascaded: [], outcome: null, refusal };
        }
        const series = root.histories.find((h) => h.featureId === intent.featureId)?.series;
        const index = series?.entries.findIndex((e) => e.anchor.id === intent.anchorId) ?? -1;
        // 1 つ古い歴史の錨から続いているときだけ、その内容に戻る。
        const removedAnchorChanges = series === undefined || !continuesPrevious(series, intent.featureId, index, calendar)
          ? undefined
          : removedAnchorChangesText(root, intent.featureId, { previous: series.entries[index - 1]!, entry: series.entries[index]! }, calendar);
        return {
          cascaded: cascadedImpactsOf(root, result.cascaded, calendar),
          ...(removedAnchorChanges === undefined ? {} : { removedAnchorChanges }),
          directDomainLines: directDomainInputLines(
            root, lostDirectDomainInputs(root.histories, result.finalState.histories, calendar), calendar,
          ),
          promotedLines: promotedChildrenLines(root, result.finalState, intent.featureId, calendar),
          // 持ち主の載る錨が残らなければ確定は歴史ごと落とすので、その形は「どの年にも存在しなくなる」（H4）。
          outcome: anchorDeleteOutcomeAcross(
            root.histories,
            result.finalState.histories,
            intent.featureId,
            deletedStart,
            calendar,
            liveExistenceIndex(root, calendar),
          ),
        };
      },
    }),
    [store, commitSteps, statusMessageStore, calendar, intervalConfirmation, anchorIntervalDispatchRef, propertyDraftStatus],
  );
  // 「この年で終了する」が使う口を late-bind する（写しを作らない＝教訓 5.44）。
  anchorIntervalDispatchRef.current = anchorIntervalDispatch;
  return anchorIntervalDispatch;
}
