// ボタンやメニューの項目の説明を出すツールチップ（FR-112）。
//
// - `pointer-events: none` にする。付けないと、上に出たツールチップが、その下のボタンのクリックを
//   奪う。
// - `position: fixed` で出す。ツールバーは `overflow-x: hidden` なので、中に置くと切れる。
//   `transform`・`filter`・`contain` を持つ祖先を作ると、fixed でも切れる。

import {
  cloneElement, useCallback, useId, useLayoutEffect, useRef, useState,
  type AriaAttributes, type ReactElement,
} from 'react';

export interface TooltipProps {
  readonly text: string;
  /** フォーカスを受ける部品。説明はこの部品に付ける。 */
  readonly children: ReactElement<Pick<AriaAttributes, 'aria-describedby'>>;
  /**
   * 表示位置。`above`（既定）は上。`beside-menu` と `beside-rail` は、メニューとツールバーの外側の
   * 横に表示し、隣の項目の文字を隠さない。
   */
  readonly placement?: 'above' | 'beside-menu' | 'beside-rail';
}

/** 吹き出しと窓の端との余白（px）。 */
const VIEWPORT_MARGIN = 4;
/** 吹き出しとアンカーの隙間（px）。 */
const ANCHOR_GAP = 4;
/** 幅を狭めるときの下限（px）。 */
const MIN_NARROWED_WIDTH = 160;

interface BubblePosition {
  readonly left: number;
  readonly top: number;
  /** 横の余白に収めるために狭めた幅。狭めないときは無い。 */
  readonly maxWidth?: number;
}

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/**
 * 横に表示するときの基準になる枠。`data-testid` では探さない（変更したときに、警告なく上に表示される
 * 動作に戻ってしまうため）。
 */
const BESIDE_CONTAINER = {
  'beside-menu': '[role="menu"]',
  'beside-rail': '.toolbar',
} as const;

/**
 * メニューとツールバーのツールチップの位置。枠の外の右 → 左 → 下の順に、ウィンドウに収まる所へ
 * 置く。どこにも収まらなければ、左右の広いほうの幅まで縮める。それでも狭ければウィンドウの中へ
 * 寄せる（枠に重なる）。
 */
export function bubbleBesideMenu(
  item: Box,
  menu: Box,
  bubble: { readonly width: number; readonly height: number },
  windowSize: { readonly width: number; readonly height: number },
): BubblePosition {
  const maxTop = Math.max(VIEWPORT_MARGIN, windowSize.height - bubble.height - VIEWPORT_MARGIN);
  const top = Math.min(Math.max(item.top, VIEWPORT_MARGIN), maxTop);
  const right = menu.right + ANCHOR_GAP;
  if (right + bubble.width + VIEWPORT_MARGIN <= windowSize.width) return { left: right, top };
  const left = menu.left - ANCHOR_GAP - bubble.width;
  if (left >= VIEWPORT_MARGIN) return { left, top };
  const roomRight = Math.floor(windowSize.width - VIEWPORT_MARGIN - right);
  const roomLeft = Math.floor(menu.left - ANCHOR_GAP - VIEWPORT_MARGIN);
  const room = Math.max(roomRight, roomLeft);
  if (menu.bottom + ANCHOR_GAP > maxTop && room >= MIN_NARROWED_WIDTH) {
    // 狭めると行数が増えるので、面積が同じになる高さに 1 行分を足して見積もる。
    const height = Math.ceil((bubble.width * bubble.height) / room) + bubble.height;
    return {
      left: roomRight >= roomLeft ? right : VIEWPORT_MARGIN,
      top: Math.min(top, Math.max(VIEWPORT_MARGIN, windowSize.height - height - VIEWPORT_MARGIN)),
      maxWidth: room,
    };
  }
  const maxLeft = Math.max(VIEWPORT_MARGIN, windowSize.width - bubble.width - VIEWPORT_MARGIN);
  return {
    left: Math.min(Math.max(menu.left, VIEWPORT_MARGIN), maxLeft),
    top: Math.min(menu.bottom + ANCHOR_GAP, maxTop),
  };
}

export function Tooltip(props: TooltipProps): JSX.Element {
  const { text, children, placement = 'above' } = props;
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<BubblePosition | null>(null);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const bubbleRef = useRef<HTMLSpanElement | null>(null);
  const id = useId();
  const describedBy = children.props['aria-describedby'];
  const trigger = cloneElement(children, {
    'aria-describedby': describedBy ? `${describedBy} ${id}` : id,
  });

  const close = useCallback(() => {
    setOpen(false);
    setPosition(null);
  }, []);

  // 描いた後、見える前に置くために useLayoutEffect を使う。
  useLayoutEffect(() => {
    if (!open) return;
    const anchor = anchorRef.current;
    const bubble = bubbleRef.current;
    if (anchor === null || bubble === null) return;
    const a = anchor.getBoundingClientRect();
    // 開いている間に文が替わったときも、狭める前の大きさを測る。
    const { maxWidth } = bubble.style;
    bubble.style.maxWidth = '';
    const b = bubble.getBoundingClientRect();
    bubble.style.maxWidth = maxWidth;
    const viewportWidth = window.innerWidth;
    const menu = placement === 'above' ? null : anchor.closest(BESIDE_CONTAINER[placement]);
    if (menu !== null) {
      const beside = bubbleBesideMenu(a, menu.getBoundingClientRect(), b, {
        width: viewportWidth,
        height: window.innerHeight,
      });
      setPosition((prev) =>
        prev !== null && prev.left === beside.left && prev.top === beside.top && prev.maxWidth === beside.maxWidth
          ? prev
          : beside,
      );
      return;
    }
    const maxLeft = Math.max(VIEWPORT_MARGIN, viewportWidth - b.width - VIEWPORT_MARGIN);
    const left = Math.min(Math.max(a.left, VIEWPORT_MARGIN), maxLeft);
    // 既定はアンカーの上。上に入りきらなければ下へ回す（メニューバーの項目が該当する）。
    const above = a.top - b.height - ANCHOR_GAP;
    const top = above >= VIEWPORT_MARGIN ? above : a.bottom + ANCHOR_GAP;
    setPosition((prev) =>
      prev !== null && prev.left === left && prev.top === top ? prev : { left, top },
    );
  }, [open, text, placement]);

  return (
    <span
      className="tooltip"
      data-testid="tooltip"
      ref={anchorRef}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={close}
      onFocus={() => setOpen(true)}
      onBlur={close}
    >
      <span title={text}>
        {trigger}
      </span>
      <span
        role="tooltip"
        id={id}
        hidden={!open}
        ref={bubbleRef}
        className="tooltip__bubble"
        data-testid="tooltip-bubble"
        style={position === null ? undefined : {
          left: position.left,
          top: position.top,
          ...(position.maxWidth === undefined ? {} : { maxWidth: position.maxWidth }),
        }}
      >
        {text}
      </span>
    </span>
  );
}
