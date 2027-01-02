// 地図の見え方を変えるコマンド（選択中の地物を中央に表示・グリッド・深さ）を登録する hook。
// 画面上の同じ機能の操作と、同じ値を更新する。

import { useEffect, type MutableRefObject } from 'react';

import type { FeatureId } from '../../domain/ids';
import type { DomainRoot } from '../consistency-context';
import { featureByIdAt, featuresAt } from '../live-lookup';
import { COMMAND_ID, type CommandRegistry } from '../shell/commands';
import type { StatusMessageStore } from '../shell/status-message';
import { APP_STRINGS, MENU_ITEM_LABELS } from '../shell/strings';
import type { createSessionStore } from '../state/store';

import { clampDepth, depthUpperLimit, maxDepthOf } from './depth-limit';
import { VIEW_COMMAND_TEXT } from './strings';

export interface MapDisplayCommandsDeps {
  readonly registry: CommandRegistry;
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly statusMessages: StatusMessageStore;
  readonly fitCameraToFeatureRef: MutableRefObject<((featureId: FeatureId) => boolean) | null>;
  readonly focusCameraOnSelection: () => void;
  /** ショートカットを止めるツールの作業状態と同じもの。メニューを開いても保持される。 */
  readonly toolDraftRef: MutableRefObject<boolean>;
}

export function useMapDisplayCommands({
  registry,
  store,
  statusMessages,
  fitCameraToFeatureRef,
  focusCameraOnSelection,
  toolDraftRef,
}: MapDisplayCommandsDeps): void {
  useEffect(() => {
    const fitSelection = (): void => {
      // F キーと同じ作業状態・理由で、描きかけを残して視点だけを移動しない。
      if (toolDraftRef.current) {
        statusMessages.refusalKeepingAction(APP_STRINGS.shortcutBusyTool(MENU_ITEM_LABELS[COMMAND_ID.ViewFitSelection]));
        return;
      }
      const { activeFeature, domain, currentTime } = store.getState();
      if (activeFeature === null) {
        statusMessages.failure(VIEW_COMMAND_TEXT.fitNoSelection);
        return;
      }
      if (featureByIdAt(domain, currentTime, activeFeature) === undefined) {
        statusMessages.failure(VIEW_COMMAND_TEXT.fitAbsent);
        return;
      }
      // 前に出した断りは、できるようになったら残さない。
      const shown = statusMessages.get()?.text;
      if (shown === VIEW_COMMAND_TEXT.fitNoSelection || shown === VIEW_COMMAND_TEXT.fitAbsent) {
        statusMessages.clear();
      }
      focusCameraOnSelection();
    };
    const toggleGrid = (): void => {
      const s = store.getState();
      s.setGridVisibleOverride(!(s.gridVisibleOverride ?? s.projectSettings.gridVisible));
    };
    const stepDepth = (delta: 1 | -1): void => {
      const s = store.getState();
      const upper = depthUpperLimit(maxDepthOf(featuresAt(s.domain, s.currentTime)));
      const before = s.displayControl.globalDepth;
      // 「深さ ▾」の − ／ ＋ と同じく、端に達しているときは動かさない。
      if (delta === -1 ? before <= 0 : before >= upper) {
        statusMessages.failure(
          delta === -1 ? VIEW_COMMAND_TEXT.depthAtMin : VIEW_COMMAND_TEXT.depthAtMax(upper),
        );
        return;
      }
      const next = clampDepth(before + delta, upper);
      s.setGlobalDepth(next);
      statusMessages.success(VIEW_COMMAND_TEXT.depthChanged(next));
    };
    registry.register(COMMAND_ID.ViewFitSelection, {
      run: fitSelection,
      canRun: () => fitCameraToFeatureRef.current !== null,
    });
    registry.register(COMMAND_ID.ViewToggleGrid, { run: toggleGrid });
    registry.register(COMMAND_ID.ViewDepthDown, { run: () => stepDepth(-1) });
    registry.register(COMMAND_ID.ViewDepthUp, { run: () => stepDepth(1) });
    return () => {
      registry.unregister(COMMAND_ID.ViewFitSelection);
      registry.unregister(COMMAND_ID.ViewToggleGrid);
      registry.unregister(COMMAND_ID.ViewDepthDown);
      registry.unregister(COMMAND_ID.ViewDepthUp);
    };
  }, [registry, store, statusMessages, fitCameraToFeatureRef, focusCameraOnSelection, toolDraftRef]);
}
