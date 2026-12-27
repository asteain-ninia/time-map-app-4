// 道具の打鍵の受け付けの入口（7道具共通）。
//
// 登録と入口の判定だけをここへ寄せた。Escape の段の中身と、Escape 以外の
// 打鍵の局面条件は道具ごとに違う仕様なので、呼び手に残す。
//
// 入口の判定の順序は、寄せる前の各道具の順序そのままである:
//   1. 確認の板の関門（`toolKeyIgnored`）を通す道具では、自分の板が
//      開いている間は Escape だけが通り、ほかの板・メニューが開いている間と
//      日本語変換の最中は Escape も含めて全部落ちる（B403）。
//   2. 文字の欄の中では、欄の中でも Escape を受ける道具（追加・分ける・
//      穴あけ。素性入力が右パネルにあるため、欄の中で Escape を誰も
//      受けない状態を作らない）だけが Escape を段へ渡し、ほかは全部降りる。
//      輪郭は受けないので、確認の板への Escape の答えも欄の中では届かない。
// この違いは均さず、引数に写してある。均すなら仕様の裁定が先である。
//
// 入口では、押しっぱなしの Escape と Enter の繰り返しのほかは `preventDefault` しない。
// 止めるのは段が実際に動いたときだけで、何も無い Escape は大域の階段へ譲る。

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
   * 自分の確認ダイアログが開いているかを、キー入力のたびに確認する。null は「ダイアログによる判定を
   * 行わない」（結ぶ・所属変更・測る）。false と null は別物である: false でも、ほかのダイアログや
   * メニューが開いている間と日本語変換の最中はキー入力を無視する。
   */
  readonly confirmOpen: (() => boolean) | null;
  /** 文字の欄の中でも Escape を段へ渡すか。 */
  readonly escapeInEditable: boolean;
  /** Escape の段。止めるかどうかは段が決める。 */
  readonly onEscape: (e: KeyboardEvent, ctx: ToolKeyContext) => void;
  /**
   * Escape 以外のキー入力（追加・分割・穴あけの Enter、頂点を1つ戻す等）。テキスト入力欄の中の
   * 入力はここへ来ない。状態に応じた条件は呼び出し側で判定する。
   */
  readonly onOtherKey?: ((e: KeyboardEvent) => void) | undefined;
  /**
   * 再登録の依存配列。共通化する前に各ツールが effect へ渡していたものをそのまま渡す。
   * コールバックを退避して再登録をなくすと、登録の順序が変わりうるので、再登録のタイミングは
   * 変えない。
   */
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
        // **押しっぱなしの繰り返しでは段を下りない**（B491）。重なりの解決の画面を Esc で閉じて描いている途中へ
        // 戻った直後、同じ Esc の繰り返しが「捨てますか」を開き、次の繰り返しがそれに「捨てる」と答えて、戻した
        // ばかりの描きかけ・対象を消す。離して押し直した Esc は今までどおり 1 段下りる。大域の側は
        // `map-focus-scope.ts` の `NO_REPEAT_COMMANDS`。
        if (e.repeat) {
          e.preventDefault();
          return;
        }
        onEscape(e, { inEditable, target });
        return;
      }
      // **押しっぱなしの Enter でも確定しない。** 重なりの解決の［キャンセル］の上で押した Enter の繰り返しが、
      // 戻ってきた描きかけをもう一度確定する。焦点が確定のボタンへ戻る道具でも、ボタンが押されないように止める。
      if (e.key === 'Enter' && e.repeat) {
        e.preventDefault();
        return;
      }
      // 一覧の行の選択など、先に別の部品が使った Enter では確定しない。
      if (e.key === 'Enter' && e.defaultPrevented) return;
      // Tab でオプションバーのボタン（［1 つ戻す］［キャンセル］など）へ移動して押した Enter は、そのボタンを
      // 押す。マウスで押した後にフォーカスが残っているだけなら、作図の Enter（確定）として扱う。
      if (e.key === 'Enter' && e.target instanceof Element) {
        const button = e.target.closest('.option-bar button');
        if (button !== null && button !== clickedButton.current) return;
        // キーでメニューバーへ移ったときも同じ。マウスを使った後は、メニューの項目を選んだ後も、そこから開いた設定の
        // 画面をマウスで閉じた後も、フォーカスが上の段のボタンに残っているだけなので、作図の Enter として扱う。
        if (movedByKey.current && e.target.closest('.menubar') !== null) return;
      }
      onOtherKey?.(e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // deps は呼び手が渡した並びそのもの（上の注記）。
  }, deps);
}
