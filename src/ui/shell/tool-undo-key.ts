// ツールの点を 1 つ戻すキーか。Ctrl+Z（Mac は ⌘Z）だけで、Ctrl+Shift+Z はやり直しなので受けない。

/** `e` が道具の「1 つ戻す」（Ctrl+Z / ⌘Z。Shift・Alt なし）か。 */
export function isToolUndoKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): boolean {
  return (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'z' || e.key === 'Z');
}
