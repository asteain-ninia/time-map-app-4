// 測量の線 1 本ずつの操作: 右クリックメニューの項目・線の削除・直前に消した線を戻す。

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
  /** 状態行の［戻す］。消した線の記録が無くなったら、`useUndoRedoCommands` がボタンだけを外す。 */
  readonly surveyRestoreActionRef: MutableRefObject<StatusAction | null>;
  readonly surveyMenuItemsFor: (lineIds: readonly number[]) => readonly SurveyLineMenuItem[];
  readonly removeSurveyLine: (lineId: number) => void;
}

export function useSurveyLineCommands(
  store: StoreApi<SessionStore<DomainRoot>>,
  statusMessageStore: StatusMessageStore,
): SurveyLineCommands {
  /** 最後に消した線を戻す。状態行の［戻す］と、直後の Ctrl+Z が使う。無ければ何もせず `false`。 */
  const restoreRemovedSurveyLine = useCallback((): boolean => {
    if (!store.getState().surveyRestoreRemovedLine()) return false;
    statusMessageStore.success(SURVEY_STRINGS.lineRestored);
    return true;
  }, [store, statusMessageStore]);
  /** 状態行の［戻す］。同じオブジェクトを使い回し、押したときに、最後に消した線を戻す。 */
  const surveyRestoreActionRef = useRef<StatusAction | null>(null);
  surveyRestoreActionRef.current ??= {
    label: SURVEY_STRINGS.restoreLineAction,
    run: () => {
      restoreRemovedSurveyLineRef.current();
    },
  };
  const restoreRemovedSurveyLineRef = useRef(restoreRemovedSurveyLine);
  restoreRemovedSurveyLineRef.current = restoreRemovedSurveyLine;

  /** 線を右クリックしたときの項目。メニューを開いたときに 1 度だけ作る。 */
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
  /** 線を消し、状態行に［戻す］を出す。もう無ければ何もしない。 */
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
