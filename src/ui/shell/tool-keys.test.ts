// 道具が作業中に自分で受け付けるキー入力（B141）。受け付け処理と拒否判定が同じ 1 つを参照する。

import { describe, expect, it } from 'vitest';

import { DRAFTING_TOOL, toolReceivesKey, undoesToolPoint, type ToolKeyStroke } from './tool-keys';

const stroke = (key: string, ctrlKey = false, metaKey = false, shiftKey = false): ToolKeyStroke => ({
  key,
  ctrlKey,
  metaKey,
  shiftKey,
  altKey: false,
});

describe('道具が受ける打鍵', () => {
  it('点を戻す道具は Ctrl+Z・⌘Z を受け、やり直しの Ctrl+Shift+Z・Ctrl+Y は受けない', () => {
    for (const tool of [DRAFTING_TOOL.Add, DRAFTING_TOOL.Knife, DRAFTING_TOOL.RingEdit, DRAFTING_TOOL.Drill]) {
      expect(undoesToolPoint(tool, stroke('z', true)), tool).toBe(true);
      expect(undoesToolPoint(tool, stroke('z', false, true)), tool).toBe(true);
      expect(undoesToolPoint(tool, stroke('Z', true, false, true)), tool).toBe(false);
      expect(undoesToolPoint(tool, stroke('y', true)), tool).toBe(false);
      expect(undoesToolPoint(tool, stroke('z')), tool).toBe(false);
    }
  });

  it('結ぶ・所属変更・測るは点を戻さず、Escape だけを受ける', () => {
    for (const tool of [DRAFTING_TOOL.Merge, DRAFTING_TOOL.Reparent, DRAFTING_TOOL.Survey]) {
      expect(toolReceivesKey(tool, stroke('z', true)), tool).toBe(false);
      expect(toolReceivesKey(tool, stroke('Escape')), tool).toBe(true);
    }
  });
});
