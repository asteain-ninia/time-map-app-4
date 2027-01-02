// ダイアログのキーボード操作。すべてのダイアログが `useModalKeydown` を使う。Esc で閉じ、Tab と
// Shift+Tab は先頭・末尾で折り返してフォーカスを外へ出さない。

import { useCallback, useEffect, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import { isImeComposingKey } from '../ime-composition';

/** ダイアログの中で Tab が止まる部品。無効な部品と `tabindex="-1"` は除く。 */
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Tab が止まる部品を、画面の順に集める。`fieldset` ごと無効な部品は除く。 */
function focusablesOf(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => !el.matches(':disabled'));
}

/** `el` と同じ組の選択肢（ラジオボタン）。組でなければ `el` だけ。 */
function radioGroupOf(el: HTMLElement, focusables: readonly HTMLElement[]): readonly HTMLElement[] {
  if (!(el instanceof HTMLInputElement) || el.type !== 'radio' || el.name === '') return [el];
  return focusables.filter(
    (other) =>
      other instanceof HTMLInputElement && other.type === 'radio' && other.name === el.name && other.form === el.form,
  );
}

/**
 * 端の部品で押した Tab・Shift+Tab を、`root` の反対の端へ回す。途中ではブラウザに任せる。
 *
 * ラジオボタンの組は、組ごとに 1 か所しか止まらない。組が端にあれば、どれにフォーカスがあっても
 * 端とみなす。最初と最後の部品だけを見ると、2 番目を選んでいる組からの Shift+Tab が外へ出る。
 */
export function wrapTabInside(e: KeyboardEvent<HTMLElement>, root: HTMLElement, excludeHidden = false): void {
  if (e.key !== 'Tab') return;
  const focusables = focusablesOf(root).filter((el) => !excludeHidden || el.closest('[hidden]') === null);
  if (focusables.length === 0) {
    // 書き込みを待つ間など、押せる部品が 1 つも無いときも、後ろの画面へは出さない。
    e.preventDefault();
    return;
  }
  const first = radioGroupOf(focusables[0]!, focusables);
  const last = radioGroupOf(focusables[focusables.length - 1]!, focusables);
  const checkedOf = (group: readonly HTMLElement[]): HTMLElement | undefined =>
    group.find((el) => el instanceof HTMLInputElement && el.checked);
  const active = document.activeElement as HTMLElement;
  // 開いた直後は、フォーカスがルート要素にある。ここで先頭か末尾へ移さないと、最初の
  // Tab で外へ出る。
  if (active !== root && !(e.shiftKey ? first : last).includes(active)) return;
  e.preventDefault();
  if (e.shiftKey) (checkedOf(last) ?? last[last.length - 1]!).focus();
  else (checkedOf(first) ?? first[0]!).focus();
}

/**
 * 「跳ぶ欄」のコマンドでダイアログが開くと、欄も同時に消え、フォーカスは `body` に移る。欄が開く
 * 前にフォーカスがあった要素を、ここに記録しておく。
 */
let returnHint: { readonly el: HTMLElement; readonly at: number } | null = null;
function publishReturnHint(el: HTMLElement | null): void {
  returnHint = el === null ? null : { el, at: Date.now() };
}
function takeReturnHint(): HTMLElement | null {
  const h = returnHint;
  if (h === null || Date.now() - h.at > 1000 || !h.el.isConnected) return null;
  return h.el;
}

/**
 * フォーカスがどこにも無いかどうかを返す。無効になった要素に残っているときも、無いとみなす。
 * ブラウザは、無効になった要素からすぐにはフォーカスを外さない。
 */
export function isFocusLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || active.matches(':disabled');
}

/** 地図の区画。開いた所が残っていない・元から無いときの、Tab の起点。 */
const MAP_AREA_SELECTOR = '.map-area';

/** 要素と、`body` より内側の祖先（近い順）。 */
function withAncestors(el: HTMLElement): HTMLElement[] {
  const chain: HTMLElement[] = [];
  for (let at: HTMLElement | null = el; at !== null && at !== document.body; at = at.parentElement) chain.push(at);
  return chain;
}

/**
 * フォーカスは `body` のまま、次に Tab キーを押したときの開始位置だけを決める。開いた要素に近い
 * 親要素が残っていればそこ、無ければ地図を開始位置にする。フォーカスを置かないのは、地図のキー
 * 操作と Ctrl+Z を有効にするため（`shell/map-focus-scope.ts`）。
 */
function placeTabStart(openerChain: readonly HTMLElement[]): void {
  const map = document.querySelector<HTMLElement>(MAP_AREA_SELECTOR);
  const nearby = openerChain.filter((el) => el.isConnected && !el.matches(':disabled') && !el.contains(map));
  for (const place of map === null ? nearby : [...nearby, map]) {
    const tabIndex = place.getAttribute('tabindex');
    place.setAttribute('tabindex', '-1');
    place.focus({ preventScroll: true });
    // 隠れている囲みには焦点が入らないので、次の囲みを試す。
    const placed = document.activeElement === place;
    // 焦点を外すと、ブラウザは外した所を次の Tab の起点として覚える。
    if (placed) place.blur();
    if (tabIndex === null) place.removeAttribute('tabindex');
    else place.setAttribute('tabindex', tabIndex);
    if (placed) return;
  }
}

/**
 * 画面を開いたときにフォーカスがあった部品へ、閉じたときに戻す。戻さないと `body` に落ち、
 * キーボードの利用者は Tab を最初からやり直すことになる。
 *
 * 戻すのは、閉じた後のフォーカスが `body` のときだけ。元の部品が消えたか押せないとき、
 * 地図の操作で開いたときは、次の Tab の始まる所だけを決める（{@link placeTabStart}）。
 */
function useRestoreFocus(
  isOpen: () => boolean,
  rootOf: () => HTMLElement | null,
  returnsToOpener = true,
): { readonly publishOpener: () => void } {
  /** 開いた要素とその祖先（近い順）。元の要素が消えても、残っている親が分かるようにする。 */
  const openerChainRef = useRef<readonly HTMLElement[]>([]);
  const openRef = useRef(false);
  const mountedRef = useRef(true);
  const publishOpener = useCallback((): void => {
    publishReturnHint(openerChainRef.current[0] ?? null);
  }, []);
  /** `requireUnmounted`: 部品が外れたとき。開発のときの StrictMode の仮の外しでは、戻さない。 */
  const restore = useCallback((requireUnmounted: boolean): void => {
    queueMicrotask(() => {
      if (requireUnmounted && mountedRef.current) return;
      const chain = returnsToOpener ? openerChainRef.current : [];
      openerChainRef.current = [];
      if (!isFocusLost()) return;
      const opener = chain[0];
      if (opener?.isConnected === true) opener.focus();
      if (isFocusLost()) placeTabStart(chain);
    });
  }, [returnsToOpener]);
  // 毎回の再描画のあとで、ルート要素が現れた／消えた瞬間を検知する（常にマウントされている要素にも
  // 効く）。
  useLayoutEffect(() => {
    const open = isOpen();
    if (open && !openRef.current) {
      const active = document.activeElement;
      const opener =
        active instanceof HTMLElement && active !== document.body && !rootOf()?.contains(active)
          ? active
          : takeReturnHint();
      openerChainRef.current = opener === null ? [] : withAncestors(opener);
    } else if (!open && openRef.current) {
      restore(false);
    }
    openRef.current = open;
  });
  // 板の部品ごと外れたとき。
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (openRef.current) restore(true);
    };
  }, [restore]);
  return { publishOpener };
}

/**
 * ルート要素を `useModalKeydown` に渡さない画面（地物へ跳ぶ欄など）用。`open` が偽になったら、
 * フォーカスを戻す。
 */
export function useRestoreFocusOnClose(
  open: boolean,
  rootRef?: RefObject<HTMLElement>,
): { readonly publishOpener: () => void } {
  return useRestoreFocus(
    () => open,
    () => rootRef?.current ?? null,
  );
}

/**
 * `returnsToOpener` が偽なら、閉じた後のフォーカスを元の要素へ戻さず、どこにも置かない。閉じた
 * 直後のキー入力を、地図のツールに渡したいときに使う。
 */
export function useModalKeydown(
  rootRef: RefObject<HTMLElement>,
  onClose: () => void,
  excludeHidden = false,
  returnsToOpener = true,
): (e: KeyboardEvent<HTMLElement>) => void {
  useRestoreFocus(
    () => rootRef.current !== null,
    () => rootRef.current,
    returnsToOpener,
  );
  return useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      // 日本語の変換中のキーは扱わない（`ime-composition`）。
      if (isImeComposingKey(e, false)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        // Escape を外へ伝えない。伝えると、1 回のキーで後ろのツールまで 1 段戻る。
        e.stopPropagation();
        // キーの長押しによる連続入力は無視する。ダイアログを開いた Esc キーが押されたままだと、すぐ
        // 閉じてしまう。
        if (!e.repeat) onClose();
        return;
      }
      if (rootRef.current !== null) wrapTabInside(e, rootRef.current, excludeHidden);
    },
    [rootRef, onClose, excludeHidden],
  );
}

/**
 * 画面の中で押したボタンが消えたり無効になったりしても、フォーカスを `body` へ落とさない。
 * 落ちると Esc で閉じられない。描き直しのたびに調べ、画面の外なら、
 * ルート要素（`tabIndex={-1}`）へ戻す。
 *
 * 上に別のモーダル（`aria-modal="true"`）が出ていて、そこにフォーカスがあれば、引き戻さない。
 *
 * どこにも無いときは、少し待ってもう一度調べる。部品から部品へ移る途中も
 * `document.activeElement` は `body` になり、すぐ戻すと、次の欄へ移るはずのフォーカスを
 * 打ち消す。
 */
export function useKeepFocusInModal(rootRef: RefObject<HTMLElement>): void {
  const shownRootRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const keep = (): void => {
      const root = rootRef.current;
      if (root === null) return;
      const active = document.activeElement;
      if (root.contains(active)) {
        if (isFocusLost()) root.focus();
        return;
      }
      if (active instanceof HTMLElement && active.closest('[aria-modal="true"]') !== null) return;
      root.focus();
    };
    // 開いた直後は、板の中に移る途中の焦点は無いので、すぐ入れる。
    const opened = shownRootRef.current !== rootRef.current;
    shownRootRef.current = rootRef.current;
    if (opened || (document.activeElement !== null && document.activeElement !== document.body)) {
      keep();
      return undefined;
    }
    const timer = window.setTimeout(keep, 0);
    return () => window.clearTimeout(timer);
  });
}
