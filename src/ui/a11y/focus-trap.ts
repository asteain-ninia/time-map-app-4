// UI 層（a11y）: モーダルなダイアログのキーボード操作。全部のダイアログが `useModalKeydown` を使う（教訓 5.13）。
//   - Esc で閉じる（教訓 5.2）。
//   - Tab と Shift+Tab は端で折り返し、フォーカスを背面へ出さない（WAI-ARIA のモーダルの決まり）。

import { useCallback, useEffect, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import { isImeComposingKey } from '../ime-composition';

/** ダイアログの中で Tab が止まる部品のセレクタ。無効な部品と `tabindex="-1"`（ダイアログの根）は除く。 */
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Collect the dialog's focusable elements in DOM order (the Tab ring). 囲み（`fieldset`）ごと押せない部品は除く。 */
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
 * 端の部品で押した Tab・Shift+Tab を、`root` の反対の端へ回す。途中の部品ではブラウザに任せる。
 *
 * 選択肢の組は、ブラウザの Tab では組ごとに 1 か所しか止まらない。組が端にあるときは、どれにフォーカスがあっても端として
 * 扱う。先頭と末尾の部品だけを端とみなすと、2 番目を選んでいる組からの Shift+Tab が背面へ出る（B880）。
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
  // 開いた直後は、ルート要素（tabIndex=-1）にフォーカスがある。ルート要素は Tab で移動できる要素に
  // 含まれないため、ここで Tab は先頭へ、Shift+Tab は末尾へ移す。無いと、最初の Tab で背面の要素へ
  // 移動してしまう。
  if (active !== root && !(e.shiftKey ? first : last).includes(active)) return;
  e.preventDefault();
  if (e.shiftKey) (checkedOf(last) ?? last[last.length - 1]!).focus();
  else (checkedOf(first) ?? first[0]!).focus();
}

/**
 * 「跳ぶ欄」のコマンドでダイアログが開くと、跳ぶ欄の入力も同時に消え、ダイアログから見たフォーカスは `body`
 * になっている。跳ぶ欄が開く前にフォーカスを持っていた要素を、ここに保持する。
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
 * フォーカスがどの要素にもないかを返す。無効化された要素に残っているときも、ないと返す。ブラウザは無効化された
 * 要素からフォーカスを外すのを後回しにするため、再描画した直後の `document.activeElement` はまだその要素を指す。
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
 * フォーカスは `body` のまま、次の Tab の起点だけを置く。ダイアログが消えただけだと、起点は画面先頭の
 * メニューになる。開いた要素のうち残っている一番近い親要素へ置き、残っていなければ地図をクリックした
 * 直後と同じ場所（地図）へ置く。フォーカスを残さないのは、地図の単一キーと Ctrl+Z を従来どおり
 * 効かせるため（`shell/map-focus-scope.ts`）。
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
 * 板が開いたときに焦点を持っていた部品を覚え、板が閉じたらそこへ戻す。戻さないと、ブラウザは焦点を `body` へ落とし、キー
 * ボードの利用者は Tab を先頭からやり直すことになる。
 *
 * 戻すのは、閉じた後の焦点が `body` のときだけ。板の操作が別の部品へ焦点を移していたら奪わない。開いた所が消えているか
 * 押せないとき、地図の上の操作で開いたときは、焦点は `body` のまま、次の Tab の起点だけを置く（{@link placeTabStart}。B477）。
 * `useModalKeydown` の中で行うので、全部の板が同じ動きになる（教訓 5.13）。
 */
function useRestoreFocus(
  isOpen: () => boolean,
  rootOf: () => HTMLElement | null,
  returnsToOpener = true,
): { readonly publishOpener: () => void } {
  /**
   * ダイアログを開いた要素と、その祖先（近い順）。元の要素が消えても残っている親要素が分かるように、開いた
   * 時点で記録する。
   */
  const openerChainRef = useRef<readonly HTMLElement[]>([]);
  const openRef = useRef(false);
  const mountedRef = useRef(true);
  const publishOpener = useCallback((): void => {
    publishReturnHint(openerChainRef.current[0] ?? null);
  }, []);
  /** `requireUnmounted`: 部品が外れたとき。開発ビルドの StrictMode の仮の外しでは戻さず、戻り先も消さない。 */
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
  // 毎回の描き直しのあとで、根が現れた／消えた瞬間を見る（常に載っている板にも効く）。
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

/** 根の要素を `useModalKeydown` に渡さない板（地物へ跳ぶ欄など）用。`open` が偽になったら焦点を戻す。 */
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
 * `returnsToOpener` を偽にすると、閉じた後のフォーカスを開いた元の要素へ戻さず、どの要素にも置かない（次の
 * Tab は地図から）。閉じた直後のキー入力を、元の要素ではなく地図のツールに届けたい画面で使う。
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
      // 日本語変換の最中の打鍵（変換を取り消す Esc・確定する Enter）は、板のものではない（`ime-composition`）。
      if (isImeComposingKey(e, false)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        // Escape はこのダイアログで処理する（教訓 5.70 / 5.75）。外へ伝播すると、1 回のキー入力で背後のツールまで 1
        // 段キャンセルしてしまう。React の `stopPropagation` は native の伝播も止めるので、`window` や `document` の
        // リスナーには届かない。ダイアログごとに書くと漏れるため、ここだけで止める。
        e.stopPropagation();
        // キーのリピート入力は無視する。ダイアログを開いたキー（選択を外す Esc など）が押されたまま
        // 届くと、開いたダイアログをそのまま閉じてしまうため。
        if (!e.repeat) onClose();
        return;
      }
      if (rootRef.current !== null) wrapTabInside(e, rootRef.current, excludeHidden);
    },
    [rootRef, onClose, excludeHidden],
  );
}

/**
 * 板の中で押したボタンが消えても、焦点を板の外（`body`）へ落とさない。
 *
 * 押した部品が消えるか、押せなくなる（{@link isFocusLost}）と、ブラウザは焦点を `body` へ落とす。Esc は板の根の `onKeyDown` が
 * 受けるので、そのままでは Esc で板を閉じられない。描き直しのたびに調べ、板の外なら根（`tabIndex={-1}`）へ戻す。中の別の
 * 部品へは移さない。
 *
 * 上に出ている別のモーダル（`aria-modal="true"`）に焦点があるときは、引き戻さない。引き戻すと、終了や入れ替えの確認のボタンへ
 * キーボードで届かなくなる。上の確認が閉じれば、焦点は自分の板へ返る。
 *
 * 焦点がどこにも無いときは、少し待って、もう一度調べてから戻す。部品から部品へ移る途中も `document.activeElement` は `body` に
 * なり、その途中に `change` で描き直されることがある。すぐ戻すと、次の欄へ入るはずの焦点が打ち消される。`change` は
 * `focusout` より早く届くので、`focusout` の行き先では見分けられない。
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
