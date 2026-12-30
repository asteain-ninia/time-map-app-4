// 描画ツールで点の取り消しを預かり、編集メニューの取り消しとつなぐ。
import { useCallback, useRef, useState } from 'react';
import type { DraftingTool, ToolPointUndoChange } from './tool-keys';

export function useToolPointUndo() {
  // ツールに戻せる点がある間、編集メニューの「元に戻す」が使う処理（`shell/tool-keys`）。
  const toolPointUndoRef = useRef<{ tool: DraftingTool; undo: () => void } | null>(null);
  const [toolPointUndoAvailable, setToolPointUndoAvailable] = useState(false);
  const onToolPointUndoChange = useCallback<ToolPointUndoChange>((tool, undo) => {
    if (undo !== null) {
      toolPointUndoRef.current = { tool, undo };
      setToolPointUndoAvailable(true);
    } else if (toolPointUndoRef.current?.tool === tool) {
      toolPointUndoRef.current = null;
      setToolPointUndoAvailable(false);
    }
  }, []);
  const undoToolPoint = useCallback((): boolean => {
    const current = toolPointUndoRef.current;
    if (current === null) return false;
    current.undo();
    return true;
  }, []);
  const hasToolPointUndo = useCallback(() => toolPointUndoRef.current !== null, []);
  return { toolPointUndoAvailable, onToolPointUndoChange, undoToolPoint, hasToolPointUndo };
}
