// マニュアルを読んで App を操作する検査用の部品。画面に表示されている名前だけで、押せる部品と
// 入力欄を探す。
export const squash = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
/** ボタンの前後に付く向きの印（「次へ▶」「深さ ▾」）は、マニュアルでは書かない。 */
const bare = (s: string | null | undefined): string => squash(squash(s).replace(/^[◀]|[▶▾]$/g, ''));

/**
 * `words` という名前で画面に表示されている、押せる部品か入力欄。見つからない場合は、無効な部品も含めて
 * 何があるかを添えて失敗する。
 */
export function named(words: string, within: ParentNode = document): HTMLElement {
  const hits = [...within.querySelectorAll<HTMLElement>('button, summary, label, input, textarea, select, [role="menuitem"]')]
    .filter((e) => [squash(e.textContent), bare(e.textContent), squash(e.firstChild?.textContent), squash(e.getAttribute('aria-label'))].includes(words));
  const usable = hits.filter((e) => !(e as HTMLButtonElement).disabled && e.closest('[inert]') === null);
  if (usable.length === 0) throw new Error(`［${words}］が画面に無いか、使えない: ${hits.map((e) => e.outerHTML).join('\n')}`);
  return usable[0]!;
}
/** 名前の付いた入力欄（名前が label のときは、その中か、それが指す欄）。 */
export const field = (words: string): HTMLElement => {
  const hit = named(words);
  return (hit as HTMLLabelElement).control ?? hit;
};
export const screenText = (): string => squash(document.body.textContent);
