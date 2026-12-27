// マニュアルを読んで App を操作する検査の部品。画面に出ている名前だけで、押す物と入力欄を探す。
export const squash = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
/** ボタンの前後に付く向きの印（「次へ▶」「深さ ▾」）は、マニュアルでは書かない。 */
const bare = (s: string | null | undefined): string => squash(squash(s).replace(/^[◀]|[▶▾]$/g, ''));

/** `words` という名前で画面にある、押せる部品か入力欄。無ければ、使えない物も含めて何があるかを添えて落ちる。 */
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
