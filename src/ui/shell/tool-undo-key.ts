// 道具が自分で受ける「1 つ戻す」の打鍵の見分け（1 か所。教訓 5.44）。
//
// **Ctrl+Z（Mac は ⌘Z）だけ**が「1 つ戻す」である。Ctrl+Shift+Z はやり直しの別名
// （`shell/menu.ts` の既定の割り当て）なので、道具は受けずに大域の割り振りへ任せる ―― Ctrl+Y と
// 同じ扱いになる。旧版は 4 つの道具がそれぞれ Shift を見ずに受けていたので、Ctrl+Shift+Z で
// 打った点が 1 つ戻り、輪郭では掴んだ面まで離していた（GPT の審査）。

/** `e` が道具の「1 つ戻す」（Ctrl+Z / ⌘Z。Shift・Alt なし）か。 */
export function isToolUndoKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): boolean {
  return (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'z' || e.key === 'Z');
}
