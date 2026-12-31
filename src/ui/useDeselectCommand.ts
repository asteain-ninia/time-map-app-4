// Escape と編集メニューの［選択解除］。パネルやツールの下書きがキーボードを持っている間は、
// ショートカットの割り振りの側が止める。外すものが無いときは `canRun` が偽になる。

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
     * 選択を 1 段ずつ外す（`shell/escape-ladder.ts`）。頂点と地物を一度に外すと、
     * 地物だけを選んだ状態へ戻れない。パネル・ポップオーバー・入力欄・ツールの下書きの
     * Escape は、それぞれの部品が先に受ける。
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
            // ツールの描きかけを持ったまま選択を外すときは、右サイドバーの確認を先に通す。
            // ［元の場所に戻る］なら何も変えない。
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
            // ツールを外す。選択はもう空なので、消えるものは無い。
            s.setActiveTool(null);
            // チェックは Escape では外さない。残っていることと、外し方を知らせる。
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
