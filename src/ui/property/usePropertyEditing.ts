// 右サイドバーの編集を確定につなぐ hook。名前などの保存と「この年に歴史の錨を作成」
// （usePropertyEditDispatch）、存続期間の編集（useAnchorIntervalDispatch）の 2 つ。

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
import { type AnchorId, type FeatureId, asVertexId, asRingId, idToString } from '../../domain/ids';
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
 * 存続期間の編集で一緒に終わる、編集した地物 `featureId` 以外の集約地物。
 * どの年にも存在しなくなるかは、全部の操作と重なりの解決が済んだ記録 `after` で決める。
 * 途中の記録では、残っていたり消えていたりする。
 *
 * 編集した地物も、どの年にも存在しなくなって記録が消えるなら入れる。ほかの文は、記録が消える
 * ことを言わない。`deleted` は、この編集で削除する歴史の錨。編集した地物の載る歴史の錨を全部
 * 削除するなら、記録が消えるのは言うまでもないので、直轄領の記録も消えるときだけ入れる。
 */
function cascadedOthers(
  root: DomainRoot,
  after: DomainRoot,
  cascaded: readonly CascadedEnd[],
  featureId: FeatureId,
  calendar: Calendar,
  deleted: readonly AnchorId[] = [],
): readonly CascadedEnd[] {
  const own = (root.histories.find((h) => h.featureId === featureId)?.series.entries ?? [])
    .filter((e) => e.anchor.snapshot.features.some((f) => f.id === featureId));
  const deletesAll = own.length > 0 && own.every((e) => deleted.includes(e.anchor.id));
  const gone = aggregatesGoneBetween(root.histories, after.histories, null, calendar)
    .filter((c) => c.featureId !== featureId || (c.whole && (!deletesAll || c.droppedDirectDomainYears.length > 0)));
  const goneIds = new Set(gone.map((c) => c.featureId));
  return [
    ...cascaded.filter((c) => c.featureId !== featureId && !c.existsNowhere && !goneIds.has(c.featureId)),
    ...gone,
  ];
}

/** 操作の列 `steps` が削除する歴史の錨。 */
function deletedAnchorsOf(steps: readonly (ImmediateIntervalIntent | PropertySaveStep)[]): readonly AnchorId[] {
  return steps.flatMap((s) => ('op' in s && s.op === ANCHOR_INTERVAL_OP.Delete ? [s.anchorId] : []));
}

/** {@link IntervalCommitHandlers} に、重なりの解決を通らずに記録したときの処理を足したもの。 */
export type HostIntervalCommitHandlers = IntervalCommitHandlers & {
  /**
   * 重なりの解決で止まらずに記録したときに、`onCommitted` の後に呼ぶ。重なりの解決を通ったときは、
   * その画面でメッセージを表示する。
   */
  readonly onRecorded?: () => void;
};

/**
 * App が持つ、存続期間の編集。戻り値は、呼び出しの中で記録まで済んだか。断られたか、
 * 途中で待っていれば偽で、結果は後から渡る。
 */
export interface HostAnchorIntervalDispatch extends AnchorIntervalEditDispatch {
  dispatchAnchorInterval(intent: ImmediateIntervalIntent, handlers: HostIntervalCommitHandlers): boolean;
  readonly intervalConfirmation?: Omit<ImpactConfirmDialogProps, 'onModalChange'> | null;
  /** 出ている保存の確認を、答えずに閉じる。書類が差し替わったときに App が呼ぶ（B1548）。 */
  closeIntervalConfirmation(): void;
}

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
  /** 作図のツール（輪郭・分割・穴あけ）が対象にしている地物。 */
  readonly heldDrawingTarget: { readonly current: HeldDrawingTarget | null };
  /** 確定の結果の文。この描画でツールから届く破棄の通知を、後ろに続けるために保持しておく。 */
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
  // 名前などの保存を確定の手続きに結び付ける。ステータスバーに出す操作名は結び付けるときに
  // 決まるので、操作名ごとに作る。
  const propertyEditBindings = useMemo(() => {
    const access = {
      getRoot: () => store.getState().domain,
      // 重なりの解決でできる頂点と輪の id。名前などの保存では重なりは増えないが、手続き上 id を作る
      // 関数が必要。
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
   * 「この年に歴史の錨を作成」を断る理由。作成できるなら null。キーボード・メニュー・右クリック・右
   * サイドバーのすべてが、これで判定する。「閲覧のみ」かどうかは permissions.ts が判定するので、
   * ここでは調べない。
   */
  // 選んだまま、その年に存在しない地物の名前を引く。オプションバーと、自分で対象を持つ
  // ツール（所属変更・結合・分割・穴あけ・輪郭）が使う。
  const describeAbsentTarget = useCallback(
    (d: DomainRoot, t: TimePoint, id: FeatureId) => absentSelectionAt(d, id, t, calendar),
    [calendar],
  );

  /**
   * 「この年に歴史の錨を作成」（Ctrl+K）。見ている時点の姿を、そのまま新しい歴史の錨にする。
   * 右サイドバーの保存は、値が同じなら何もしないので、「この年から同じ姿が続く」を記録するには
   * 別の処理が要る。
   */
  const [createdAnchorSelection, setCreatedAnchorSelection] = useState<CreatedAnchorSelection | null>(null);
  const noticeCreatedAnchor = useCallback((before: DomainRoot, featureId: FeatureId, at: TimePoint): void => {
    // 取り消しの履歴に入った新しい歴史の錨だけを知らせる。時点の移動や取り消しで戻ったものは
    // 知らせない。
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
      // 選んだまま、その年に存在しない地物。写す対象が無いので、歴史の錨を作れない。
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

  /** 断った理由をステータスバーに出す。どこから操作しても同じ文にする。 */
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

  // ツールの［破棄する］で形を消しても、描き直されるまでは、時刻の移動の確認が
  // 「確認中」のままになる。時間軸からの移動は、描き直された後に 1 度だけ確認を通す。
  const [pendingAnchorMove, setPendingAnchorMove] = useState<(() => void) | null>(null);
  useEffect(() => {
    if (pendingAnchorMove === null) return;
    setPendingAnchorMove(null);
    pendingAnchorMove();
  }, [pendingAnchorMove]);

  /**
   * 右サイドバー・右クリック・メニューから。作れるかを確かめてから選択を移す。先に移すと、
   * 断られたときに選択だけが動く。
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
          // 別の地物への移動が決まってから、元のツールを外す。確認を出さないほど短い途中の形も、
          // 捨てたことを知らせる。
          if (closeDrawingTool && live.activeTool === activeTool) live.setActiveTool(null, undefined, 'toolbar');
          live.setActiveFeature(featureId);
          const root = store.getState().domain;
          createAnchorHere(featureId, editTimeOf(at));
          // 時間軸の入口は年移動の添え書きが保持する。ほかの入口は確定の文に続ける。
          if (move === undefined && store.getState().domain !== root) {
            if (discardedDraft !== undefined && discardedDraft !== '') statusMessageStore.noticeAfter(discardedDraft);
            // 確認の出ない少ない点数の描画は、この後の描画でツールが解除して通知する。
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
      // ツールの確認で「続ける」を選んだら、先へ進まず、右サイドバーの入力も変えない。
      store.getState().runAfterDraftSettled((discardedDraft) => {
        // ツールが別の地物を対象にしているなら、途中の形が無くても外す。残すと、続けて描いた形が
        // 元の地物に入る。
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

  /** 右サイドバーの［保存］。時点は、パネルが `editTimeOf` で見ている歴上点から決めて渡す。 */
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
        // 形は変わらないので、頂点は渡さない。
        const snapshot: FeatureSnapshot = { feature: nextFeature, vertices: [] };
        const proposal = createEditProposal(intent.featureId, intent.editTime, snapshot);
        const binding = propertyEditBindings.byLabel.get(propertyEditLabel(feature, nextFeature));
        if (binding === undefined) throw new EditRefusedError(PROPERTY_TEXT.attributeEditFailed);
        const before = store.getState().domain;
        const result = binding.startProcess(proposal);
        if (result.status === PROCESS_STATUS.Committed) {
          // 自動配色は、保存する時点で合わせる。
          if (!recordCommand(result.command, { featureId: intent.featureId }, intent.editTime)) return;
          noticeCreatedAnchor(before, intent.featureId, intent.editTime);
          // その年に歴史の錨ができたかを、保存の前後の記録で確かめ、できたときだけメッセージに付け
          // 足す。操作名は変えないので、取り消しのメッセージは変わらない。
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
        // 形を変えない編集では重なりは増えないので、ふつうは起きない。起きたら、成功とせずに
        // 知らせる。
        throw new EditRefusedError(PROPERTY_TEXT.attributeEditFailed);
      },
    }),
    [store, propertyEditBindings, recordCommand, statusMessageStore, calendar, noticeCreatedAnchor],
  );

  // 右サイドバーの［地物を削除］と、「この年に歴史の錨を作成」（Ctrl+K）をコマンドに登録する。
  // 削除の確認はボタンの側が先に出しているので、ここでは確認の後の処理だけを呼ぶ。
  // 「閲覧のみ」のときは permissions.ts が止める。
  useEffect(() => {
    registry.register(COMMAND_ID.EditCreateAnchorHere, {
      run: () => {
        const live = store.getState();
        const featureId = selectedPropertyTarget(live);
        if (featureId === null) return;
        requestCreateAnchorHere(featureId, live.currentTime);
      },
      // 作れるかは `createAnchorRefusalFor` だけで決める。
      canRun: () => createAnchorRefusalFor(selectedPropertyTarget(store.getState())) === null,
      unavailableHint: () => createAnchorRefusalFor(selectedPropertyTarget(store.getState())) ?? undefined,
      // キーボードから断られたときも、同じ理由をステータスバーに出す。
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

export interface AnchorIntervalDispatchDeps {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly sharedMint: SharedIdMint;
  readonly calendar: Calendar;
  readonly statusMessageStore: StatusMessageStore;
  readonly propertyDraftStatus: PropertyDraftStatusStore;
  readonly setConflictState: Dispatch<SetStateAction<ConflictPending | null>>;
  readonly recordCommand: RecordCommand;
  /** 確定の計算を始める関数。長い計算は区切って進み、結果は後から届く。 */
  readonly startEditProcess: StartEditProcess;
  readonly anchorIntervalDispatchRef: MutableRefObject<HostAnchorIntervalDispatch | null>;
}

/** 終わりを外す・延ばす前の確認に出すものと、答えを持たせた同じ操作。 */
interface IntervalQuestion {
  readonly view: Omit<ImpactConfirmDialogProps, 'onModalChange' | 'onCancel' | 'onConfirm'>;
  readonly approve: (choice?: string) => IntervalBoundaryIntent;
}

/**
 * 操作の前後の記録から、その年の名前を引く。その年に存在して名前が無ければ id、存在しなければ
 * 記録から引く。`after` は、試した結果か、確定した後の記録。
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
 * 終わりを外すか延ばす前の確認。言うことが無いときと、試して断られたときは null。断りは確定が
 * 出す。
 *
 * `savedRootOf` は、この操作を渡したものに替えて、［保存］の操作を全部当てた記録を返す。
 * 断られるなら null。同じ［保存］で開始も変えると、この操作だけを当てた記録とは存在する年が
 * 違うので、確認の年はこちらから求める。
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
  // より新しい記録の所属も選べるときは、その所属でも試し、選択肢ごとに確認の中身を持たせる。
  // 試して断られる選択肢（上位領域が自分の下にあるなど）では、選んだときに理由を出す。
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
 * ［保存］で終了年を書くとき、下位領域を残すか、同じ年に終わらせるかの選択肢。どちらでも同じ
 * 結果なら null。`groupsOf` は、結果から影響の一覧を作る。`stepsOf` は、選んだ値で当てる操作で、
 * いまの記録と変わらなければ null。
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
  // いまと同じ結果になるほうは、もう一方と比べて言う。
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

/** 断りの文 `message` に、歴史の錨の削除と［保存］のどちらの断りかを付ける。 */
function refusalText(steps: readonly (ImmediateIntervalIntent | PropertySaveStep)[], message: string): string {
  if (hasOp(steps, ANCHOR_INTERVAL_OP.EndHere)) return message;
  return `${hasOp(steps, ANCHOR_INTERVAL_OP.Delete) ? PROPERTY_STRINGS.anchorDeleteFailedPrefix : PROPERTY_STRINGS.saveFailedPrefix}${message}`;
}

/** 記録を変えられない理由の文。歴史の錨の削除なら、頭を削除の断りにする。 */
function refusalReasonText(steps: readonly (ImmediateIntervalIntent | PropertySaveStep)[], reason: IntervalRejectReason): string {
  return hasOp(steps, ANCHOR_INTERVAL_OP.Delete)
    ? intervalRejectionMessage(reason, PROPERTY_STRINGS.anchorDeleteFailedPrefix)
    : intervalRejectionMessage(reason);
}

/** `run` を動かす。例外は断りの文に変えて `onRefused` へ渡し、`undefined` を返す。 */
function refusingOnThrow<T>(onRefused: IntervalCommitHandlers['onRefused'], run: () => T): T | undefined {
  try {
    return run();
  } catch (err) {
    onRefused(rejectionOfThrow(err).message);
    return undefined;
  }
}

/**
 * 歴史の錨を消すと、入力中の地物 `owner` が見ている年 `at` に存在しなくなるか。なくなると、
 * 入力に戻れない。
 */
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
  // 確認を出しているか。答えた直後に次の確認を続けて出すので、描き直しを待つ state では持てない。
  const askingRef = useRef(false);
  // 出ている確認を閉じる処理。書類の差し替えで外から閉じるときに使う（B1548）。
  const closeAskingRef = useRef<(() => void) | null>(null);
  // 存続期間の編集を、確定の手続きに結び付ける。ほかの編集と同じく、より新しい年の重なりと、
  // 共有頂点の座標の食い違いを調べる。右サイドバーの存続期間の欄・「この年で終了する」・時間軸の
  // 右クリックが、全部ここを通る。
  const intervalBinding = useMemo(
    () =>
      createLiveIntervalBinding({
        getRoot: () => store.getState().domain,
        // 重なりの解決で削った形を書き戻すときの id。ほかの確定と同じ通し番号を使う。
        nextVertexId: () => asVertexId(sharedMint('v')),
        nextRingId: () => asRingId(sharedMint('r')),
      }),
    [store, sharedMint],
  );
  /**
   * 操作を順に当て、取り消しの 1 回分として確定する。長い計算は区切って進み、結果は後から渡る。
   *
   * - 戻り値は、呼び出しの中で記録まで済んだか。
   * - 重なりの解決で止まったら、その画面の確定が文を出し、`onCommitted` を呼ぶ。
   * - `edited` は、いまの記録に同じ操作を当てた結果が、もうあるときに渡す。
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
      // 確定の手続きの断り（読み込みの間と、共有頂点の座標の食い違い）。ステータスバーにも
      // 表示する。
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
      // 一緒に終わった集約地物を、ステータスバーに出す。「この年で終了する」では、呼び出し元の
      // `commitEndHere` が表示する。重なりの解決を通ったとき（`resolved`）は、どの年にも
      // 存在しなくなったものを `useConflictHandlers.ts` の `onConflictCommitted` が表示するので、
      // ここでは表示しない。
      const cascadeStatus = (live: DomainRoot, resolved = false): string | null => {
        if (steps.some((s) => 'op' in s && s.op === ANCHOR_INTERVAL_OP.EndHere)) return null;
        // 終わった年には地物が存在せず、名前を引けないことがある。そのときは、記録のどこかから
        // 引く。
        const nameAt = nameBetweenRoots(root, live, calendar);
        // 上位領域の終わりを外すか延ばして、下位領域を元の所属へ戻したとき、件数と年を示す。戻った
        // 年が違うものは、年ごとに分ける。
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
        // 末端地物にした期間と、一緒に終わった集約地物の文をつなぐ（{@link intervalDoneStatus}）。
        // 確認と同じ材料から作る。
        const status = intervalDoneStatus(
          {
            restoredStatus,
            leafPeriods,
            others: cascadedImpactsFrom(
              cascadedOthers(root, live, cascaded, featureId, calendar, deletedAnchorsOf(steps))
                .filter((c) => !resolved || !c.existsNowhere),
              nameAt,
              featureId,
            ),
          },
          calendar,
        );
        // 影響の文はそのままに、錨の削除だけは存続期間の保存と別の名称で表示する。
        return status === null || deleteDone === null ? status : status.replace(PROPERTY_STRINGS.intervalChanged, deleteDone);
      };
      // 名前などを一緒に保存したときに、その年に歴史の錨ができたかを示すための情報。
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
          // より新しい年で重なる。ほかの編集と同じ画面で止め、確定の文はそちらが出す。
          setConflictState({
            pending: result,
            applyResolutionsWithProgress: intervalBinding.applyResolutionsWithProgressFor(proposal),
            captureCurrent: captureCurrentFor(store),
            pausedTool: false,
            drawnShape: false,
            anchorTime: recolorAt,
            preference: { featureId },
            editedFeatureId: featureId,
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
      closeIntervalConfirmation: () => closeAskingRef.current?.(),
      dispatchAnchorInterval: (intent, handlers) => {
        // 歴史の錨を消すと入力に戻れなくなるなら、捨ててよいかを先に確認する。消す歴史の錨の
        // 存続期間に入力があるときと、見ている年に地物が存在しなくなるとき。影響の確認の後に行う。
        // それ以外は、確定の後に右サイドバーが確認し、戻れば入力が残る。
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
        // 名前などと一緒には保存できない操作は、確認に答えても変わらないので、先に断る。理由は
        // 確定の処理が決める。下のループは途中の操作までしか適用しないので、正しい理由を選べない。
        const whole = editRecordSteps(before.domain, steps);
        if (!whole.ok && refusesSavingTogether(whole.reason)) {
          commitSteps(steps, handlers, whole);
          return;
        }
        // 確認に答えた後の断りは、右サイドバーではなくステータスバーで言う。
        const afterAsking: IntervalCommitHandlers = {
          ...handlers,
          onRefused: (message) => statusMessageStore.failure(message),
        };
        /**
         * 確認を出し、答えたら `proceed` へ進む。その間に記録か入力が変わっていれば進まない。
         * やめれば何も確定しない。
         */
        const ask = (
          view: Omit<ImpactConfirmDialogProps, 'onModalChange' | 'onConfirm' | 'onCancel'>,
          proceed: (choice?: string) => void,
        ): void => {
          // 読み込み中は確認を出さない。確認が要らない保存と同じく、断りの文を保存の列へ残す
          // （B1547）。状態行の通知だけだと、読み込みの中止で消えてしまう。
          if (before.refuseEditDuringLoad()) {
            handlers.onRefused(refusalText(steps, APP_STRINGS.editRefusedDuringLoad));
            return;
          }
          if (!canEdit(before.mode) || askingRef.current) return;
          const propertyDraft = propertyDraftStatus.readReplacementDraft();
          let answered = false;
          const close = (): void => {
            answered = true;
            askingRef.current = false;
            closeAskingRef.current = null;
            setIntervalConfirmation(null);
          };
          askingRef.current = true;
          closeAskingRef.current = close;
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
        // 操作 `applied` で、ほかの地物に起きることの一覧。最上位になる下位領域、存在しなくなる
        // 集約地物、消える直轄領の名前など。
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
          const others = cascadedOthers(
            before.domain, applied.finalState, applied.cascaded, featureId, calendar, deletedAnchorsOf(steps),
          );
          const lost = lostDirectDomainInputs(before.domain.histories, applied.finalState.histories, calendar);
          return [
            promotedChildrenGroup(promotedLines ?? promotedChildrenLines(before.domain, applied.finalState, featureId, calendar)),
            {
              testId: 'cascaded',
              heading: PROPERTY_STRINGS.endHereImpactHeadingCascaded,
              lines: [...endedLines, ...cascadedImpactLines(cascadedImpactsOf(before.domain, others, calendar, featureId))],
            },
            directDomainInputsGroup(directDomainInputLines(before.domain, lost, calendar)),
          ];
        };
        const endChildren = endChildrenQuestion(before.domain, steps, calendar, impactGroupsOf);
        // 終わりを外すか延ばす確認が要るなら、その操作の手前まで当てた記録で確認内容を作り、ほかの
        // 地物に起きることも同じ確認で示す。1 回の［保存］で出す確認は 1 つだけ。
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
      // 歴史の錨を消す前の確認の中身。確定と同じ組み立てを試し、記録はしない。
      describeAnchorDelete: (intent, deletedStart) => {
        const before = store.getState();
        const root = before.domain;
        // 影響は開いたときに数えたもの。元に戻す・やり直しでなくても、記録・書類・年が
        // 変わっていたら古い影響への承認では消さない（B1549）。
        const approvalStillCurrent = (): boolean => deferredIntentStillCurrent(
          before, store.getState(), () => statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardChangedContext), calendar,
        );
        const result = previewAnchorIntervalForRoot(root, intent);
        if (!result.ok) {
          // 確定で必ず断られるなら、確認を開かずに同じ断りの文を出す
          // （`anchorDeleteRefusalMessage`）。
          const refusal = anchorDeleteRefusalMessage(result.reason);
          return refusal === undefined ? { cascaded: [], outcome: null, approvalStillCurrent } : { cascaded: [], outcome: null, refusal };
        }
        const series = root.histories.find((h) => h.featureId === intent.featureId)?.series;
        const index = series?.entries.findIndex((e) => e.anchor.id === intent.anchorId) ?? -1;
        // 1 つ古い歴史の錨から続いているときだけ、その内容に戻る。
        const removedAnchorChanges = series === undefined || !continuesPrevious(series, intent.featureId, index, calendar)
          ? undefined
          : removedAnchorChangesText(root, intent.featureId, { previous: series.entries[index - 1]!, entry: series.entries[index]! }, calendar);
        return {
          approvalStillCurrent,
          cascaded: cascadedImpactsOf(
            root,
            cascadedOthers(root, result.finalState, result.cascaded, intent.featureId, calendar, deletedAnchorsOf([intent])),
            calendar,
            intent.featureId,
          ),
          ...(removedAnchorChanges === undefined ? {} : { removedAnchorChanges }),
          directDomainLines: directDomainInputLines(
            root, lostDirectDomainInputs(root.histories, result.finalState.histories, calendar), calendar,
          ),
          promotedLines: promotedChildrenLines(root, result.finalState, intent.featureId, calendar),
          // 地物の載る歴史の錨が残らなければ、確定は系列ごと消す。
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
  // 「この年で終了する」が使えるように、ref へ入れる。
  anchorIntervalDispatchRef.current = anchorIntervalDispatch;
  return anchorIntervalDispatch;
}
