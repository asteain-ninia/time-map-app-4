// 見た目の点検の測定値の形と判定。巡回（`__tour__`）と
// `e2e/inc8e-visual-unity.spec.ts` が同じ判定を使い、測る側は `e2e/helpers.ts` の
// `readControlMetrics`。判定だけを分けたのは、Playwright 抜きの単体検査
// （`src/test-support/control-problems.test.ts`）で確かめるため。

/** 見えている操作部品 1 個の実寸と計算済みのスタイル。 */
export interface ControlMetrics {
  tag: string;
  type: string | null;
  testid: string | null;
  cls: string;
  text: string;
  w: number;
  h: number;
  /** 文字の行数（縦に重ならない行を数える。同じ行で字の大きさが違っても 1 行）。 */
  lines: number;
  /** 文字が枠の幅からはみ出しているか。 */
  clipped: boolean;
  fontSize: string;
  border: string;
  radius: string;
  bg: string;
  color: string;
  whiteSpace: string;
  /** ウィンドウの左右の外へ出ているか（スクロール領域内にあるだけのものも真になる）。 */
  offscreenX: boolean;
  /** 窓の上下の外へ出ているか（同上）。 */
  offscreenY: boolean;
  /** 実際に横へスクロールできる祖先要素内にあるか（ウィンドウの外にあっても、スクロールすれば表示できる）。 */
  inScrollerX: boolean;
  /** 実際に縦へスクロールできる祖先の中に居るか（同上）。 */
  inScrollerY: boolean;
  disabled: boolean;
  pressed: boolean;
  /** 自分と祖先の `opacity` を掛けた値。 */
  opacity: number;
  /**
   * 文字と実際の背景のコントラスト比（小数 1 桁）。中の文字ごとに、祖先の背景と透明度を重ね合わせて
   * 計算したいちばん低い値。文字が無ければ null。
   */
  contrast: number | null;
}

/** 見えている見出し 1 個の実寸と計算済みのスタイル。 */
export interface HeadingMetrics {
  tag: string;
  text: string;
  h: number;
  fontSize: string;
  fontWeight: string;
  margin: string;
}

/** 揃えた高さ（設計変数 24 / 28 / 32）と、道具のレール（36。B56）・地図のズーム（40）。 */
const ALLOWED_CONTROL_HEIGHTS = [24, 28, 32, 36, 40];

/**
 * 統一した高さに合わせないボタン（細い行の中で行の高さに従うもの、中身で高さが決まる選択肢）と、その下限。個別に
 * 指定したものに絞る（教訓 5.83）。所属の候補と状態行のボタンはここへ入れない。統一した高さに合っているので、通常の
 * 検査で確認する。
 */
const ROW_BOUND_CONTROLS: readonly { readonly name: RegExp; readonly min: number }[] = [
  { name: /^ledger-(expand|kind|eye)-/, min: 16 },
  { name: /^feature-list-item-/, min: 16 },
  { name: /^conflict-row-select-/, min: 16 },
  // 分割の継承先の選択は、名前と説明の 2 行を持つ選択肢（下限は押せる高さ）。
  { name: /^knife-choose-/, min: 28 },
];

/** 1 ボタンの中に複数行の情報を並べる行（ラベルではない）。 */
const MULTI_LINE_ROW = /^(anchor-row-|conflict-row-select-|backup-row-|knife-choose-)/;

/** 確定の文そのものがダイアログの幅より長いボタン（文言は総点検で直す。docs/現状.md の B103）。 */
const LONG_LABEL = new Set(['pre-save-confirm']);

/** 幅が決まっていて省略記号で切る前提のボタン（全文は吹き出しで読める）。 */
const CLIPS_BY_DESIGN = /^ledger-kind-/;

/** ボタンの文字の大きさ（本文 12px・補助 11px と、幅の決まった 10px の 2 つ。`visual-unity.test.ts` が値を固定）。 */
const BUTTON_FONT_SIZES = ['12px', '11px', '10px'];

/** 基本の本文の色。無効状態のボタンがこの色だと、見た目が押せるボタンと同じになる。 */
const BODY_TEXT_COLOR = 'rgb(31, 39, 51)';

/** 読める文字として求めるコントラスト比。 */
export const MIN_CONTRAST = 4.5;

/** 測った操作部品の中で、見た目の決まりから外れているものを文にして返す（巡回と E2E が同じ判定を使う）。 */
export function controlProblems(controls: readonly ControlMetrics[]): string[] {
  const out: string[] = [];
  for (const c of controls) {
    const name = c.testid ?? `.${c.cls}`;
    const readable = c.tag === 'button' || c.tag === 'select' || c.tag === 'textarea' || c.tag === 'input';
    if (readable && c.contrast !== null && c.contrast < MIN_CONTRAST) {
      out.push(`${name}: コントラスト比 ${String(c.contrast)}「${c.text}」${c.disabled ? '（無効）' : ''}${c.pressed ? '（押されている）' : ''}`);
    }
    if (c.disabled && c.opacity < 1) out.push(`${name}: 無効に透明度を重ねている (${String(c.opacity)})`);
    // スクロールで表示できるかは縦方向と横方向を分けて確認する（B103）。縦にスクロールできる欄の
    // 中でも、横にはみ出していれば表示できない。
    if (c.offscreenX && !c.inScrollerX) out.push(`${name}: 窓の横の外に出て、スクロールでも届かない「${c.text}」`);
    if (c.offscreenY && !c.inScrollerY) out.push(`${name}: 窓の縦の外に出て、スクロールでも届かない「${c.text}」`);
    if (c.tag !== 'button') continue;
    if (!BUTTON_FONT_SIZES.includes(c.fontSize)) out.push(`${name}: ボタンの文字が ${c.fontSize}「${c.text}」`);
    if (c.disabled && c.color === BODY_TEXT_COLOR) out.push(`${name}: 無効なのに本文の色のまま「${c.text}」`);
    if (c.clipped && !CLIPS_BY_DESIGN.test(name)) out.push(`${name}: 文字が幅から切れる「${c.text}」`);
    if (c.border.includes('outset')) out.push(`${name}: ブラウザ既定の枠 (${c.border})`);
    if (c.radius === '0px' && !c.border.startsWith('0px')) out.push(`${name}: 角丸なしの枠`);
    const bound = ROW_BOUND_CONTROLS.find((r) => r.name.test(name));
    if (bound !== undefined) {
      if (c.h < bound.min) out.push(`${name}: 行の中のボタンが低すぎる ${String(c.h)}px`);
    } else if (!LONG_LABEL.has(name) && !ALLOWED_CONTROL_HEIGHTS.some((h) => Math.abs(c.h - h) <= 0.5)) {
      out.push(`${name}: 高さ ${String(c.h)}px`);
    }
    if (c.lines > 1 && !MULTI_LINE_ROW.test(name) && !LONG_LABEL.has(name)) {
      out.push(`${name}: ${String(c.lines)} 行に折り返す「${c.text}」`);
    }
  }
  return [...new Set(out)];
}
