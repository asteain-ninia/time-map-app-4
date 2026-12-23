// 右サイドバーのプロパティの編集を確定へ結ぶ hook 2 つ。素性・色・資料の保存と「この年に歴史の錨を作る」
// （usePropertyEditDispatch）、存続期間の編集（useAnchorIntervalDispatch）。組み立て（App.tsx）が呼ぶ。

import { visibleRestoredChildren } from '../../domain/affiliation/interval-edit';
import {
  type AnchorIntervalEditDispatch,
  type AnchorIntervalEditIntent,
  cascadedImpactsFrom,
  type CascadedImpact,
  EDIT_PLAN_STRINGS,
  isYearAligned,
  type EditDispatch,
  intervalRejectionMessage,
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
import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import type { DomainRoot } from '../consistency-context';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { type UiCommandLabel, UI_COMMAND_LABEL } from '../shell/command-result';
import { createLiveEditBinding } from '../consistency-binding';
import { type TimePoint, toYearPoint } from '../../domain/time/time-point';
import { absentSelectionAt, type SharedIdMint } from '../tool-bootstraps';
import type { FeatureSnapshot } from '../../domain/editing/index';
import { createEditProposal, PROCESS_STATUS } from '../../domain/consistency/index';
import { formatTimePoint, formatYear } from '../timeline/time-display';
import { type CommandRefusal, COMMAND_REFUSAL, COMMAND_ID, type CommandRegistry } from '../shell/commands';
import { canEdit } from '../shell/permissions';
import { compare as compareTimePoints } from '../../domain/time/normalized';
import { deferredIntentStillCurrent } from '../shell/deferred-intent';
import { TOOL_ID } from '../shell/tools';
import { PROPERTY_TEXT } from './messages';
import { featureDisplayNameIn } from '../../domain/editing/containing-history';
import {
  featureDisplayName,
  withReferenceName,
  withDetailDocument,
  withKindLabel,
  withColor,
  withAttributes,
} from '../../domain/feature';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { propertyEditLabel } from './edit-label';
import { propertySaveResultText } from './save-result';
import {
  createLiveIntervalBinding,
  anchorStartReplacement,
  anchorIntervalRecolorTime,
  anchorIntervalUndoLabelTime,
  previewAnchorIntervalForRoot,
} from '../consistency-interval-binding';
import { APP_STRINGS } from '../shell/strings';
import { cascadedImpactLines } from './end-here-impact';
import { buildUnendConfirmation, extendedIntervalOf } from './unend-confirm';
import { anchorDeleteOutcomeAcross } from './existence-status';
import { createSessionStore } from '../state/store';
import type { Calendar } from '../../domain/time/calendar';
import { effectiveEnd } from '../../domain/anchor-series';
import type { ImpactConfirmDialogProps } from '../shell/ImpactConfirmDialog';
import type { StatusMessageStore } from '../shell/status-message';
import type { PropertyDraftStatusStore } from './draft-status';
import { captureCurrentFor, type ConflictPending } from '../useConflictHandlers';
import type { RecordCommand, RecordCommit } from '../commit-ports';

/**
 * 一緒に終わる集約地物に名前と年を付ける（B78）。「この年に終わったことにする」の板と錨を消す
 * 板の両方がここを通る（教訓 5.44）。名前は仮決定 74 の 1 本
 * （{@link featureDisplayNameIn}。その年に居て名前が無ければ id、居なければ記録から引く）。
 */
export function cascadedImpactsOf(
  root: DomainRoot,
  cascaded: readonly CascadedEnd[],
  calendar: Calendar,
): readonly CascadedImpact[] {
  return cascadedImpactsFrom(
    cascaded,
    (featureId, at) => featureDisplayNameIn(root.histories, featureId, at, calendar) ?? idToString(featureId),
  );
}

/**
 * 合成ルートが持つ存続期間の編集の口（B131）。断ったら理由の文で投げ、確定したら真、後の年の重なりや
 * 開始年の置き換え・終わりを延ばす前の確認で板を出して止まったら偽を返す。板の確定は板の側が文を出すので、
 * 「この年に終わったことにする」は偽なら成功の文を出さない。素性欄へは戻り値を見ない
 * {@link AnchorIntervalEditDispatch} として渡す。
 */
export interface HostAnchorIntervalDispatch extends AnchorIntervalEditDispatch {
  dispatchAnchorInterval(intent: AnchorIntervalEditIntent): boolean;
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
   * 「この年に錨を作る」を **鍵盤・メニュー・右クリック・素性欄の 4 経路から同じ 1 本へ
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
   * 「この年に錨を作る」（Ctrl+K, 実装計画 増分 2 の中身 3 / 設計書 §D.3）。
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
      if (!isYearAligned(at)) {
        return EDIT_PLAN_STRINGS.reasonNotYearAligned(formatTimePoint(at), formatYear(at.year));
      }
      if (anchorExistsAt(featureId, toYearPoint(at))) {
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

  // 道具の［捨てる］は点列を消しても、その描画が反映されるまでは時刻移動の関門が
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
      const { activeFeature, activeTool, projectLoadNonce } = before;
      const create = (closeDrawingTool: boolean, discardedDraft?: string): void => {
        const commit = (): void => {
          const live = store.getState();
          if (live.refuseEditDuringLoad() || !canEdit(live.mode) ||
              live.projectLoadNonce !== projectLoadNonce || live.activeFeature !== activeFeature ||
              compareTimePoints(live.currentTime, at, calendar) !== 0) return;
          const reason = createAnchorRefusalFor(featureId, at);
          if (reason !== null) {
            statusMessageStore.failure(reason);
            return;
          }
          // 別の地物への移動が確定して初めて、元の作図道具を外す。
          if (closeDrawingTool && live.activeTool === activeTool) live.setActiveTool(null);
          live.setActiveFeature(featureId);
          const root = store.getState().domain;
          createAnchorHere(featureId, toYearPoint(at));
          // 時間軸の入口は年移動の添え書きが保持する。ほかの入口は確定の文に続ける。
          if (move === undefined && discardedDraft !== undefined && discardedDraft !== '' &&
              store.getState().domain !== root) statusMessageStore.noticeAfter(discardedDraft);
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
      let waitedForTool = false;
      store.getState().runAfterDraftSettled((discardedDraft) => {
        // 関門が止めなければここは同期で走る。確認で作図を捨てた場合だけが対象。
        const closeDrawingTool = waitedForTool && activeFeature !== featureId &&
          (activeTool === TOOL_ID.EditRing || activeTool === TOOL_ID.EditKnife ||
            activeTool === TOOL_ID.EditDrill);
        if (!stillValid()) return;
        const owner = propertyDraftStatus.get();
        if (owner !== null && propertyDraftStatus.askBeforeChange(owner, () => {
          if (stillValid()) create(closeDrawingTool, discardedDraft);
        })) return;
        create(closeDrawingTool, discardedDraft);
      }, true, 'action');
      waitedForTool = true;
    },
    [store, createAnchorHere, statusMessageStore, createAnchorRefusalFor, propertyDraftStatus, calendar],
  );

  /**
   * 素性の保存（増分 2）。**編集時刻は現在時刻**で、パネルが年へ丸めて渡してくる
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
          throw new Error(PROPERTY_TEXT.editTargetMissingAtTime);
        }
        const v = intent.attributes;
        const nextFeature = withReferenceName(
          withDetailDocument(
            withKindLabel(
              withColor(
                // 飾りの開始年／終了年は保存の対象ではない（A7 / GPT#8）。地物が持って
                // いる値をそのまま持ち越す（画面では読み取り専用に出している）。
                withAttributes(
                  feature,
                  createBasicAttributes(
                    v.name,
                    feature.attributes.startYear,
                    feature.attributes.endYear,
                  ),
                ),
                createColorInfo(
                  v.autoColorEnabled,
                  v.fillColor,
                  v.selectedColor,
                  v.borderColor,
                  v.paletteTheme,
                  v.fillOpacity,
                  v.selectedOpacity,
                ),
              ),
              // 空文字・空白だけ = 付いていない（withKindLabel が absent へ正規化する）。
              v.kindLabel,
            ),
            v.detailDocument,
          ),
          // 空文字 = 付いていない（withReferenceName が absent へ正規化する）。
          v.referenceName,
        );
        // Attribute / style edit: geometry is unchanged, so no vertex body moves.
        const snapshot: FeatureSnapshot = { feature: nextFeature, vertices: [] };
        const proposal = createEditProposal(intent.featureId, intent.editTime, snapshot);
        const binding = propertyEditBindings.byLabel.get(propertyEditLabel(feature, nextFeature));
        if (binding === undefined) throw new Error(PROPERTY_TEXT.attributeEditFailed);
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
          throw new Error(result.message);
        }
        // detectSpatial=[] for the edit binding, so a pure attribute edit never reaches
        // ConflictsPending; surface honestly if it somehow does (never a silent success).
        throw new Error(PROPERTY_TEXT.attributeEditFailed);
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
  // 増分 2 の中身 3 — 「この年に錨を作る」（Ctrl+K）の登録。保存ボタンとは別の
  // コマンドで、**値を変えていなくても錨を 1 本増やす**（素性欄の `isNoOpEdit` に飲まれない）。
  // 押せるのは「地物を選んでいて」かつ「現在時刻にまだ錨が無い」ときだけで、既にある年で
  // 押しても何も増えない（幽霊の取り消しを作らない、教訓 5.24）。年ちょうどでない時刻でも
  // 押せない — 錨の開始は年だけで記録する（U-14）。読むだけでの防ぐは permissions.ts の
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
  readonly anchorIntervalDispatchRef: MutableRefObject<HostAnchorIntervalDispatch | null>;
}

export function useAnchorIntervalDispatch({
  store,
  sharedMint,
  calendar,
  statusMessageStore,
  propertyDraftStatus,
  setConflictState,
  recordCommand,
  anchorIntervalDispatchRef,
}: AnchorIntervalDispatchDeps): HostAnchorIntervalDispatch {
  const [intervalConfirmation, setIntervalConfirmation] = useState<Exclude<HostAnchorIntervalDispatch['intervalConfirmation'], undefined>>(null);
  // HB3-12 — 地物の存続期間編集. The U09 ops (changeStart / setEnd / deleteAnchor) that
  // move WHEN a feature appears / disappears on the time axis existed + were unit-tested,
  // but NOTHING called them (教訓 5.7 配線漏れ): the property panel showed存続期間 bars
  // read-only, and editing 開始年/終了年 only stored cosmetic snapshot attributes — they
  // never drove the actual anchor interval, so a feature could not be made to (dis)appear
  // at a different time. Wire the property panel's存続期間 intent through the SAME
  // whole-state-swap command path 全錨 delete uses (single command truth source, 教訓
  // 5.30): {@link createAnchorIntervalCommandForRoot} runs the right U09 op on the
  // feature's series and records ONE undo unit; selection re-resolves against the new
  // interval (a feature whose start moved past the current time drops out, just like a
  // time move, 教訓 5.11). A REJECTED op (sole-anchor delete INV-5, start≥end, …) throws
  // the domain's own testable reason so the panel surfaces it honestly (no silent no-op,
  // HB-3 honest-failure discipline) and pushes NO command (no幽霊 undo entry, 教訓 5.24).
  // B131: 記録する前に、ほかの編集と同じ確定の手続き（後の年の重なり・共有頂点の座標の食い違い）を通す。
  // 束ねは 1 本で、素性欄の存続期間の欄・「この年に終わったことにする」・時刻レールの右クリックが全部ここを通る。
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
  const anchorIntervalDispatch = useMemo<HostAnchorIntervalDispatch>(
    () => ({
      intervalConfirmation,
      dispatchAnchorInterval: (intent) => {
        const before = store.getState();
        const root = before.domain;
        if (intent.op === ANCHOR_INTERVAL_OP.ChangeStart && intent.approvedReplacement === undefined) {
          const replacement = anchorStartReplacement(root, intent);
          if (replacement !== null) {
            if (before.refuseEditDuringLoad() || !canEdit(before.mode) || intervalConfirmation != null) return false;
            const approved = { ...intent, approvedReplacement: replacement.destination.anchor.id };
            const preview = previewAnchorIntervalForRoot(root, approved);
            if (!preview.ok) throw new Error(intervalRejectionMessage(preview.reason));
            const entries = root.histories.find((h) => h.featureId === intent.featureId)!.series.entries;
            const line = (entry: (typeof entries)[number]): string => {
              const feature = entry.anchor.snapshot.features.find((f) => f.id === intent.featureId);
              const end = effectiveEnd(entries, entries.indexOf(entry), calendar);
              const parentAt = (id: FeatureId) => featureByIdAt(root, entry.start, id);
              const parentId = feature === undefined ? undefined :
                effectiveParentId(feature, { has: (id) => parentAt(id) !== undefined });
              const parent = parentId === undefined ? undefined : parentAt(parentId);
              return PROPERTY_STRINGS.anchorReplaceLine(
                // 名前の無い地物は空でなく id で呼ぶ（仮決定 74）。その錨の写しに居なければ
                // 記録から引く（今の年の名前ではない）。
                feature !== undefined
                  ? featureDisplayName(feature)
                  : (featureDisplayNameIn(root.histories, intent.featureId, entry.start, calendar) ??
                    idToString(intent.featureId)),
                formatTimePoint(entry.start),
                end === null ? PROPERTY_STRINGS.openEndLabel : formatTimePoint(end),
                parentId === undefined ? PROPERTY_STRINGS.anchorReplaceTopLevel :
                  parent !== undefined
                    ? featureDisplayName(parent)
                    : (featureDisplayNameIn(root.histories, parentId, entry.start, calendar) ??
                      idToString(parentId)),
              );
            };
            const propertyDraft = propertyDraftStatus.readReplacementDraft();
            const cascades = cascadedImpactLines(cascadedImpactsOf(root, preview.cascaded, calendar));
            // 中身の無い錨を唯一の中身のある錨へ動かす形では、置き換えた後にこの地物が
            // どの年にも存在しなくなる（B268）。錨を消す板と同じ空打ちの比べで言う。
            const gone =
              anchorDeleteOutcomeAcross(
                root.histories,
                preview.finalState.histories,
                intent.featureId,
                replacement.destination.start,
                calendar,
                liveExistenceIndex(root, calendar),
              ).kind === 'gone';
            let answered = false;
            const close = (): void => {
              answered = true;
              setIntervalConfirmation(null);
            };
            setIntervalConfirmation({
              testIdPrefix: 'anchor-replace-impact',
              title: PROPERTY_STRINGS.anchorReplaceTitle,
              groups: [
                { testId: 'anchor-replace-moving', heading: PROPERTY_STRINGS.anchorReplaceMoving, lines: [line(replacement.source)] },
                { testId: 'anchor-replace-replaced', heading: PROPERTY_STRINGS.anchorReplaceReplaced, lines: [line(replacement.destination)] },
                ...(gone
                  ? [{
                      testId: 'anchor-replace-gone',
                      heading: PROPERTY_STRINGS.anchorReplaceOutcome,
                      lines: [PROPERTY_STRINGS.anchorReplaceGone],
                    }]
                  : []),
                { testId: 'anchor-replace-others', heading: PROPERTY_STRINGS.anchorReplaceOthers, lines: cascades },
              ],
              confirmLabel: PROPERTY_STRINGS.anchorReplaceConfirm,
              cancelLabel: PROPERTY_STRINGS.anchorReplaceCancel,
              onCancel: close,
              onConfirm: () => {
                if (answered) return;
                close();
                const onChanged = () => statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardChangedContext);
                if (!deferredIntentStillCurrent(before, store.getState(), onChanged, calendar)) return;
                if (propertyDraftStatus.readReplacementDraft() !== propertyDraft) {
                  onChanged();
                  return;
                }
                try {
                  anchorIntervalDispatchRef.current?.dispatchAnchorInterval(approved);
                } catch (err) {
                  statusMessageStore.failure(err instanceof Error ? err.message : String(err));
                }
              },
            });
            return false;
          }
        }
        // 終わりを外す・延ばす前の確認（復活裁定 3・4）。材料（戻らない上位領域・下位領域、
        // 戻る直轄領、後の記録の所属との違い）が無ければ止めずにそのまま確定する。
        // 空打ちが断る形は、板を出さずに下の確定が理由を言う。
        if (intent.op === ANCHOR_INTERVAL_OP.SetEnd && intent.approvedUnend !== true) {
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
          if (preview !== null && preview.ok) {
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
              previewHistories: preview.finalState.histories,
              intent: { ...intent, restoreParentChoice: RESTORE_PARENT_CHOICE.Original },
              calendar,
              nameAt: nameAtFor(preview.finalState),
            });
            // 後の記録の所属を選ばせる形では、後の所属でも空打ちして材料を作り、
            // 選択肢ごとに持たせる。板は選んでいるほうの材料を出すので、文と確定が合う。
            // 後の所属の空打ちが断られる形（早め先が自分の下位領域で循環になる等）は、
            // その選択肢を選んだときに実行できない理由を出す。
            let choices = material?.choices;
            if (material !== null && choices !== undefined) {
              const laterIntent = { ...intent, restoreParentChoice: RESTORE_PARENT_CHOICE.Later };
              const laterPreview = previewAnchorIntervalForRoot(root, laterIntent);
              const laterMaterial = laterPreview.ok
                ? buildUnendConfirmation({
                    histories: root.histories,
                    previewHistories: laterPreview.finalState.histories,
                    intent: laterIntent,
                    calendar,
                    nameAt: nameAtFor(laterPreview.finalState),
                  })
                : null;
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
            if (material !== null) {
              if (before.refuseEditDuringLoad() || !canEdit(before.mode) || intervalConfirmation != null) return false;
              const propertyDraft = propertyDraftStatus.readReplacementDraft();
              let answered = false;
              const close = (): void => {
                answered = true;
                setIntervalConfirmation(null);
              };
              setIntervalConfirmation({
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
                cancelLabel: PROPERTY_STRINGS.anchorReplaceCancel,
                note: PROPERTY_STRINGS.impactUndoNote,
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
                  try {
                    anchorIntervalDispatchRef.current?.dispatchAnchorInterval({
                      ...intent,
                      approvedUnend: true,
                      ...(choice === RESTORE_PARENT_CHOICE.Later ||
                      choice === RESTORE_PARENT_CHOICE.Original
                        ? { restoreParentChoice: choice }
                        : {}),
                    });
                  } catch (err) {
                    statusMessageStore.failure(err instanceof Error ? err.message : String(err));
                  }
                },
              });
              return false;
            }
          }
        }
        const begun = intervalBinding.start(intent);
        if (!begun.ok) {
          throw new Error(intervalRejectionMessage(begun.reason));
        }
        const { result, proposal, cascaded, restored, leafPeriods } = begun;
        // fr100: an interval edit's commit time is the BOUNDARY the op moved (new
        // start / new end / the deleted anchor's own start) — NOT the view time; the
        // recolor time is resolved by the single helper beside the command builder.
        const recolorAt = anchorIntervalRecolorTime(root, intent, store.getState().currentTime);
        // **黙らない**（手直し 3 回目 / 締め D）: 存続期間の欄の編集で、下位領域を全て失った
        // 集約地物が一緒に終わったら、名前と年を状態行に出す。「この年に終わったことにする」は
        // 呼び手（`commitEndHere`）が同じことを自分の文に含めるので、ここでは言わない。
        const cascadeStatus = (live: DomainRoot): string | null => {
          if (intent.op === ANCHOR_INTERVAL_OP.EndHere) return null;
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
          for (const { featureId, from } of visibleRestoredChildren(live.histories, intent.featureId, restored, calendar)) {
            const key = formatTimePoint(from);
            const group = byYear.get(key) ?? { from, names: [], count: 0 };
            group.count += 1;
            const name = nameAt(featureId, from);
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
          // 記録ごと無くなるか・再び現れる年。バグ狩り hunt6 の F4 の審査）。
          return intervalDoneStatus(
            {
              restoredStatus,
              leafPeriods,
              others: cascadedImpactsFrom(
                cascaded.filter((c) => c.featureId !== intent.featureId),
                nameAt,
              ),
            },
            calendar,
          );
        };
        if (result.status === PROCESS_STATUS.Rejected) {
          // 読み込みの間の断り（B120）と、共有頂点の座標の食い違い（B131）。理由を状態行で言い、投げて
          // 欄に入力を残す（呼び手は成功の文を出さない）。
          statusMessageStore.failure(result.message);
          throw new Error(result.message);
        }
        if (result.status === PROCESS_STATUS.ConflictsPending) {
          // 後の年で重なる（B131）。ほかの編集と同じ板で止める。確定の文は板の確定が出す。
          setConflictState({
            pending: result,
            applyResolutions: intervalBinding.applyResolutionsFor(proposal),
            applyResolutionsWithProgress: intervalBinding.applyResolutionsWithProgressFor(proposal),
            captureCurrent: captureCurrentFor(store),
            pausedTool: false,
            drawnShape: false,
            anchorTime: recolorAt,
            preference: { featureId: intent.featureId },
            resolvedNote: (after) => cascadeStatus(after) ?? '',
          });
          return false;
        }
        // 錨を延ばしたとき、新しい終了時点にはもう地物が居ないか、後の錨の名前になる（B392）。
        // 枠の名前だけは引ける時点（anchorIntervalUndoLabelTime）で引く。配色は今までどおり新しい終了時点で行い、
        // 名前を出すかは、他の地物に触れたかも含めて共通の判定に任せる。
        const undoLabelAt = anchorIntervalUndoLabelTime(root, intent);
        const recorded = recordCommand(result.command, { featureId: intent.featureId }, recolorAt, undoLabelAt);
        // 断られた（読み込みの間）。投げれば、欄は理由を出して入力を残し、呼び手は成功の文を出さない。
        if (!recorded) throw new Error(APP_STRINGS.editRefusedDuringLoad);
        const status = cascadeStatus(store.getState().domain);
        if (status !== null) statusMessageStore.success(status);
        return true;
      },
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
        return {
          cascaded: cascadedImpactsOf(root, result.cascaded, calendar),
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
    [store, recordCommand, statusMessageStore, intervalBinding, calendar, intervalConfirmation, anchorIntervalDispatchRef, propertyDraftStatus],
  );
  // 「この年に終わったことにする」が使う口を late-bind する（写しを作らない＝教訓 5.44）。
  anchorIntervalDispatchRef.current = anchorIntervalDispatch;
  return anchorIntervalDispatch;
}
