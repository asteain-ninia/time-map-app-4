// ツールのキー入力の入口。
//
//   1. 確認ダイアログを持つツールでは、自分の確認が開いている間は Escape だけを通す。ほかの
//      ダイアログやメニューが開いている間と、日本語変換の最中は全部止める。
//   2. 文字の欄の中では、Escape だけを、欄の中でも受けるツール（追加・分割・穴あけ）へ渡す。
//
// 何も起きない Escape はアプリ全体へ渡すので、実際に動いたときだけ `preventDefault` する。

import { useEffect, useRef, type DependencyList } from 'react';

import { toolKeyIgnored } from './DraftDiscardConfirm';
import {
  editableTargetFromEvent,
  isEditableTarget,
  type EditableTargetDescriptor,
} from './focus-guard';

export interface ToolKeyContext {
  /** 焦点が文字の欄にあるか。 */
  readonly inEditable: boolean;
  /** 欄の情報（打ちかけ無しの名乗り等）。欄でなければ null。 */
  readonly target: EditableTargetDescriptor | null;
}

export interface UseToolKeydownOptions {
  /** リスナーを付けるか。付けない局面では打鍵は大域へそのまま流れる。 */
  readonly active: boolean;
  /**
   * 自身の確認が開いているか。null は「確認による判定をしない」（結合・所属変更・測量）ことを表し、
   * false とは異なる。false でも、ほかのダイアログが開いている間と変換中は止める。
   */
  readonly confirmOpen: (() => boolean) | null;
  /** 文字の欄の中でも Escape を段へ渡すか。 */
  readonly escapeInEditable: boolean;
  /** Escape の段。止めるかどうかは段が決める。 */
  readonly onEscape: (e: KeyboardEvent, ctx: ToolKeyContext) => void;
  /** Escape 以外のキー。文字の欄の中の入力は来ない。 */
  readonly onOtherKey?: ((e: KeyboardEvent) => void) | undefined;
  /** 再登録に使う依存配列。コールバックを ref に移して再登録しない形にすると、登録の順序が変わりうる。 */
  readonly deps: DependencyList;
}

export function useToolKeydown(options: UseToolKeydownOptions): void {
  const { active, confirmOpen, escapeInEditable, onEscape, onOtherKey, deps } =
    options;
  /** マウスで押して、焦点が残っているボタン。Tab か F10 を押したら忘れる。 */
  const clickedButton = useRef<Element | null>(null);
  /** 最後のマウスの押下より後に、Tab か F10 でフォーカスを動かしたか。 */
  const movedByKey = useRef(true);
  useEffect(() => {
    const onPointerDown = (e: Event): void => {
      clickedButton.current = e.target instanceof Element ? e.target.closest('button') : null;
      movedByKey.current = false;
    };
    const onTab = (e: KeyboardEvent): void => {
      if (e.key !== 'Tab' && e.key !== 'F10') return;
      clickedButton.current = null;
      movedByKey.current = true;
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onTab, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onTab, true);
    };
  }, []);
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (e: KeyboardEvent): void => {
      if (confirmOpen !== null && toolKeyIgnored(confirmOpen(), e)) return;
      const target = editableTargetFromEvent(e);
      const inEditable = isEditableTarget(target);
      if (inEditable && !(escapeInEditable && e.key === 'Escape')) return;
      if (e.key === 'Escape') {
        // 押しっぱなしの Escape では 1 段しか戻らない。続けて届くと、確認を開いてそのまま
        // 「捨てる」と答えてしまう。
        if (e.repeat) {
          e.preventDefault();
          return;
        }
        onEscape(e, { inEditable, target });
        return;
      }
      // 押しっぱなしの Enter でも確定しない。［キャンセル］の上で押した Enter の繰り返しが、
      // 戻ってきた下書きを確定してしまう。
      if (e.key === 'Enter' && e.repeat) {
        e.preventDefault();
        return;
      }
      // 一覧の行の選択など、先に別の部品が使った Enter では確定しない。
      if (e.key === 'Enter' && e.defaultPrevented) return;
      // Tab で移ったボタンの Enter は、そのボタンを押す。マウスで押した後にフォーカスが
      // 残っているだけなら、作図の確定にする。
      if (e.key === 'Enter' && e.target instanceof Element) {
        const button = e.target.closest('.option-bar button');
        if (button !== null && button !== clickedButton.current) return;
        // キーで移ったメニューバーの Enter も同じ。
        if (movedByKey.current && e.target.closest('.menubar') !== null) return;
      }
      onOtherKey?.(e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // deps は呼び手が渡した並びそのもの（上の注記）。
  }, deps);
}
