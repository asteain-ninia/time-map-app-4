// 測量の線 1 本ずつの操作: 右クリックメニューの項目・線の削除・直前に消した線を戻す（増分 8C）。

import { useCallback, useRef, type MutableRefObject } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import { createGeoParams } from '../../domain/geo/geo-params';
import type { DomainRoot } from '../consistency-context';
import { STATUS_TONE, type StatusAction, type StatusMessageStore } from '../shell/status-message';
import type { SessionStore } from '../state/store';
import { SURVEY_STRINGS } from './strings';
import { surveyLineMenuItems, type SurveyLineMenuItem } from './survey-menu';

export interface SurveyLineCommands {
  readonly restoreRemovedSurveyLine: () => boolean;
  /** 状態行の［戻す］。線の覚えが捨てられたら、`useUndoRedoCommands` の購読がこのボタンだけを外す。 */
  readonly surveyRestoreActionRef: MutableRefObject<StatusAction | null>;
  readonly surveyMenuItemsFor: (lineIds: readonly number[]) => readonly SurveyLineMenuItem[];
  readonly removeSurveyLine: (lineId: number) => void;
}

export function useSurveyLineCommands(
  store: StoreApi<SessionStore<DomainRoot>>,
  statusMessageStore: StatusMessageStore,
): SurveyLineCommands {
  /**
   * **直前に消した測量の線を戻す**（増分 8C の手直し / 反証 #2）。状態行の［戻す］と、
   * 線を消した直後の Ctrl+Z（`useUndoRedoCommands`）の 2 つの入口が、この 1 本を通る。
   * 覚えが無ければ何もしない（`false`）。
   */
  const restoreRemovedSurveyLine = useCallback((): boolean => {
    if (!store.getState().surveyRestoreRemovedLine()) return false;
    statusMessageStore.success(SURVEY_STRINGS.lineRestored);
    return true;
  }, [store, statusMessageStore]);
  /**
   * 状態行の［戻す］ボタン。**同じオブジェクトを使い回す** ―― 続けて 2 本消しても状態行の
   * 文は同じで、ボタンは押した時点の覚え（最後に消した 1 本）を読む。覚えが捨てられたら
   * `useUndoRedoCommands` の購読がボタンだけを外す（文は残す。教訓 5.12）。
   */
  const surveyRestoreActionRef = useRef<StatusAction | null>(null);
  surveyRestoreActionRef.current ??= {
    label: SURVEY_STRINGS.restoreLineAction,
    run: () => {
      restoreRemovedSurveyLineRef.current();
    },
  };
  const restoreRemovedSurveyLineRef = useRef(restoreRemovedSurveyLine);
  restoreRemovedSurveyLineRef.current = restoreRemovedSurveyLine;

  /**
   * 右クリックが測量の線に当たったときの項目（増分 8C / 設計書 §E.1 V15）。距離は
   * 読み取りと同じ `projectSettings` の 2 値から測る（教訓 5.29）。開いた瞬間に 1 度だけ呼ばれ、
   * メニューが項目を凍結する。
   */
  const surveyMenuItemsFor = useCallback(
    (lineIds: readonly number[]) => {
      const s = store.getState();
      return surveyLineMenuItems(
        s.survey.lines,
        lineIds,
        createGeoParams(s.projectSettings.equatorLengthKm, s.projectSettings.flattening),
      );
    },
    [store],
  );
  /**
   * 「この線を消す」。もう無い id（メニューを開いてからクリアした等）なら何もしない。
   * 消せたら状態行に「測量の線を消しました［戻す］」を出す（増分 8C の手直し / 反証 #2）。
   */
  const removeSurveyLine = useCallback(
    (lineId: number): void => {
      const before = store.getState().survey;
      store.getState().surveyRemoveLine(lineId);
      if (store.getState().survey === before) return;
      const action = surveyRestoreActionRef.current;
      statusMessageStore.set(SURVEY_STRINGS.lineRemoved, STATUS_TONE.Success, action ?? undefined);
    },
    [store, statusMessageStore],
  );

  return { restoreRemovedSurveyLine, surveyRestoreActionRef, surveyMenuItemsFor, removeSurveyLine };
}
