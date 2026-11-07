import { describe, expect, it } from 'vitest';

import { isToolUndoKey } from './tool-undo-key';

const key = (over: Partial<KeyboardEvent>): Pick<
  KeyboardEvent,
  'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'
> => ({ key: 'z', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...over });

describe('isToolUndoKey', () => {
  it('Ctrl+Z と ⌘Z は道具の「1 つ戻す」', () => {
    expect(isToolUndoKey(key({ ctrlKey: true }))).toBe(true);
    expect(isToolUndoKey(key({ metaKey: true }))).toBe(true);
  });

  it('Ctrl+Shift+Z はやり直しの別名なので受けない（Ctrl+Y と同じ扱い）', () => {
    expect(isToolUndoKey(key({ ctrlKey: true, shiftKey: true, key: 'Z' }))).toBe(false);
    expect(isToolUndoKey(key({ ctrlKey: true, key: 'y' }))).toBe(false);
  });

  it('修飾キーの無い z や Alt つきは受けない', () => {
    expect(isToolUndoKey(key({}))).toBe(false);
    expect(isToolUndoKey(key({ ctrlKey: true, altKey: true }))).toBe(false);
  });
});
