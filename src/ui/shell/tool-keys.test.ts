// 道具が作業中に自分で受ける打鍵（B141 の手直し）。受け口と断りの判定が同じ 1 本を引く。

import { describe, expect, it } from 'vitest';

import { DRAFTING_TOOL, toolReceivesKey, undoesToolPoint, type ToolKeyStroke } from './tool-keys';

const stroke = (key: string, ctrlKey = false, metaKey = false): ToolKeyStroke => ({ key, ctrlKey, metaKey });

describe('道具が受ける打鍵', () => {
  it('点を戻す道具は Ctrl+Z・⌘+Z・Ctrl+Shift+Z を受け、Ctrl+Y は受けない', () => {
    for (const tool of [DRAFTING_TOOL.Add, DRAFTING_TOOL.Knife, DRAFTING_TOOL.RingEdit, DRAFTING_TOOL.Drill]) {
      expect(undoesToolPoint(tool, stroke('z', true)), tool).toBe(true);
      expect(undoesToolPoint(tool, stroke('z', false, true)), tool).toBe(true);
      expect(undoesToolPoint(tool, stroke('Z', true)), tool).toBe(true);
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
