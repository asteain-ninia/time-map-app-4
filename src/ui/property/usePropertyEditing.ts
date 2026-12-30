// 右サイドバーのプロパティの編集を確定処理へ結び付ける hook 2 つ。素性・色・資料の保存と「この年に
// 歴史の錨を作る」（usePropertyEditDispatch）、存続期間の編集（useAnchorIntervalDispatch）。App.tsx から
// 呼ぶ。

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
import {
  endChildrenChoices, endedTogetherLines, endsWithChildrenOf, promotedChildrenGroup, promotedChildrenLines, releasedDirectDomainLines,
} from './promoted-children-impact';
import { endsWithChildren } from '../../domain/anchor-series';
import { endedTogether } from '../../domain/affiliation/children-left-top-level';
import { PROPERTY_TEXT } from './messages';
import { selectedPropertyTarget } from './live-selection-target';
import { featureDisplayNameIn } from '../../domain/editing/containing-history';
import { FEATURE_KIND, featureDisplayName } from '../../domain/feature';
import { propertyEditLabel } from './edit-label';
import { anchorCreatedText, anchorIdStartingAt, propertySaveResultText } from './save-result';
import type { CreatedAnchorSelection } from './contracts';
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
import type { ImpactChoice, ImpactConfirmDialogProps, ImpactGroup } from '../shell/ImpactConfirmDialog';
import type { StatusMessage, StatusMessageStore } from '../shell/status-message';
import type { PropertyDraftStatusStore } from './draft-status';
import { captureCurrentFor, type ConflictPending } from '../useConflictHandlers';
import type { RecordCommand, RecordCommit } from '../commit-ports';
import type { StartEditProcess } from '../EditProcessHost';

/**
 * 存続期間の編集に伴って終了する、編集対象 `featureId` 以外の集約地物。どの年にも存在しなくなるものは、一連の操作と
 * 重なりの解決がすべて済んだ記録 `after` から数える（途中の状態では残っていたり消えていたりする上位領域を誤って
 * 判定しないため）。［保存］の前の確認と、確定後の状態行でこの関数を使う。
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
   * 重なりの解決で止まらずに記録したときに、`onCommitted` の後に呼ぶ。重なりの解決を経て確定したときの
   * メッセージはその画面が出すため、「この年で終了する」の完了メッセージはここでだけ出す。
   */
  readonly onRecorded?: () => void;
};

/**
 * 合成ルートが持つ存続期間編集用のインターフェース（B131）。戻り値は、呼び出しの中で記録まで
 * 完了したかどうかを表す。拒否・計算の途中・重なりの解決や確認で中断したときは偽になり、結果はコールバックへ
 * 渡される。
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
  readonly createAnchorRefusalFor: (featureId: FeatureId | null, at?: TimePoint) => string | null;
  readonly createdAnchorSelection: CreatedAnchorSelection | null;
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
          UI_COMMAND_LABEL.EditPointAppearance,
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
  // 選択したままその年に存在しない地物の名前を取得する関数。上の帯と、独自の対象欄を持つツール
  // （所属変更・結ぶ・分割・穴あけ・輪郭）が同じものを使う（B158）。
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
  const [createdAnchorSelection, setCreatedAnchorSelection] = useState<CreatedAnchorSelection | null>(null);
  const noticeCreatedAnchor = useCallback((before: DomainRoot, featureId: FeatureId, at: TimePoint): void => {
    // 履歴に実際に記録された新しい錨だけを通知する。時点の移動や Undo で戻った錨には通知しない。
    const live = store.getState();
    const anchorId = anchorIdStartingAt(live.domain, featureId, at, calendar);
    if (anchorId !== null && anchorIdStartingAt(before, featureId, at, calendar) === null) {
      setCreatedAnchorSelection({ featureId, anchorId, at, projectLoadNonce: live.projectLoadNonce });
    }
  }, [store, calendar]);
  const createAnchorHere = useCallback(
    (featureId: FeatureId, at: TimePoint): void => {
      const before = store.getState().domain;
      const feature = featureByIdAt(before, at, featureId);
      if (feature === undefined) return;
      const snapshot: FeatureSnapshot = { feature, vertices: [] };
      const proposal = createEditProposal(featureId, at, snapshot);
      const result = propertyEditBindings.createAnchor.startProcess(proposal);
      if (result.status === PROCESS_STATUS.Committed) {
        recordCommit(result, { featureId }, at);
        noticeCreatedAnchor(before, featureId, at);
      }
    },
    [store, propertyEditBindings, recordCommit, noticeCreatedAnchor],
  );

  const createAnchorRefusalFor = useCallback(
    (featureId: FeatureId | null, at = store.getState().currentTime): string | null => {
      if (featureId === null) return EDIT_PLAN_STRINGS.createAnchorHereNoTarget;
      // 選んだまま存在しない年（B26）。その年の状態が存在しないため、コピーして歴史の錨を作れない。
      // 旧版では Ctrl+K とレールの右クリックで何も表示せずに終了していた。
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
   * 断った理由を状態行へ出す（設計書 §H.5「次の一手を見せる」）。**キーボードから押しても
   * 素性欄から押しても同じメッセージが出る**（バグ狩り #2 / 反証 F5: Ctrl+K が何も表示せずに
   * 終了していた）。
   */
  const reportCreateAnchorRefusal = useCallback(
    (reason: CommandRefusal): void => {
      if (reason === COMMAND_REFUSAL.ViewOnly) {
        statusMessageStore.failure(EDIT_PLAN_STRINGS.createAnchorHereViewOnly);
        return;
      }
      statusMessageStore.failure(
        createAnchorRefusalFor(selectedPropertyTarget(store.getState())) ??
          EDIT_PLAN_STRINGS.createAnchorHereNoTarget,
      );
    },
    [store, statusMessageStore, createAnchorRefusalFor],
  );

  // 作図ツールの［破棄する］は点列を消しても、その描画が反映されるまでは時刻移動の確認処理が
  // 確認中のままになる。レールからの移動は描画が反映された後に、一度だけ既存の確認処理に通す。
  const [pendingAnchorMove, setPendingAnchorMove] = useState<(() => void) | null>(null);
  useEffect(() => {
    if (pendingAnchorMove === null) return;
    setPendingAnchorMove(null);
    pendingAnchorMove();
  }, [pendingAnchorMove]);

  /**
   * 素性欄のボタン・右クリック・メニューからの入口。**可否を確かめてから選択を移す**（反証 F10:
   * 先に選択を移していたため、拒否されたときだけ選択が移動したまま戻らなかった）。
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
          // 別の地物への移動が確定して初めて、元の作図ツールを外す。ツールバーでツールを解除したときと同じ
          // 扱いにして、確認ダイアログを出さない点数の描きかけも、破棄したことを知らせる。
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
        // 作図ツールが別の地物を対象にしているなら、描きかけの有無によらず外す。残すと、選択中は作成した
        // 地物なのに、続けて描いた形は元の対象に入ってしまう（B385）。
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
          noticeCreatedAnchor(before, intent.featureId, intent.editTime);
          // recordCommand は「名前の変更を行いました」まで表示する。その年に錨ができたかは保存の前後の
          // 根で確かめ、できたときだけ文言を後ろに続ける（B172）。操作名は変えないため、取り消し時の
          // 文言はそのまま。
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
        // 形を変えない編集は重なりを増やさないので、解決待ち（ConflictsPending）にはならない。なったら成功にせず知らせる。
        throw new EditRefusedError(PROPERTY_TEXT.attributeEditFailed);
      },
    }),
    [store, propertyEditBindings, recordCommand, statusMessageStore, calendar, noticeCreatedAnchor],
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
        const featureId = selectedPropertyTarget(live);
        if (featureId === null) return;
        requestCreateAnchorHere(featureId, live.currentTime);
      },
      // 可否は `createAnchorRefusalFor` 1 本に寄せた（増分 2 の手直し A5）。ここに
      // 2 つ目の判定を書かない（教訓 5.30）。
      canRun: () => createAnchorRefusalFor(selectedPropertyTarget(store.getState())) === null,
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
    createdAnchorSelection,
    createAnchorRefusalFor,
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
 * 操作の前（`before`）と後（`after`。空打ちの結果か、確定した後の根）の両方から、その年の名前を引く口。
 * その年に居て名前が無ければ id で呼ぶ（仮決定 74）。居なければ記録から引く。
 */
function nameBetweenRoots(
  before: DomainRoot,
  after: DomainRoot,
  calendar: Calendar,
): (id: FeatureId, at: TimePoint) => string {
  return (id, at) => {
    const present = featureByIdAt(before, at, id) ?? featureByIdAt(after, at, id);
    if (present !== undefined) return featureDisplayName(present);
    return (
      featureDisplayNameIn(after.histories, id, at, calendar) ??
      featureDisplayNameIn(before.histories, id, at, calendar) ??
      idToString(id)
    );
  };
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
  const material = buildUnendConfirmation({
    histories: root.histories,
    previewHistories: originalRoot.histories,
    intent: { ...intent, restoreParentChoice: RESTORE_PARENT_CHOICE.Original },
    calendar,
    nameAt: nameBetweenRoots(root, originalRoot, calendar),
  });
  // 後の記録の所属を選ばせる場合は、後の所属でも試算して表示用のデータを作り、選択肢ごとに
  // 持たせる。ダイアログは選択中のほうのデータを表示するので、文言と確定時の結果が一致する。後の
  // 所属の試算が断られる場合（早め先が自分の下位領域で循環になる等）は、その選択肢を選んだときに
  // 実行できない理由を表示する。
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
          nameAt: nameBetweenRoots(root, laterRoot, calendar),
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

/**
 * ［保存］で終了年を書くとき、下位領域を残すか、同じ年に終わらせるかの選択肢（B730）。どちらでも同じ結果なら null。
 * `groupsOf` は、操作の結果から影響の一覧を作る。`stepsOf` は選んだ値で当てる操作（今の記録と変わらなければ null）。
 */
function endChildrenQuestion(
  root: DomainRoot,
  steps: readonly PropertySaveStep[],
  calendar: Calendar,
  groupsOf: (
    applied: ReturnType<typeof editRecordSteps>, promotedLines: readonly string[], endedLines: readonly string[],
  ) => readonly ImpactGroup[],
): { readonly choices: ImpactChoice; readonly stepsOf: (choice?: string) => readonly PropertySaveStep[] | null } | null {
  const endAt = steps.findIndex((s) => 'op' in s && s.op === ANCHOR_INTERVAL_OP.SetEnd && s.newEnd !== null);
  const step = steps[endAt];
  if (step === undefined || !('op' in step)) return null;
  const series = root.histories.find((h) => h.featureId === step.featureId)?.series;
  if (series?.entries.some((e) => e.anchor.snapshot.features.some(
    (f) => f.id === step.featureId && f.kind === FEATURE_KIND.Aggregate)) !== true) return null;
  const trialOf = (marked: boolean) => {
    const trial = steps.map((s, i) => (i === endAt ? { ...step, endsWithChildren: marked } : s));
    const applied = editRecordSteps(root, trial);
    const unchanged = !applied.ok && applied.reason.code === 'noChange';
    return { trial, applied, unchanged, after: applied.ok ? applied.finalState : unchanged ? root : null };
  };
  const [apart, together] = [trialOf(false), trialOf(true)];
  if (apart.after === null || together.after === null) return null;
  const ended = endedTogether(apart.after.histories, together.after.histories, calendar);
  if (ended.length === 0) return null;
  // 今と同じ結果になるほうは、もう一方と比べて言う。
  const base = apart.unchanged ? together.after : root;
  const groups = [
    groupsOf(apart.applied, [
      ...promotedChildrenLines(base, apart.after, step.featureId, calendar),
      ...releasedDirectDomainLines(base, apart.after, calendar),
    ], []),
    groupsOf(together.applied,
      promotedChildrenLines(root, together.after, step.featureId, calendar), endedTogetherLines(root, ended, calendar)),
  ] as const;
  const marked = endsWithChildren(series.entries.find((e) => e.anchor.id === step.anchorId)?.end ?? null);
  return {
    choices: endChildrenChoices(marked, (withChildren) => groups[withChildren ? 1 : 0]),
    stepsOf: (choice) => {
      const chosen = endsWithChildrenOf(choice) === true ? together : apart;
      return chosen.unchanged ? null : chosen.trial;
    },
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
  // 確認を出しているか。回答の直後に同じ保存処理を続けて次の確認を出すため、再描画を待つ state では
  // 参照しない。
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
        // 終わった年には対象が存在せず名前を引けないこともある（延ばした期間の途中で下位領域がすべて
        // 終わり、編集した上位領域自身がその年で終わるケース。5 回目の 1-1）。そのため、その年で
        // 見つからなければ記録のどこかから取得する。
        const nameAt = nameBetweenRoots(root, live, calendar);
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
        // 末端地物にした区間（B74）と、ほかの集約地物が一緒に終わった旨の文言を、決まった順に連結する
        // （`intervalDoneStatus`）。ほかの集約地物については、押す前のダイアログと同じデータから生成する（終わる
        // 年・どの年にも存在しなくなるか・再び現れる年。バグ狩り hunt6 の F4 の審査）。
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
        // 削除する歴史の錨の存続期間に入力中の内容があるか、削除すると表示中の年に地物が存在しなくなる場合は、後で
        // 入力を続けられないため、破棄してよいかを先に確認する。影響の確認が先で、これはその承認後に行う（B385 の
        // 順）。それ以外の場合は、確定後に編集対象の歴史の錨が変わったときに右サイドバーで確認し、戻れば入力が
        // 残る。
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
        // 名前などと一緒には保存できない操作は、確認を求めても変わらないため、尋ねる前に拒否する。拒否の文言は
        // 確定処理が決める（存続期間だけでも拒否されるなら、その理由を表示する）。下のループは途中の操作までしか
        // 適用しないため、適切な理由を選べない。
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
        // 一連の操作 `applied` によってほかの地物に起きることの一覧。下位領域が最上位になる（B761）、ほかの集約地物が
        // 一部の年または全部の年に存在しなくなる（B374・B765）、直轄領に付けた名前などが消える（B380）といった影響を
        // 含む。拒否される保存については、確定処理が理由を返す。
        const impactGroupsOf = (
          applied: ReturnType<typeof editRecordSteps>, promotedLines?: readonly string[], endedLines: readonly string[] = [],
        ): readonly ImpactGroup[] => {
          if (!applied.ok || !steps.some((s) => 'op' in s)) {
            return promotedLines === undefined ? [] : [
              promotedChildrenGroup(promotedLines),
              { testId: 'cascaded', heading: PROPERTY_STRINGS.endHereImpactHeadingCascaded, lines: endedLines },
            ];
          }
          const { featureId } = steps[0]!;
          const others = cascadedOthers(before.domain, applied.finalState, applied.cascaded, featureId, calendar);
          const lost = lostDirectDomainInputs(before.domain.histories, applied.finalState.histories, calendar);
          return [
            promotedChildrenGroup(promotedLines ?? promotedChildrenLines(before.domain, applied.finalState, featureId, calendar)),
            {
              testId: 'cascaded',
              heading: PROPERTY_STRINGS.endHereImpactHeadingCascaded,
              lines: [...endedLines, ...cascadedImpactLines(cascadedImpactsOf(before.domain, others, calendar))],
            },
            directDomainInputsGroup(directDomainInputLines(before.domain, lost, calendar)),
          ];
        };
        const endChildren = endChildrenQuestion(before.domain, steps, calendar, impactGroupsOf);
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
            // 所属を選ばせない確認なら、下位領域を残すか一緒に終わらせるかも同じ確認で選ばせる。
            if (view.choices === undefined && endChildren !== null) {
              const { choices, stepsOf } = endChildren;
              ask(
                { ...view, choices: { ...choices, options: choices.options.map((o) => ({ ...o, groups: [...view.groups, ...(o.groups ?? [])] })) } },
                (choice) => { commitSteps(stepsOf(choice) ?? steps, afterAsking); },
              );
              return;
            }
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
        if (endChildren === null && !whole.ok && whole.reason.code === 'noChange') {
          handlers.onRefused(PROPERTY_STRINGS.endChildrenNoDifference);
          return;
        }
        if (endChildren !== null || groups.some((g) => g.lines.length > 0)) {
          const { featureId } = steps[0]!;
          const target = featureByIdAt(before.domain, before.currentTime, featureId);
          ask(
            {
              testIdPrefix: 'interval-save-impact',
              title: PROPERTY_STRINGS.intervalSaveTitle(
                target === undefined ? idToString(featureId) : featureDisplayName(target),
              ),
              groups,
              ...(endChildren === null ? {} : { choices: endChildren.choices }),
              confirmLabel: PROPERTY_STRINGS.intervalSaveConfirm,
              cancelLabel: PROPERTY_STRINGS.impactCancel,
              note: PROPERTY_STRINGS.impactUndoNote,
            },
            (choice) => {
              if (endChildren === null) {
                commitSteps(steps, afterAsking, whole);
                return;
              }
              // 終了年も選択も今と同じなら、取りやめと同じ。
              const chosen = endChildren.stepsOf(choice);
              if (chosen !== null) commitSteps(chosen, afterAsking);
            },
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
          // 持ち主が含まれる錨が残らなければ確定処理は歴史ごと削除するため、その場合は「どの年にも
          // 存在しなくなる」（H4）。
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
