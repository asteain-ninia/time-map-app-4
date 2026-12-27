// UI layer (a11y): the ONE shared modal keyboard-a11y helper (第5次バグハント
// MEDIUM / a11y). Modals across the app (設定 / 競合解決 / 未保存警告 / 修復 /
// 継承先 / 結合オプション / ヘルプ群) all need the SAME two behaviours:
//   - Esc closes the dialog (its safe-default exit path, 教訓 5.2);
//   - Tab / Shift+Tab cycle focus among the dialog's focusable elements and WRAP
//     at the ends so focus never escapes to the背面 (WAI-ARIA modal contract).
// Before this module each dialog inlined its own copy of that Tab-wrap loop
// (SettingsDialog / ConflictResolutionModal), which drifted (some had no trap at
// all). This is the single真実源 (教訓 5.13): every modal calls `useModalKeydown`
// with its own root ref + close callback and gets identical behaviour.

import { useCallback, useEffect, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import { isImeComposingKey } from '../ime-composition';

/**
 * The focusable-element selector used to gather a dialog's Tab stops. Matches the
 * selector the dialogs used inline before this extraction (buttons / links /
 * inputs / selects / textareas / anything with a non-negative tabindex), skipping
 * disabled controls and `tabindex="-1"` (the dialog root itself).
 */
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
 * 選択肢の組は、ブラウザの Tab では組ごとに 1 か所しか止まらない。組が端にあるときは、組のどれに
 * フォーカスがあっても端として扱う（文書の並びの先頭・末尾とだけ比べると、2 番目を選んでいる組からの
 * Shift+Tab が後ろの画面へ出る。B880）。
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
  // On mount the ROOT (tabIndex=-1) holds focus, so it is NOT in `focusables`.
  // Without this branch the first key being Shift+Tab (or Tab) would fall through
  // to the browser default and escape to the背面. When focus is the root, pull it
  // into the ring: Tab→first, Shift+Tab→last (bughunt review #4).
  if (active !== root && !(e.shiftKey ? first : last).includes(active)) return;
  e.preventDefault();
  if (e.shiftKey) (checkedOf(last) ?? last[last.length - 1]!).focus();
  else (checkedOf(first) ?? first[0]!).focus();
}

/**
 * Build the `onKeyDown` handler a modal dialog root needs: Esc calls `onClose`,
 * and Tab / Shift+Tab wrap focus inside `rootRef` so it cannot leave the dialog.
 *
 * The dialog root should carry `tabIndex={-1}` + `ref={rootRef}` and be focused on
 * mount (so the first Tab starts inside). This handler is the SINGLE source of the
 * trap logic (教訓 5.13) — do not re-inline it in a dialog.
 */
/**
 * 板が開いた時に焦点を持っていた部品を覚え、板が閉じたら（根が外れたら）そこへ焦点を戻す
 * （バグ狩り 2026-11-08 の 3 回目 1-8）。閉じたあとブラウザは焦点を `body` へ落とし、キーボードの
 * 利用者は Tab を先頭からやり直すことになっていた。
 *
 * 戻すのは「閉じたあとの焦点が `body`（どこにも無い）」のときだけ。板の操作が意図して別の部品へ
 * 焦点を移していたら奪わない。開いた所が消えている・押せないときや、地図の上の操作で開いたとき（焦点はどこにも
 * 無い）は、焦点は `body` のまま、次の Tab の起点だけを置く（{@link placeTabStart}。B477）。
 * `useModalKeydown` の中で行うので、これを使う全部の板が同じ動きになる（教訓 5.13）。
 */
/**
 * 板が「跳ぶ欄」のコマンドで開くと、板が開く更新で跳ぶ欄の入力は同時に消え、板が焦点の持ち主を
 * 見る時点では `body` しか無い。跳ぶ欄が開く前に焦点を持っていた部品を、ここへ一時的に預ける。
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
 * フォーカスがどの部品にも無いか。押せなくなった部品に残っているときも、無いと答える。ブラウザは、押せなくなった
 * 部品からフォーカスを外すのを後回しにするので、描き直した直後の `document.activeElement` はまだその部品を指す。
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
 * 焦点は `body` のまま、次の Tab の起点だけを置く。板が消えただけだと、起点は画面の先頭のメニューになる。
 * 開いた所のうち残っている一番近い囲みへ置き、残っていなければ地図を押した直後と同じ所（地図）へ置く。
 * 焦点を残さないのは、地図の単一キーと Ctrl+Z を今までどおり効かせるため（`shell/map-focus-scope.ts`）。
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

function useRestoreFocus(
  isOpen: () => boolean,
  rootOf: () => HTMLElement | null,
  returnsToOpener = true,
): { readonly publishOpener: () => void } {
  /** 開いた所と、その祖先（近い順）。開いた所が消えても、残っている囲みが分かるように開いた時に控える。 */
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
 * `returnsToOpener` を偽にすると、閉じた後のフォーカスを開いた所へ戻さず、どの部品にも置かない（次の Tab は
 * 地図から）。閉じた直後のキーを、開いた所の部品でなく地図のツールに届けたい画面で使う。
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
      // 日本語変換の最中の打鍵（変換を取り消す Esc・確定する Enter）は板のものではない
      // （板の中の名前の欄。バグ狩り 2026-11-08 の 1-2。判定は ime-composition の 1 本）。
      if (isImeComposingKey(e, false)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        // **Escape はこの板のものである**（2026-09-07、増分 7。教訓 5.70 / 5.75）。
        //
        // 外へ漏らすと、**同じ 1 回の打鍵で板が閉じ、そのうえ背後の階段も 1 段下りる**。
        // 増分 7 の 3 択の板で実際に起きた ―― 板を閉じたのと同時に道具の Escape の
        // 階段が走り、掴んでいた対象まで外れた（板を閉じただけのはずが 2 段動く）。
        //
        // React の合成イベントの `stopPropagation` は native の伝播も止めるので、
        // 根の外（`window` / `document` に張った大域の関門）へは届かなくなる。
        // 板が開いているあいだ打鍵を持つのは板だけ、という規約を **共有の 1 本**で
        // 守る（板ごとに書くと、次に板を足した人が必ず 1 つ落とす）。
        e.stopPropagation();
        // 押しっぱなしの繰り返しは答えにしない。板を開いた打鍵（選択を外す Esc など）が
        // 押されたまま届くと、開いた板をそのまま閉じてしまう。
        if (!e.repeat) onClose();
        return;
      }
      if (rootRef.current !== null) wrapTabInside(e, rootRef.current, excludeHidden);
    },
    [rootRef, onClose, excludeHidden],
  );
}

/**
 * 板の中で押したボタンが消えても、焦点を板の外（`body`）へ落とさない（バグ狩り 2026-11-08
 * の 2 回目 1-2）。
 *
 * 板の中の部品が押されて消える（使い方の［閉じる］、［使い方を表示］、断られた後の
 * ［選び直す］）と、ブラウザは焦点を `body` へ落とす。Esc は板の根の `onKeyDown`
 * （`useModalKeydown`）が受けるので、根の外に焦点があると打鍵が届かず、Esc で板を
 * やめられなくなる。描き直しのたびに「焦点が板の中か」を見て、外なら根へ戻す。計算の間だけ押せなくなる
 * ［適用］のように、フォーカスのある部品が押せなくなったときも同じ（{@link isFocusLost}）。
 *
 * 根（`tabIndex={-1}`）へ戻すだけで、中の別の部品へは移さない（`useModalKeydown` が、
 * 根に焦点があるときの最初の Tab を輪の先頭へ引き込む）。
 *
 * ただし、**上に出ている別の確認に焦点がある間は引き戻さない**。重なりの画面が
 * 開いている間に終了・入れ替えの確認が出ると、確認は自分の根へ焦点を入れるのに、
 * 重なりの画面の描き直しが焦点を引き戻して、確認のボタンへ鍵盤で届かなくなっていた。
 * 焦点が別のモーダル（`aria-modal="true"`）の中にあるのは「落ちた」のではなく
 * 「上の確認が持っている」ので、そのままにする。上の確認が閉じれば、焦点の戻し
 * （`useRestoreFocus`）か、この引き戻しで自分の板へ返る。
 *
 * **焦点がどこにも無いときは、一拍置いて見直してから戻す**。部品から部品へ焦点が移る途中も、`document.activeElement`
 * は `body` になる。文字を入力した欄から次の欄を押すと、その途中に `change` の知らせで画面が描き直されるので、
 * すぐ根へ入れると、次の欄へ入るはずの焦点が打ち消される。`change` は `focusout` より早く届くので、
 * `focusout` の行き先を見て途中かどうかを見分けることはできない。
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
