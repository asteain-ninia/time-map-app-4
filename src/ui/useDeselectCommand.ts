// Escape と編集メニューの［選択解除］（`COMMAND_ID.EditDeselect`）。
//
// 打鍵は共通の割り振り（`shell/useShortcuts`）を通り、ダイアログや道具の下書きが鍵盤を持っている間は
// 割り振りの側が止めるので、ここへは来ない。外すものが無いときは `canRun` が偽になり、メニューの項目も
// 押せなくなる。「読むだけ」で止めるのは `EDITING_COMMANDS` の関門である。

import { useEffect, type RefObject } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import { withoutVertexSet } from '../domain/selection';
import type { DomainRoot } from './consistency-context';
import { PROPERTY_STRINGS } from './property/index';
import type { PropertyDraftStatusStore } from './property/draft-status';
import { APP_STRINGS, COMMAND_ID } from './shell/index';
import type { CommandRegistry } from './shell/commands';
import { deferredIntentStillCurrent } from './shell/deferred-intent';
import { ESCAPE_STEP, escapeHasWork, nextEscapeStep } from './shell/escape-ladder';
import type { StatusMessageStore } from './shell/status-message';
import { TOOL_ID, isAddTool, isSelectTool } from './shell/tools';
import type { SessionStore } from './state/store';

export function useDeselectCommand({ registry, store, statusMessageStore, propertyDraftStatus, toolDraftRef, closeGuideRef }: {
  readonly registry: CommandRegistry;
  readonly store: StoreApi<SessionStore<DomainRoot>>;
  readonly statusMessageStore: StatusMessageStore;
  readonly propertyDraftStatus: PropertyDraftStatusStore;
  readonly toolDraftRef: RefObject<boolean>;
  /** 最初の案内が見えている間だけ、閉じる関数が入る。 */
  readonly closeGuideRef: RefObject<(() => void) | null>;
}): void {
  useEffect(() => {
    /**
     * **Escape の階段の下 4 段**（設計書 §D.4 / `shell/escape-ladder.ts`。増分 5c）。
     *
     * 旧版は 1 回で `clearSelection()`（頂点と地物を同時に空）だった。頂点を 3 つ
     * 選んだあと「地物だけ選んだ状態へ戻したい」ときに戻り道が無く、選び直しに
     * なっていた。**1 段ずつ戻す**ことで「連打すれば必ず素の状態」と「1 つ前へ戻る」
     * の両方が成り立つ。
     *
     * 上の段（板・ポップオーバー・入力欄・道具の下書き）は、それぞれの部品が捕捉段の
     * Escape を持っていて下へ流さないので、ここへは来ない。
     */
    const ladderInput = (): {
      hasVertexSelection: boolean;
      hasActiveFeature: boolean;
      guideVisible: boolean;
      hasNonSelectTool: boolean;
    } => {
      const s = store.getState();
      return {
        hasVertexSelection: s.selection.vertexIds.size > 0 && s.selection.vertexOwner !== null,
        hasActiveFeature: s.selection.activeFeature !== null,
        guideVisible: closeGuideRef.current !== null,
        hasNonSelectTool: !isSelectTool(s.activeTool),
      };
    };
    registry.register(COMMAND_ID.EditDeselect, {
      run: () => {
        const s = store.getState();
        switch (nextEscapeStep(ladderInput())) {
          case ESCAPE_STEP.ClearVertices:
            s.restoreSelection(withoutVertexSet(s.selection));
            return;
          case ESCAPE_STEP.ClearFeature: {
            const active = s.selection.activeFeature;
            // B422: 道具の描きかけを持ったまま選択を外すときは、右の欄の既存の確認を先に通す。
            // ［元の場所に戻る］ではまだ何も変更されていないので、選択も年月も変更しない。
            const drawingTool = isAddTool(s.activeTool) || s.activeTool === TOOL_ID.EditKnife ||
              s.activeTool === TOOL_ID.EditRing || s.activeTool === TOOL_ID.EditDrill;
            if (active !== null && drawingTool && toolDraftRef.current && propertyDraftStatus.get() === active) {
              const proceed = (): boolean => {
                const live = store.getState();
                if (!deferredIntentStillCurrent(s, live,
                  () => statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardChangedContext))) return false;
                live.clearSelection();
                return true;
              };
              if (propertyDraftStatus.askBeforeDeselect(active, { proceed })) return;
            }
            s.clearSelection();
            return;
          }
          case ESCAPE_STEP.CloseGuide:
            closeGuideRef.current?.();
            return;
          case ESCAPE_STEP.ResetTool:
            // 「選択」＝ 道具を外した状態。選択はもう空なので、ここで消えるものは無い。
            s.setActiveTool(null);
            // **印は Escape では外さない**（司令塔の決定 (6)）。道具を降りても一覧に印が
            // 残っていることと、外し方を言う（黙って残さない。設計適合 指摘 1）。
            if (s.ledger.marked.size > 0) {
              statusMessageStore.notice(APP_STRINGS.marksStayAfterEscape(s.ledger.marked.size));
            }
            return;
          case ESCAPE_STEP.None:
            return;
        }
      },
      canRun: () => escapeHasWork(ladderInput()),
    });
    return () => {
      registry.unregister(COMMAND_ID.EditDeselect);
    };
  }, [registry, store, statusMessageStore, propertyDraftStatus, toolDraftRef, closeGuideRef]);
}
