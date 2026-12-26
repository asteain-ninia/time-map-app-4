// 取り消し・やり直しの履歴と、確定を履歴へ 1 手として記録する入口（recordCommand・recordCommit）、
// 設定の変更の記録を持つ hook。組み立て（App.tsx）が 1 か所で呼ぶ。

import { useRef, useState, useCallback, type MutableRefObject, useEffect } from 'react';
import {
  type History,
  createHistory,
  execute as historyExecute,
  type HistoryStep,
  undo as historyUndo,
  redo as historyRedo,
  canUndo as historyCanUndo,
  canRedo as historyCanRedo,
} from '../../domain/command/history';
import { createRedoPreferenceRegistry, type RedoPreferenceRegistry } from './redo-preference';
import {
  createUndoFrameLabels,
  soleTouchedFeatureName,
  type UndoFrameLabels,
} from './undo-frame-label';
import type { Command } from '../../domain/command/index';
import { withRetiredFeatureIds } from '../../domain/persistence/retired-ids';
import type { NextTargetPreference } from '../../domain/selection';
import { timePointYear, type TimePoint } from '../../domain/time/time-point';
import { getCalendar } from '../../domain/time/calendar';
import { clampToRange } from '../timeline/time-display';
import { featureByIdAt } from '../live-lookup';
import { resolveGoverningSeries } from '../time/governing-series';
import { deferredIntentStillCurrent } from '../shell/deferred-intent';
import type { PropertyDraftStatusStore } from '../property/draft-status';
import type { AskBeforeDraftOwnerVanishes } from '../property/draft-vanish-guard';
import { maybeComposeAutoRecolor } from '../coloring/recolor-binding';
import { RESULT_STRINGS, commandLabelJa } from '../shell/command-result';
import { type ProcessResult, PROCESS_STATUS } from '../../domain/consistency/index';
import type { ProjectSettings } from './settings';
import { createProjectSettingsChangeCommand, type PreparedProjectSettingsChange } from '../settings/settings-command';
import { toPersistedUiSettings } from '../file-ops/ui-settings-bridge';
import { createSessionStore } from './store';
import type { DomainRoot } from '../consistency-context';
import type { BasemapStaging } from '../file-ops/basemap-staging';
import type { RecordCommand, RecordCommit, RecordCommitOptions } from '../commit-ports';
import { goneAggregatesStatus } from '../property/end-here-impact';
import {
  type CommandRefusal,
  COMMAND_REFUSAL,
  COMMAND_ID,
  type CommandRegistry,
} from '../shell/commands';
import { SURVEY_STRINGS } from '../survey/index';
import { STATUS_STRINGS } from '../shell/strings';
import type { StatusAction, StatusMessageStore } from '../shell/status-message';

/** {@link useEditHistory} が組み立て（App.tsx）から受け取るもの。 */
export interface EditHistoryDeps {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly announceResult: (text: string) => void;
  /** 出したばかりの結果の後ろに文を続ける。 */
  readonly announceAfterResult: (text: string) => void;
  readonly basemapStaging: BasemapStaging;
  readonly keepRangeClampNotice: (commit: () => void) => void;
  readonly propertyDraftStatus: PropertyDraftStatusStore;
}

export interface EditHistory {
  readonly historyRef: MutableRefObject<History<DomainRoot>>;
  readonly lastCommittedDomainRef: MutableRefObject<DomainRoot>;
  readonly redoPreferenceRef: MutableRefObject<RedoPreferenceRegistry<DomainRoot>>;
  readonly undoFrameLabelsRef: MutableRefObject<UndoFrameLabels<DomainRoot>>;
  readonly refreshUndoRedoEnabled: () => void;
  readonly recordCommand: RecordCommand;
  readonly recordCommit: RecordCommit;
  readonly prepareProjectSettingsChange: (next: ProjectSettings) => PreparedProjectSettingsChange | null;
}

/**
 * 履歴の 1 歩の後の記録に、作業リストにだけ残った番号の覚えを持たせる（B640）。確定・取り消し・やり直しの全部が通す。
 */
function withRetiredIds(
  store: ReturnType<typeof createSessionStore<DomainRoot>>,
  step: HistoryStep<DomainRoot>,
): HistoryStep<DomainRoot> {
  const held = store.getState().ledger.bundle?.members.map((m) => m.featureId) ?? [];
  const state = withRetiredFeatureIds(step.history.state, held);
  return state === step.history.state ? step : { ...step, history: { ...step.history, state } };
}

export function useEditHistory({
  store,
  announceResult,
  announceAfterResult,
  basemapStaging,
  keepRangeClampNotice,
  propertyDraftStatus,
}: EditHistoryDeps): EditHistory {
  // U12 — the LIVE undo/redo history (FR-73 / FR-74 / FR-94). The composition root
  // OWNS the History<DomainRoot>; every committed edit (add / knife / conflict-
  // resolution) is recorded as ONE undo unit through {@link recordCommit}, and
  // EditUndo / EditRedo apply its output back through the single store-write path
  // (教訓 5.11). The history is reset on a whole-state swap (load / new) because the
  // command stack of the OLD project is meaningless against the NEW one
  // (consistency-binding's whole-state-swap commands ignore the live input state,
  // so a stale stack would replay foreign states — 教訓 5.20 / 5.22).
  // FR-74: the undo-stack depth limit is a configurable app setting (undoStackSize),
  // so the live history is created at the CONFIGURED limit (not the hard-coded
  // DEFAULT_HISTORY_LIMIT) and re-bounded whenever the setting changes (subscription
  // below). withLimit is wired here — the SAME single seam createHistory uses — so the
  // FR-74 上限変更可 contract is actually reachable from the UI (was: withLimit had no
  // caller, 教訓 5.7「ロジックがあっても UI から呼ばれない」).
  const historyRef = useRef<History<DomainRoot>>(
    createHistory(store.getState().domain, store.getState().appSettings.undoStackSize),
  );

  // The last domain WE committed (or reset to). The store subscription uses it to
  // tell an external whole-state swap (file load / new) from our own edit commit:
  // when store.domain changes to something we did not just write, reset the history
  // to that new baseline (its old stack cannot apply to the new project).
  const lastCommittedDomainRef = useRef<DomainRoot>(store.getState().domain);

  // 第6波 redo-drops-selection-preference: the selection preference a commit
  // promotes (次対象昇格 — the created / merged / reparented feature) is a UI-layer
  // value the pure Command does NOT carry, so a plain redo (which replays the
  // Command through applyUndoRedoResult) could not recover it and left the promoted
  // feature un-selected after add→undo→redo. We remember the preference per Command
  // at record time and look it back up for the exact Command a redo re-applies. undo
  // stays unchanged (deleted features drop via reresolve Step1; nothing to promote).
  const redoPreferenceRef = useRef(createRedoPreferenceRegistry<DomainRoot>());
  const undoFrameLabelsRef = useRef(createUndoFrameLabels<DomainRoot>());

  // Re-evaluate the EditUndo / EditRedo enabled gates after any history change so
  // the menu / shortcut reflect availability immediately (FR-74). The registry's
  // canRun closures read the history ref live; this只 nudges any listeners via a
  // version counter so the shell re-renders the menu gate.
  const [, setHistoryVersion] = useState(0);
  const refreshUndoRedoEnabled = useCallback(() => {
    setHistoryVersion((v) => v + 1);
  }, []);

  // Record a committed U13 result as ONE history entry AND reflect it into the
  // store with selection re-resolution (教訓 5.11). `historyExecute` runs the
  // command's whole-state-swap (it ignores history.state and returns the captured
  // committed state + CommandResult), so the derived result is exact regardless of
  // the stack. The committed domain becomes the new history root; we tag it so the
  // load/new subscription below does NOT mistake our own commit for an external swap.
  //
  // fr100 — the ONE auto-recolor funnel (FR-100 / FR-101): EVERY commit path in the
  // app funnels through THIS callback, so wrapping here guarantees structure +
  // auto-recolor land as ONE undo unit on every path (add / knife / merge / reparent
  // / ring-edit / drill / edit-drag / property・スタイル edit — incl. autoColorEnabled
  // トグル・パレット変更 — / 詳細文書 / vertex-delete / 全錨 delete / interval /
  // unshare / conflict-modal commit), never a second漏斗 (教訓 5.13 / 5.29).
  // `anchorTime` is REQUIRED and is the COMMAND's own commit/anchor time — NOT read
  // from the store here — because each commit path states the time it actually wrote
  // at. 素性の保存は **現在時刻**（増分 2 / 設計書 §D.3。以前は「選択中の錨の開始時刻」
  // だったが、その契約はもう無い）、存続期間の編集は動かした錨の時刻で、どちらも
  // 描画中の時刻とずれうる。各呼び出し元が自分の時刻を言う（全コミット経路 threaded below）。 maybeComposeAutoRecolor SHORT-
  // CIRCUITS to the unwrapped command when no auto-color target is effective at that
  // time (the 722-feature all-manual実データ: nothing changes, no adjacency graph is
  // ever built — the per-commit perf gate).
  const recordCommand = useCallback(
    (
      command: Command<DomainRoot>,
      preference: NextTargetPreference | undefined,
      anchorTime: TimePoint,
      undoLabelTime: TimePoint = anchorTime,
      preparedCommand?: Command<DomainRoot>,
    ): boolean => {
      // 全部の確定がここを通る。履歴を進める前に断る（店で断ると履歴だけ進む。B120）。
      // **記録したかを返す**: 呼び手は真のときだけ成功の文を出し、板や印を片付ける。
      if (store.getState().refuseEditDuringLoad()) return false;
      const wrapped = preparedCommand ?? maybeComposeAutoRecolor(command, historyRef.current.state, anchorTime);
      const before = historyRef.current.state;
      const step = withRetiredIds(store, historyExecute(historyRef.current, wrapped));
      historyRef.current = step.history;
      undoFrameLabelsRef.current.remember(
        wrapped,
        soleTouchedFeatureName(step.result.touched, before, step.history.state, undoLabelTime),
      );
      lastCommittedDomainRef.current = step.history.state;
      // Remember this commit's next-target preference so a later redo of the SAME
      // command re-promotes it (第6波 redo-drops-selection-preference). Keyed to the
      // WRAPPED command — that is the exact object the history stack replays on redo.
      redoPreferenceRef.current.remember(wrapped, preference);
      store.getState().applyCommandResult(step.history.state, step.result, preference);
      refreshUndoRedoEnabled();
      // D1: 全編集経路がここを通るので、結果もここから 1 回だけ出す。`Command.label`
      // （内部の英語）は `commandLabelJa` の写像表で出口 1 か所で日本語にする
      // （開発ガイド §5.51 / `docs/実装済み.md` の B7）。対象の名前を運ぶのは別の作業なので、
      // 名前を知っている呼び出し元（削除）だけが直後に自分の文言で上書きする。
      announceResult(RESULT_STRINGS.done(commandLabelJa(wrapped.label)));
      return true;
    },
    [store, refreshUndoRedoEnabled, announceResult],
  );

  const recordCommit = useCallback(
    (
      result: ProcessResult<DomainRoot>,
      preference: NextTargetPreference | undefined,
      anchorTime: TimePoint,
      { recolored = false, mergedAwayIds = [] }: RecordCommitOptions = {},
    ): string => {
      if (result.status !== PROCESS_STATUS.Committed) return '';
      const before = historyRef.current.state;
      if (!recordCommand(result.command, preference, anchorTime, anchorTime, recolored ? result.command : undefined)) return '';
      // 確定の手続きを通る操作は、重なりの有無によらず全部ここで記録するので、無くなった上位領域はここで言う（B573・B575）。
      const gone = goneAggregatesStatus(before, result.state, mergedAwayIds, getCalendar(before.settings.calendarId));
      if (gone !== '') announceAfterResult(gone);
      return gone;
    },
    [recordCommand, announceAfterResult],
  );

  // 設定の板の［保存］で変わったプロジェクト設定を、ほかの編集と同じ recordCommand の漏斗に通して
  // 取り消しの 1 手にする（バグ狩り 2026-11-08-3 の 1-4。FR-73。以前はパレットだけが命令で、ほかの
  // 鍵は店へ書くだけだったので、直後の Ctrl+Z がその前の別の編集を黙って戻した）。命令は設定を
  // root.uiSettings.project へ書き、店は確定・取り消し・やり直しのたびに写し返す
  // （readDomainProjectSettings）。パレットが変われば maybeComposeAutoRecolor が塗り直しを同じ 1 手に
  // 入れる（FR-109 の追記の裁定）。何も変わらなければ命令を作らない（教訓 5.24）。自動配色の隣接は
  // いま見ている年で見る。
  const prepareProjectSettingsChange = useCallback(
    (next: ProjectSettings): PreparedProjectSettingsChange | null => {
      const before = store.getState();
      const staged = basemapStaging.peek();
      const stageRevision = basemapStaging.readSaveRevision();
      const history = historyRef.current;
      const draft = propertyDraftStatus.readSettingsDraftProbe();
      const calendar = getCalendar(before.domain.settings.calendarId);
      const nextBaseMap = staged === null ? undefined : { source: staged.source, meta: staged.meta };
      const command = createProjectSettingsChangeCommand(
        before.domain, next, () => toPersistedUiSettings(before.projectSettings), nextBaseMap,
      );
      if (command === null) return null;
      const prepared = maybeComposeAutoRecolor(command, before.domain, before.currentTime);
      const time = clampToRange(
        before.currentTime, timePointYear(next.timelineMinYear), timePointYear(next.timelineMaxYear), calendar,
      );
      // 保存すると右サイドバーの入力が失われるか（年が範囲へ寄る・自動配色で姿が変わるか錨ができる）。
      // 自動配色が動かなければ、設定の変更は地物に触らない。
      const losesDraft = (): boolean => {
        if (draft === null) return false;
        const projected = prepared === command ? before.domain : prepared.execute(before.domain).state;
        return draft.wouldLose(
          featureByIdAt(projected, time, draft.featureId) ?? null,
          resolveGoverningSeries(projected, draft.featureId, time, calendar)?.series ??
            projected.histories.find((entry) => entry.featureId === draft.featureId)?.series ?? null,
          time,
        );
      };
      const needsPropertyConsent = losesDraft();
      let used = false;
      return {
        needsPropertyConsent,
        commit: () => {
          const live = store.getState();
          if (used || historyRef.current !== history || history.state !== before.domain ||
              basemapStaging.readSaveRevision() !== stageRevision ||
              live.projectSettings !== before.projectSettings || live.appSettings !== before.appSettings ||
              propertyDraftStatus.readSettingsDraftProbe() !== draft ||
              !deferredIntentStillCurrent(before, live, () => {}, calendar)) return false;
          used = true;
          // 先に参照へ画像を結ぶが、置いた画像を取り出すのは記録に成功してから。
          if (staged !== null && nextBaseMap !== undefined) {
            if (basemapStaging.bytesOf(before.domain.baseMap) === undefined) {
              const current = basemapStaging.readCurrentBytes();
              if (current !== undefined) basemapStaging.remember(before.domain.baseMap, current);
            }
            basemapStaging.remember(nextBaseMap, staged.bytes);
          }
          let accepted = false;
          keepRangeClampNotice(() => {
            accepted = recordCommand(command, undefined, before.currentTime, before.currentTime, prepared);
          });
          if (accepted && needsPropertyConsent) draft?.discard();
          if (accepted && staged !== null && basemapStaging.readSaveRevision() === stageRevision) basemapStaging.take();
          return accepted;
        },
      };
    },
    [store, recordCommand, keepRangeClampNotice, basemapStaging, propertyDraftStatus],
  );
  return {
    historyRef,
    lastCommittedDomainRef,
    redoPreferenceRef,
    undoFrameLabelsRef,
    refreshUndoRedoEnabled,
    recordCommand,
    recordCommit,
    prepareProjectSettingsChange,
  };
}

/** {@link useUndoRedoCommands} が組み立て（App.tsx）から受け取るもの。 */
export interface UndoRedoCommandsDeps
  extends Pick<
    EditHistory,
    'historyRef' | 'lastCommittedDomainRef' | 'refreshUndoRedoEnabled' | 'undoFrameLabelsRef' | 'redoPreferenceRef'
  > {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly restoreRemovedSurveyLine: () => boolean;
  /** 道具が戻す点を持っていれば、その点を戻して真（B405）。無ければ偽。 */
  readonly undoToolPoint: () => boolean;
  /** 道具が戻す点を持っているか（メニューの有効無効と断り文。B405）。 */
  readonly hasToolPointUndo: () => boolean;
  readonly keepRangeClampNotice: (commit: () => void) => void;
  readonly statusMessageStore: StatusMessageStore;
  readonly surveyRestoreActionRef: MutableRefObject<StatusAction | null>;
  readonly registry: CommandRegistry;
  readonly askBeforeDraftOwnerVanishes: AskBeforeDraftOwnerVanishes;
}

/** 取り消し・やり直しの命令の登録と、消した測量の線の覚えの見張り。 */
export function useUndoRedoCommands({
  historyRef,
  lastCommittedDomainRef,
  store,
  refreshUndoRedoEnabled,
  restoreRemovedSurveyLine,
  undoToolPoint,
  hasToolPointUndo,
  undoFrameLabelsRef,
  keepRangeClampNotice,
  statusMessageStore,
  redoPreferenceRef,
  surveyRestoreActionRef,
  registry,
  askBeforeDraftOwnerVanishes,
}: UndoRedoCommandsDeps): void {
  // Register the U12 undo / redo commands on the SAME registry the menu + shortcuts
  // dispatch (single truth source, 教訓 5.13). Each applies the history step back
  // through the store and bumps the gate. `canRun` gates on stack availability so
  // an empty stack disables the menu item AND the shortcut together (FR-74).
  useEffect(() => {
    // 取り消し・やり直しの 1 歩を店へ当てる。背景地図の差し替えは、設定の変更と同じ命令として履歴に
    // 載る（バグ狩り 2026-11-08-4 の 1-4）ので、以前のように「いまの背景地図を接ぎ木して取り消せなく
    // する」ことはしない。戻った根の背景地図の参照に合わせて、保存用・表示用の画像のバイトは
    // FileOpsController の購読が合わせる。
    const applyHistoryStep = (
      step: HistoryStep<DomainRoot>,
      preference: NextTargetPreference | undefined,
    ): void => {
      const { history, result } = withRetiredIds(store, step);
      historyRef.current = history;
      lastCommittedDomainRef.current = history.state;
      store.getState().applyUndoRedoResult(history.state, result, preference);
      refreshUndoRedoEnabled();
    };
    // 入力している地物が居なくなる 1 歩は、当てる前に聞く（B555）。
    const stepAfterAsking = (step: HistoryStep<DomainRoot>, apply: () => void): void => {
      const commit = (): boolean => { apply(); return true; };
      if (!askBeforeDraftOwnerVanishes(step.history.state, commit)) commit();
    };
    const runUndo = (): void => {
      // **道具が戻す点を持っている間は、編集メニューの「元に戻す」もその点を戻す**
      // （B405 所有者裁定 2026-12-22 の (イ)）。メニューは Ctrl+Z の行き先の写しで、
      // 点を打っている最中に直前の確定操作を取り消すと、描きかけと履歴が食い違う。
      // 知らせ文は出さない（Ctrl+Z・［1 つ戻す］と同じく無言）。
      if (undoToolPoint()) return;
      // **測量の線を消した直後の Ctrl+Z は、その線を戻す**（増分 8C の手直し / 反証 #2）。
      // 地物の取り消しへは流さない ―― 反射で押した Ctrl+Z が、関係のない直前の編集
      // （別の年・画面の外のことがある）を黙って取り消していた。覚えは次の編集・測量の操作・
      // 道具の持ち替えで捨てられる（`survey-state.ts` の `removed`）ので、そのあとは従来どおり。
      if (restoreRemovedSurveyLine()) return;
      // D1: これから取り消される操作の名前は、**取り消す前の** undo スタックの先頭にある。
      const undoneLabel = undoFrameLabelsRef.current.labelOf(historyRef.current.undoStack.at(-1));
      // 取り消す操作が頂点を新しい番号へ付け替えていたら、逆向きの付け替えを
      // 渡して選択を旧番号で保つ（渡さないと選択が外れ、やり直しても
      // 選んでいた頂点の一部しか動かない）。
      const preference = redoPreferenceRef.current.preferenceForNextUndo(historyRef.current);
      const step = historyUndo(historyRef.current);
      if (step.history === historyRef.current) return; // empty stack: no-op
      // bughunt (全 undo 後の dirty 解消): an undo recomputes projectDirty against the
      // last SAVED baseline (applyUndoRedoResult) instead of forcing it true, so undoing
      // back to the saved state clears the unsaved-changes warning. An ordinary edit
      // still dirties through applyCommandResult (recordCommand) — that path is unchanged.
      // 設定の取り消しで表示年が丸まったら、下書きを捨てた文を言い直す（保存と同じ 1 本）。
      stepAfterAsking(step, () => keepRangeClampNotice(() => {
        applyHistoryStep(step, preference);
        statusMessageStore.success(RESULT_STRINGS.undone(undoneLabel));
      }));
    };
    const runRedo = (): void => {
      // Recover the preference the commit promoted for the command redo re-applies
      // (the top of the CURRENT redo stack) BEFORE the transition pops it, so the
      // promoted selection is restored on redo (第6波 redo-drops-selection-preference).
      const preference = redoPreferenceRef.current.preferenceForNextRedo(
        historyRef.current,
      );
      // D1: やり直される操作の名前は、**やり直す前の** redo スタックの先頭にある。
      const redoneLabel = undoFrameLabelsRef.current.labelOf(historyRef.current.redoStack.at(-1));
      const step = historyRedo(historyRef.current);
      if (step.history === historyRef.current) return;
      // Symmetric to runUndo: a redo recomputes dirty against the saved baseline (redoing
      // away from the saved state re-dirties; redoing back onto it stays clean).
      stepAfterAsking(step, () => keepRangeClampNotice(() => {
        applyHistoryStep(step, preference);
        statusMessageStore.success(RESULT_STRINGS.redone(redoneLabel));
      }));
    };
    const reportHistoryRefusal = (reason: CommandRefusal, undo = false): void => {
      if (reason !== COMMAND_REFUSAL.ViewOnly) return;
      // 鍵を開けると消した線の覚えがなくなる。まだ横のボタンで戻せるときだけ、そちらを案内する。
      const surveyAction = surveyRestoreActionRef.current;
      const hasRemovedSurveyLine = undo && store.getState().survey.removed !== null;
      const canRestoreSurveyLine = surveyAction !== null && statusMessageStore.get()?.action === surveyAction;
      // 戻す物・やり直す物が無ければ、鍵を開けても戻せる物は無いので鍵の案内はしない。
      // やり直しで測量の線の［戻す］が見えているときは、［戻す］と取り違えないよう分けて言う。
      const nothingToStep = undo
        ? !historyCanUndo(historyRef.current) && !hasToolPointUndo()
        : !historyCanRedo(historyRef.current);
      statusMessageStore.refusalKeepingAction(
        hasRemovedSurveyLine
          ? canRestoreSurveyLine ? SURVEY_STRINGS.restoreLineViewOnly : SURVEY_STRINGS.restoreLineHiddenViewOnly
          : nothingToStep
            ? undo ? STATUS_STRINGS.undoNothing : STATUS_STRINGS.redoNothing
            : !undo && canRestoreSurveyLine
              ? STATUS_STRINGS.redoViewOnlyWithSurveyRestore
              : STATUS_STRINGS.historyViewOnly,
      );
    };
    registry.register(COMMAND_ID.EditUndo, {
      run: runUndo,
      onRefused: (reason) => reportHistoryRefusal(reason, true),
      canRun: () =>
        historyCanUndo(historyRef.current) ||
        store.getState().survey.removed !== null ||
        hasToolPointUndo(),
    });
    registry.register(COMMAND_ID.EditRedo, {
      run: runRedo,
      onRefused: reportHistoryRefusal,
      canRun: () => historyCanRedo(historyRef.current),
    });
    return () => {
      registry.unregister(COMMAND_ID.EditUndo);
      registry.unregister(COMMAND_ID.EditRedo);
    };
  }, [
    registry,
    store,
    refreshUndoRedoEnabled,
    statusMessageStore,
    restoreRemovedSurveyLine,
    undoToolPoint,
    hasToolPointUndo,
    keepRangeClampNotice,
    askBeforeDraftOwnerVanishes,
  ]);

  // 増分 8C の手直し（反証 #2）: 消した測量の線の覚えが変わったら、元に戻すの可否（メニュー・
  // 状態行の取り消し枠）を描き直し、覚えが捨てられたら状態行の［戻す］ボタンだけを外す。
  useEffect(() => {
    return store.subscribe((s, prev) => {
      if (s.survey.removed === prev.survey.removed) return;
      if (s.survey.removed === null && surveyRestoreActionRef.current !== null) {
        const message = statusMessageStore.get();
        if (message?.action === surveyRestoreActionRef.current && message.text === SURVEY_STRINGS.restoreLineViewOnly) {
          statusMessageStore.set(SURVEY_STRINGS.restoreLineUnavailable, message.tone);
        } else {
          statusMessageStore.dropAction(surveyRestoreActionRef.current);
        }
      }
      refreshUndoRedoEnabled();
    });
  }, [store, statusMessageStore, refreshUndoRedoEnabled]);
}
