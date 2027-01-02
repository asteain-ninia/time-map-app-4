// 枠に収まることを実寸で確かめる検査で使う、ウィンドウサイズと長い名前。

export const WINDOW_SIZES = [
  { width: 1280, height: 800 },
  { width: 1024, height: 700 },
  { width: 800, height: 600 },
] as const;

export const LONG_NAMES = {
  '日本語 40 字': '東方辺境諸侯領連合王国及び北部高原自治都市同盟共同統治地域特別行政管区第七番区画',
  '区切りの無い英数字 80 字': 'Abcdefghij'.repeat(8),
} as const;
