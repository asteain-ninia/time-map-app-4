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

import { useCallback, useEffect, type KeyboardEvent, type RefObject } from 'react';
import { isImeComposingKey } from '../ime-composition';

/**
 * The focusable-element selector used to gather a dialog's Tab stops. Matches the
 * selector the dialogs used inline before this extraction (buttons / links /
 * inputs / selects / textareas / anything with a non-negative tabindex), skipping
 * disabled controls and `tabindex="-1"` (the dialog root itself).
 */
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Collect the dialog's focusable elements in DOM order (the Tab ring). */
function focusablesOf(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

/**
 * Build the `onKeyDown` handler a modal dialog root needs: Esc calls `onClose`,
 * and Tab / Shift+Tab wrap focus inside `rootRef` so it cannot leave the dialog.
 *
 * The dialog root should carry `tabIndex={-1}` + `ref={rootRef}` and be focused on
 * mount (so the first Tab starts inside). This handler is the SINGLE source of the
 * trap logic (教訓 5.13) — do not re-inline it in a dialog.
 */
export function useModalKeydown(
  rootRef: RefObject<HTMLElement>,
  onClose: () => void,
): (e: KeyboardEvent<HTMLElement>) => void {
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
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const root = rootRef.current;
      if (root === null) return;
      const focusables = focusablesOf(root);
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;
      // On mount the ROOT (tabIndex=-1) holds focus, so it is NOT in `focusables`.
      // Without this branch the first key being Shift+Tab (or Tab) would fall through
      // to the browser default and escape to the背面. When focus is the root, pull it
      // into the ring: Tab→first, Shift+Tab→last (bughunt review #4).
      if (active === root) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    },
    [rootRef, onClose],
  );
}

/**
 * 板の中で押したボタンが消えても、焦点を板の外（`body`）へ落とさない（バグ狩り 2026-11-08
 * の 2 回目 1-2）。
 *
 * 板の中の部品が押されて消える（使い方の［閉じる］、［使い方を表示］、断られた後の
 * ［選び直す］）と、ブラウザは焦点を `body` へ落とす。Esc は板の根の `onKeyDown`
 * （`useModalKeydown`）が受けるので、根の外に焦点があると打鍵が届かず、Esc で板を
 * やめられなくなる。描き直しのたびに「焦点が板の中か」を見て、外なら根へ戻す。
 *
 * 根（`tabIndex={-1}`）へ戻すだけで、中の別の部品へは移さない（`useModalKeydown` が、
 * 根に焦点があるときの最初の Tab を輪の先頭へ引き込む）。
 */
export function useKeepFocusInModal(rootRef: RefObject<HTMLElement>): void {
  useEffect(() => {
    const root = rootRef.current;
    if (root === null) return;
    if (!root.contains(document.activeElement)) root.focus();
  });
}
