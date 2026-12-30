// オプションバーの「◯◯ ▾」のパネルの共通の枠。
//
//   1. 帯が `overflow: hidden` なので、`position: fixed` でボタンの位置から座標を出す。
//   2. `[hidden]` の打ち消し（`.foo__panel[hidden] { display: none }`）を CSS に必ず書く。クラスの
//      `display` が勝つので、書かないと閉じていても画面の左上に残り、下のクリックを奪う。
//   3. 背面を覆う要素は置かず、文書の `pointerdown` を捕捉段で聞いて閉じる。
//   4. パネルには必ず `option-popover__layer` を付ける。付けないと、設定欄の `white-space: nowrap`
//      を受け継いで文が折り返さない。

import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { anchoredPanelPosition, keepSamePosition, type PanelPosition } from './anchored-panel';
import { useDismissable } from './use-dismissable';

export interface OptionPopoverRenderContext {
  /** いま開いているか（中身を開いている間だけ数え直したいときに使う）。 */
  readonly open: boolean;
  /** 中身から閉じる（「閉じる」ボタン・確定後など）。 */
  readonly close: () => void;
}

export interface OptionPopoverProps {
  /** アンカーの文字（▾ はこの部品が付ける）。 */
  readonly label: string;
  readonly buttonTestId: string;
  readonly panelTestId: string;
  /** アンカーの class（既存のポップオーバーの見た目をそのまま持ち越すため）。 */
  readonly buttonClassName: string;
  /** パネルの class。`[hidden]` の打ち消しを必ず CSS に書く。 */
  readonly panelClassName: string;
  /** パネルの読み上げ名。 */
  readonly ariaLabel: string;
  /** この値が変わったら閉じる。ツール・モード・時刻・プロジェクトなどを 1 つの文字列にして渡す。 */
  readonly closeKey: string;
  /** この値が変わったら位置を測り直す。中身の高さが変わるときに渡す。 */
  readonly measureKey?: unknown;
  /** 開閉の報せ（`focusOwner` の導出に使う）。 */
  readonly onOpenChange?: (open: boolean) => void;
  /** パネルの中身。 */
  readonly children: (ctx: OptionPopoverRenderContext) => ReactNode;
}

export function OptionPopover(props: OptionPopoverProps): JSX.Element {
  const {
    label,
    buttonTestId,
    panelTestId,
    buttonClassName,
    panelClassName,
    ariaLabel,
    closeKey,
    measureKey,
    onOpenChange,
    children,
  } = props;

  const [open, setOpen] = useState(false);
  /** 開閉の回数。開き直したときに、前に入力した文字を残さないために使う。 */
  const [toggles, setToggles] = useState(0);
  const [position, setPosition] = useState<PanelPosition | null>(null);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const panelId = useId();

  const close = useCallback(() => {
    setOpen(false);
  }, []);

  // 作法 3・4・5 は共通の hook が持つ（束の吹き出しと同じ規則で閉じる）。
  useDismissable({
    open,
    close,
    closeKey,
    insideRefs: [panelRef, anchorRef],
    onOpenChange,
    onEscape: () => anchorRef.current?.focus(),
  });

  // 開いた直後に、アンカーの矩形と実寸から置き場所を決める（作法 1）。
  useLayoutEffect(() => {
    if (!open) return;
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (anchor === null || panel === null) return;
    const next = anchoredPanelPosition(anchor, panel);
    setPosition((prev) => keepSamePosition(prev, next));
  }, [open, measureKey]);

  return (
    <>
      <button
        type="button"
        ref={anchorRef}
        className={buttonClassName}
        data-testid={buttonTestId}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={panelId}
        onClick={() => {
          setOpen((v) => !v);
          setToggles((n) => n + 1);
        }}
      >
        {label} ▾
      </button>
      <div
        id={panelId}
        ref={panelRef}
        className={`option-popover__layer ${panelClassName}`}
        data-testid={panelTestId}
        role="dialog"
        aria-label={ariaLabel}
        hidden={!open}
        data-text-history-key={toggles}
        style={position === null ? undefined : { left: position.left, top: position.top }}
      >
        {children({ open, close })}
      </div>
    </>
  );
}
