// 右サイドバーのプロパティで、スクロールする所を 1 つにし、入力中の欄を見える範囲に保つ。
//
// - ふだんは、本文（`.property-panel__body`）だけがスクロールする。
// - 本文に 1 行分も残らないときは、見出しも本文と一緒にスクロールする。
// - それでも残らないときは、全体を外側でスクロールする。
//
// 2 つ以上をスクロールさせると、スクロールバーが 2 本並ぶ。高さの値は CSS が持ち、ここは描かれた
// 寸法を読む。

import { useEffect, useLayoutEffect, type RefObject } from 'react';

/** この高さ（px）があれば、1 行に省略している説明を折り返して全文を出す（`data-roomy`）。 */
export const PANEL_ROOMY_HEIGHT = 360;

/** 欄の縁（フォーカスの枠線）まで見せるための余白（px）。 */
const REVEAL_MARGIN = 3;

/** スクロールする所。`property.css` が `data-scroll` で読む。 */
export const PANEL_SCROLL = {
  /** 本文だけ。 */
  Body: 'body',
  /** 見出しと本文。保存の列は動かない。 */
  Main: 'main',
  /** パネルの全体（外側の要素）。 */
  Whole: 'whole',
} as const;

export type PanelScroll = (typeof PANEL_SCROLL)[keyof typeof PANEL_SCROLL];

/** 本文に下限の高さが残る形のうち、動かない部品がいちばん多いものを選ぶ。 */
export function panelScrollOf(heights: {
  readonly available: number;
  /** 見出しと、その下のすき間。 */
  readonly head: number;
  /** 保存の列と、その上のすき間（列が無ければ 0）。 */
  readonly saveBar: number;
  readonly bodyMin: number;
}): PanelScroll {
  // 1px 未満は丸めの端数とみなす。
  const room = heights.available + 1 - heights.saveBar - heights.bodyMin;
  if (room >= heights.head) return PANEL_SCROLL.Body;
  return room >= 0 ? PANEL_SCROLL.Main : PANEL_SCROLL.Whole;
}

/**
 * 欄を見せるために、スクロール位置へ足す量（px）。見えていれば 0。見える範囲より高い欄では、
 * 範囲を埋めた所で止める。
 */
export function revealDelta(
  view: { readonly top: number; readonly bottom: number },
  field: { readonly top: number; readonly bottom: number },
): number {
  const above = field.top - REVEAL_MARGIN - view.top;
  const below = field.bottom + REVEAL_MARGIN - view.bottom;
  if (above < 0 && below > 0) return 0;
  if (above < 0) return Math.max(above, below);
  if (below > 0) return Math.min(above, below);
  return 0;
}

/** 文字や値を打ち込む欄か。ボタンやチェックは、押した瞬間に動くと押し損ねるので入れない。 */
function isEntryField(el: Element | null): el is HTMLElement {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'color', 'range'].includes(el.type);
}

function scrollsVertically(el: HTMLElement): boolean {
  const overflow = getComputedStyle(el).overflowY;
  return overflow === 'auto' || overflow === 'scroll';
}

/** 欄の中で入力中の欄を、表示範囲へスクロールする。欄の外側のコンテナは、いちばん内側の 1 つだけを動かす。 */
function revealFocusedField(root: HTMLElement): void {
  const field = document.activeElement;
  if (!isEntryField(field) || !root.contains(field)) return;
  for (let el = field.parentElement; el !== null; el = el.parentElement) {
    if (!scrollsVertically(el)) continue;
    const top = el.getBoundingClientRect().top + el.clientTop;
    const delta = revealDelta({ top, bottom: top + el.clientHeight }, field.getBoundingClientRect());
    if (delta !== 0) el.scrollTop += delta;
    if (!root.contains(el)) return;
  }
}

/** 描かれた寸法から、スクロールする場所と、説明を折り返すかを決めて適用する。 */
function applyScrollMode(root: HTMLElement, body: HTMLElement): void {
  // 隠れている間（高さ 0）は決めない。
  const available = root.clientHeight;
  if (available === 0) return;
  const main = body.parentElement!;
  const heightWithGap = (el: Element, container: HTMLElement): number =>
    el.getBoundingClientRect().height + (Number.parseFloat(getComputedStyle(container).rowGap) || 0);
  const sumOthers = (container: HTMLElement, except: HTMLElement): number =>
    [...container.children].reduce((sum, el) => (el === except ? sum : sum + heightWithGap(el, container)), 0);
  root.toggleAttribute('data-roomy', available >= PANEL_ROOMY_HEIGHT);
  root.dataset['scroll'] = panelScrollOf({
    available,
    head: sumOthers(main, body),
    saveBar: sumOthers(root, main),
    bodyMin: Number.parseFloat(getComputedStyle(body).minHeight) || 0,
  });
}

/**
 * `bodyRef` は本文で、その親（`.property-panel__main`）が見出しと本文を包む。`layoutKey` は、並ぶ
 * 部品が替わると変わる値で、監視する要素を再取得するのに使う。
 */
export function usePanelScroll(
  rootRef: RefObject<HTMLElement>,
  bodyRef: RefObject<HTMLElement>,
  layoutKey: string,
): void {
  // 描く前に決める。描いた後だと、一瞬スクロールバーが 2 本出る。
  useLayoutEffect(() => {
    if (rootRef.current !== null && bodyRef.current !== null) {
      applyScrollMode(rootRef.current, bodyRef.current);
    }
  });

  useEffect(() => {
    const root = rootRef.current;
    const body = bodyRef.current;
    if (root === null || body === null) return;
    // 押している間に動かすと、離した位置まで文字が選択されるので、離してからスクロールする。
    const onFocusIn = (e: FocusEvent): void => {
      if (e.target instanceof Element && e.target.matches(':active')) return;
      revealFocusedField(root);
    };
    const onClick = (): void => revealFocusedField(root);
    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('click', onClick);

    let frame = 0;
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            revealFocusedField(root);
            // ResizeObserver の中で寸法を変えると、ブラウザーが「ResizeObserver loop」の誤りを
            // 出す。
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => applyScrollMode(root, body));
          });
    observer?.observe(root);
    for (const el of [...root.children, ...body.parentElement!.children]) observer?.observe(el);
    return () => {
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('click', onClick);
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [rootRef, bodyRef, layoutKey]);
}
