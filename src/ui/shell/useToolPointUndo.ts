// 描画ツールで点の取り消しを預かり、編集メニューの取り消しとつなぐ（B405）。
import { useCallback, useRef, useState } from 'react';
import type { DraftingTool, ToolPointUndoChange } from './tool-keys';

export function useToolPointUndo() {
  // B405: ツールに取り消せる点がある間、編集メニューの「元に戻す」はその点を取り消す。ツールは
  // Ctrl+Z が点の取り消しに割り当てられる間だけ実行関数を登録する（`shell/tool-keys`）。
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
