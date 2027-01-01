// 取り消し・やり直しの履歴と、確定を履歴に 1 件として記録する関数（recordCommand・recordCommit）、
// 設定の変更履歴を持つ hook。App.tsx の 1 か所で呼び出す。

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
import type { NextTargetPreference } from '../../domain/selection';
import type { TimePoint } from '../../domain/time/time-point';
import { getCalendar } from '../../domain/time/calendar';
import { deferredIntentStillCurrent } from '../shell/deferred-intent';
import type { AskBeforeHistoryToolInputVanishes } from '../shell/history-tool-draft';
import type { PropertyDraftStatusStore } from '../property/draft-status';
import { settingsDraftWouldLose, type AskBeforeDraftOwnerVanishes } from '../property/draft-vanish-guard';
import { maybeComposeAutoRecolor } from '../coloring/recolor-binding';
import { RESULT_STRINGS, commandLabelJa } from '../shell/command-result';
import { type ProcessResult, PROCESS_STATUS } from '../../domain/consistency/index';
import type { ProjectSettings } from './settings';
import { createProjectSettingsChangeCommand, type PreparedProjectSettingsChange } from '../settings/settings-command';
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

export function useEditHistory({
  store,
  announceResult,
  announceAfterResult,
  basemapStaging,
  keepRangeClampNotice,
  propertyDraftStatus,
}: EditHistoryDeps): EditHistory {
  // 取り消し・やり直しの履歴。すべての確定を 1 件ずつここに追加する。読み込み・新規作成では破棄する
  // （前のプロジェクトのコマンドは適用できない）。
  const historyRef = useRef<History<DomainRoot>>(
    createHistory(store.getState().domain, store.getState().appSettings.undoStackSize),
  );

  // このフックが最後に書き込んだルート状態。異なるものに変わったら、読み込み・新規作成とみなして
  // 履歴を破棄する。
  const lastCommittedDomainRef = useRef<DomainRoot>(store.getState().domain);

  // 確定のときに選んだ次の対象。やり直しで選択を戻すのに使う（`redo-preference.ts`）。
  const redoPreferenceRef = useRef(createRedoPreferenceRegistry<DomainRoot>());
  const undoFrameLabelsRef = useRef(createUndoFrameLabels<DomainRoot>());

  // 履歴が変わったら、メニューの有効・無効を描き直す。
  const [, setHistoryVersion] = useState(0);
  const refreshUndoRedoEnabled = useCallback(() => {
    setHistoryVersion((v) => v + 1);
  }, []);

  // 確定を履歴に 1 件として記録し、ストアへ反映する。自動配色もここで同じ 1 件に含める。
  //
  // `anchorTime` は実際に書いた年。存続期間の編集などで表示中の年と違うことがあるので、呼び出し側が
  // 必ず渡す。
  const recordCommand = useCallback(
    (
      command: Command<DomainRoot>,
      preference: NextTargetPreference | undefined,
      anchorTime: TimePoint,
      undoLabelTime: TimePoint = anchorTime,
      preparedCommand?: Command<DomainRoot>,
    ): boolean => {
      // 履歴を進める前に拒否する（ストア側で拒否すると履歴だけ進む）。記録したかどうかを返すので、
      // 呼び出し側は真のときだけ成功を通知する。
      if (store.getState().refuseEditDuringLoad()) return false;
      const wrapped = preparedCommand ?? maybeComposeAutoRecolor(command, historyRef.current.state, anchorTime);
      const before = historyRef.current.state;
      const step = historyExecute(historyRef.current, wrapped);
      historyRef.current = step.history;
      undoFrameLabelsRef.current.remember(
        wrapped,
        soleTouchedFeatureName(step.result.touched, before, step.history.state, undoLabelTime),
      );
      lastCommittedDomainRef.current = step.history.state;
      // やり直しで再生されるのは包んだ後のコマンドなので、それをキーにする。
      redoPreferenceRef.current.remember(wrapped, preference);
      store.getState().applyCommandResult(step.history.state, step.result, preference);
      refreshUndoRedoEnabled();
      // 結果はここで 1 回だけ通知する。名前を持つ呼び出し側（削除）だけが、直後に独自の文言で
      // 上書きする。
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
      { recolored = false, mergedAwayIds = [], editedFeatureId }: RecordCommitOptions = {},
    ): string => {
      if (result.status !== PROCESS_STATUS.Committed) return '';
      const before = historyRef.current.state;
      if (!recordCommand(result.command, preference, anchorTime, anchorTime, recolored ? result.command : undefined)) return '';
      // すべての確定が通るので、無くなった上位領域もここで知らせる。
      const gone = goneAggregatesStatus(
        before, result.state, mergedAwayIds, getCalendar(before.settings.calendarId), editedFeatureId,
      );
      if (gone !== '') announceAfterResult(gone);
      return gone;
    },
    [recordCommand, announceAfterResult],
  );

  // 設定のダイアログの［保存］を、取り消し履歴の 1 件にする。パレットが変われば、自動配色の塗り
  // 直しも同じ 1 件に含める。隣接は表示中の年で判定する。何も変わらなければコマンドを作らない。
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
        before.domain, next, nextBaseMap,
      );
      if (command === null) return null;
      const prepared = maybeComposeAutoRecolor(command, before.domain, before.currentTime);
      // 自動配色が動かなければ、設定の変更で地物は変わらない。
      const projected = draft === null || prepared === command ? before.domain : prepared.execute(before.domain).state;
      const needsPropertyConsent = settingsDraftWouldLose(draft, projected, next, before.currentTime, calendar);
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
          // 記録に成功してから、置いた画像を取り出す。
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

export interface UndoRedoCommandsDeps
  extends Pick<
    EditHistory,
    'historyRef' | 'lastCommittedDomainRef' | 'refreshUndoRedoEnabled' | 'undoFrameLabelsRef' | 'redoPreferenceRef'
  > {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly restoreRemovedSurveyLine: () => boolean;
  /** ツールに戻せる点があれば戻して真を返す。 */
  readonly undoToolPoint: () => boolean;
  /** ツールに戻せる点があるか。 */
  readonly hasToolPointUndo: () => boolean;
  readonly keepRangeClampNotice: (commit: () => void) => void;
  readonly statusMessageStore: StatusMessageStore;
  readonly surveyRestoreActionRef: MutableRefObject<StatusAction | null>;
  readonly registry: CommandRegistry;
  readonly askBeforeDraftOwnerVanishes: AskBeforeDraftOwnerVanishes;
  readonly askBeforeHistoryToolInputVanishes?: AskBeforeHistoryToolInputVanishes;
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
  askBeforeHistoryToolInputVanishes,
}: UndoRedoCommandsDeps): void {
  // メニューとショートカットは同じコマンドを通る。戻せるものが無ければ両方とも無効にする。
  useEffect(() => {
    // 取り消し・やり直しの 1 操作をストアへ適用する。背景地図の画像のバイト列は、
    // `FileOpsController` がルート状態の参照に合わせる。
    const applyHistoryStep = (
      step: HistoryStep<DomainRoot>,
      preference: NextTargetPreference | undefined,
    ): void => {
      const { history, result } = step;
      historyRef.current = history;
      lastCommittedDomainRef.current = history.state;
      store.getState().applyUndoRedoResult(history.state, result, preference);
      refreshUndoRedoEnabled();
    };
    // 1 手で入力中の地物が消える、または年の補正で入力先が変わるときは、適用の前に確認する。
    const stepAfterAsking = (step: HistoryStep<DomainRoot>, apply: () => void): void => {
      const askRight = (): void => {
        const commit = (): boolean => { apply(); return true; };
        if (!askBeforeDraftOwnerVanishes(step.history.state, commit)) commit();
      };
      if (!askBeforeHistoryToolInputVanishes?.(step.history.state, askRight)) askRight();
    };
    const runUndo = (): void => {
      // ツールに戻せる点がある間は、メニューの「元に戻す」も Ctrl+Z と同じくその点を戻す。
      if (undoToolPoint()) return;
      // 測量の線を消した直後の Ctrl+Z は、その線を戻す。地物の取り消しへ回すと、関係のない直前の
      // 編集が気づかないうちに取り消されてしまう。
      if (restoreRemovedSurveyLine()) return;
      // 取り消す操作の名前は、取り消す前に読む。
      const undoneLabel = undoFrameLabelsRef.current.labelOf(historyRef.current.undoStack.at(-1));
      // 頂点の番号を替えた操作なら、逆向きの対応を渡して選択を保つ。
      const preference = redoPreferenceRef.current.preferenceForNextUndo(historyRef.current);
      const step = historyUndo(historyRef.current);
      if (step.history === historyRef.current) return;
      stepAfterAsking(step, () => keepRangeClampNotice(() => {
        applyHistoryStep(step, preference);
        statusMessageStore.success(RESULT_STRINGS.undone(undoneLabel));
      }));
    };
    const runRedo = (): void => {
      // 選び直す対象は、やり直す前に読む。
      const preference = redoPreferenceRef.current.preferenceForNextRedo(
        historyRef.current,
      );
      // やり直す操作の名前は、やり直す前に読む。
      const redoneLabel = undoFrameLabelsRef.current.labelOf(historyRef.current.redoStack.at(-1));
      const step = historyRedo(historyRef.current);
      if (step.history === historyRef.current) return;
      stepAfterAsking(step, () => keepRangeClampNotice(() => {
        applyHistoryStep(step, preference);
        statusMessageStore.success(RESULT_STRINGS.redone(redoneLabel));
      }));
    };
    const reportHistoryRefusal = (reason: CommandRefusal, undo = false): void => {
      if (reason !== COMMAND_REFUSAL.ViewOnly) return;
      // 編集ロックをオフにすると消した線の記録がなくなる。［戻す］で戻せる間は、そちらを案内する。
      const surveyAction = surveyRestoreActionRef.current;
      const hasRemovedSurveyLine = undo && store.getState().survey.removed !== null;
      const canRestoreSurveyLine = surveyAction !== null && statusMessageStore.get()?.action === surveyAction;
      // 戻すものが無ければ、編集ロックの案内はしない。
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
      onRefused: (reason) => {
        if (reason === COMMAND_REFUSAL.NotRunnable && hasToolPointUndo()) {
          statusMessageStore.refusalKeepingAction(STATUS_STRINGS.redoWhileDrawing);
        } else reportHistoryRefusal(reason);
      },
      canRun: () => !hasToolPointUndo() && historyCanRedo(historyRef.current),
      unavailableHint: () => hasToolPointUndo() ? STATUS_STRINGS.redoWhileDrawing : undefined,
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
    askBeforeHistoryToolInputVanishes,
  ]);

  // 消した測量の線の記録が変わったら、元に戻すの可否を再描画する。記録が破棄されたら、状態行の
  // ［戻す］を外す。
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
