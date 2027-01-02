// 時間軸の操作のボタンを、ウィンドウの幅で「≫」へ畳む決まり。
//
// ウィンドウの幅だけで決める。並んだボタンの幅を測って決めると、畳む → 幅が縮む → もっと畳む、
// と続いてしまう。幅の見積もり {@link RAIL_GROUP_WIDTH} は CSS の固定の幅と同じ値なので、
// 実際の幅とずれない。

/** 折りたたみの段階（狭くなるほど後の段階になる）。分岐識別子は定数を経由する。 */
export const RAIL_FOLD = {
  /** 1440px 以上。全部出す。 */
  Full: 'full',
  /** 1120〜1439px。100 年送りを「≫」へ。 */
  NoHundred: 'noHundred',
  /** 960〜1119px。拡大の 3 ボタンを「拡大 ▾」1 個へ／ステップ単位を「≫」へ。 */
  ZoomMenu: 'zoomMenu',
  /** 800〜959px。錨ジャンプはキーだけ／再生は「▶」のみ。 */
  KeysOnly: 'keysOnly',
} as const;

export type RailFoldLevel = (typeof RAIL_FOLD)[keyof typeof RAIL_FOLD];

/** 段が変わるウィンドウの幅。 */
export const RAIL_FOLD_BREAKPOINTS = {
  full: 1440,
  noHundred: 1120,
  zoomMenu: 960,
} as const;

/** ウィンドウの幅から、畳む段を決める。 */
export function railFoldOf(windowWidth: number): RailFoldLevel {
  if (windowWidth >= RAIL_FOLD_BREAKPOINTS.full) return RAIL_FOLD.Full;
  if (windowWidth >= RAIL_FOLD_BREAKPOINTS.noHundred) return RAIL_FOLD.NoHundred;
  if (windowWidth >= RAIL_FOLD_BREAKPOINTS.zoomMenu) return RAIL_FOLD.ZoomMenu;
  return RAIL_FOLD.KeysOnly;
}

/** ボタンのまとまり。`width` は CSS の固定の幅（px）。 */
export interface RailGroup {
  readonly id: string;
  /** その段で実際に占める幅（px）。CSS の固定幅と同じ値。 */
  readonly width: number;
}

/** 部品どうしのすき間（px）。CSS の `gap` と同じ値。 */
export const RAIL_GROUP_GAP = 8;
/** 操作列の左右の余白の合計（px）。CSS の `padding` と同じ値。 */
export const RAIL_ROW_PADDING = 24;

/**
 * まとまりの幅（px）。±1 の送り・年の入力・再生は、いつも残す。`RailControls.tsx` が同じ
 * id で並べる。
 */
export const RAIL_GROUP_WIDTH = {
  /** 「◀ 前へ」「次へ ▶」。U-8 の下限（64×32）を 2 個。 */
  step1: 128,
  step10: 112,
  step100: 112,
  /** 「[ 1200 ]年 ⏎ [ジャンプ]」。 */
  year: 152,
  /** 「月日 ▾」。 */
  ymd: 56,
  /** 「▶ 再生」と速度。広いほうの「一時停止」に合わせてある。 */
  playFull: 192,
  /** 「▶」だけ。 */
  playMin: 64,
  /** 拡大「−」「＋」「全体」。実寸 115.6 に合わせた。 */
  zoomFull: 120,
  /** 「拡大 ▾」1 個。実寸 54.4 に合わせた。 */
  zoomMenu: 56,
  /** 「◀錨」「錨▶」。実寸 104 に合わせた。 */
  anchorJump: 104,
  /** ステップ単位（月日 ▾）。実寸 100.8 に合わせた。 */
  unit: 104,
  overflow: 40,
} as const;

/**
 * グループ全体。行に出ていないものは「≫」に出す。1 つずつ追加する形にすると、追加し
 * 忘れたものがどちらにも出なくなる。
 */
export const RAIL_ALL_GROUPS: readonly (keyof typeof RAIL_GROUP_WIDTH)[] = [
  'step100',
  'step10',
  'step1',
  'year',
  'ymd',
  'playFull',
  'zoomFull',
  'anchorJump',
  'unit',
];

/** その段で操作列に並ぶまとまりを、左から順に返す。 */
export function railGroupsAt(level: RailFoldLevel): readonly RailGroup[] {
  const g = (id: keyof typeof RAIL_GROUP_WIDTH): RailGroup => ({
    id,
    width: RAIL_GROUP_WIDTH[id],
  });
  switch (level) {
    case RAIL_FOLD.Full:
      return [
        g('step100'),
        g('step10'),
        g('step1'),
        g('year'),
        g('ymd'),
        g('playFull'),
        g('zoomFull'),
        g('anchorJump'),
        g('unit'),
      ];
    case RAIL_FOLD.NoHundred:
      return [
        g('step10'),
        g('step1'),
        g('year'),
        g('ymd'),
        g('playFull'),
        g('zoomFull'),
        g('anchorJump'),
        g('unit'),
        g('overflow'),
      ];
    case RAIL_FOLD.ZoomMenu:
      return [
        g('step10'),
        g('step1'),
        g('year'),
        g('playFull'),
        g('zoomMenu'),
        g('anchorJump'),
        g('overflow'),
      ];
    case RAIL_FOLD.KeysOnly:
      return [g('step1'), g('year'), g('playMin'), g('zoomMenu'), g('overflow')];
  }
}

/** その段で操作列が要する幅（px）。すき間と左右の余白まで数える。 */
export function railContentWidth(level: RailFoldLevel): number {
  const groups = railGroupsAt(level);
  const sum = groups.reduce((acc, x) => acc + x.width, 0);
  const gaps = Math.max(0, groups.length - 1) * RAIL_GROUP_GAP;
  return sum + gaps + RAIL_ROW_PADDING;
}

/**
 * 折りたたんだ後の最小幅。最も狭い段階で、これを超えてはいけない。超えると、800px のウィンドウで
 * 右端がはみ出す。
 */
export const RAIL_MIN_CONTENT_WIDTH = 672;

/** 対応する最小のウィンドウ幅。この幅で操作列が収まることを契約テストで固定する。 */
export const RAIL_MIN_WINDOW_WIDTH = 800;
