// 経度シフトの変換と中心経度のプリセット（U18 / FR-12）。
// ドメイン層の純粋なモジュールであり、フレームワークに依存しない。
//
// 範囲（仕様書 §経度シフト UI FR-12）:
// - 「スライダー操作量 → 中心経度移動量」の単一の変換。画面上の移動感が一定になるようズーム倍率で
//   割り、拡大時は同じスライダー変化量でも中心経度の移動量を小さくする（受け入れ基準 12）。
//   呼び出し側がズーム倍率を二重適用しないよう、このモジュール内の 1 か所だけで倍率を扱う
//   （教訓 5.16 倍率の二重適用防止）。
// - 中心経度のプリセット（0° 中心 / 180° 中心）。
// - 数値表示に使う中心経度の代表値。日付変更線付近で正規の表記になるよう、U05 の関数で範囲 [-180,
//   180) に収める（R3）。
//
// このモジュールが扱わないこと（仕様書 §やらないこと）:
// - 中心経度の状態の保持（U16 のセッションストアの責務）。
// - カメラ変換の所有（U17 の責務）。呼び出し側がカメラへ設定する新しい連続した経度を返すだけにする
//   （教訓 5.17）。
// - ±360° の折り返し計算の再実装（U05 の `wrapLonDeg` を単一の真実源として使う）。

import { wrapLonDeg } from '../geo/longitude';

/**
 * スライダー値 1 単位あたりの画面上の移動量（ピクセル）。
 * スライダー値は抽象的な「シフト単位」であり、この定数で画面座標のピクセル移動量に変換したうえで、
 * {@link shiftToLonDelta} がズーム（1° あたりの CSS ピクセル数）で割って度数に変換する。
 * ピクセル数をここに定数として置くことで、常に画面上の移動感が一定になるようにしている。
 */
export const SHIFT_PX_PER_UNIT = 100;

/**
 * スライダーの操作量を、ズームに応じて中心経度の移動量（度）へ変換する。
 * ズームに関わらず画面上の移動距離が一定になるようにする（FR-12 §シフト量はズームレベルに依存 /
 * 受け入れ基準 12）。
 *
 * `zoom` は 1° あたりの CSS ピクセル数（U17 のカメラ倍率）である。
 * 画面上の移動量は `shift * SHIFT_PX_PER_UNIT` ピクセルであり、これを `zoom`（px/deg）で割ると
 * 度数になる。したがってズームが大きい（1° あたりのピクセル数が多い）ほど、
 * 同じスライダー操作量に対する度数の移動量は小さくなり、画面上の移動感は一定に保たれる。
 * ズームによる除算はこの関数内だけで行う（教訓 5.16: 呼び出し側でもズーム倍率を適用すると二重
 * 適用になる）。
 *
 * `zoom` が 0 以下または非有限値（まだ計測されていないカメラ状態など）の場合、
 * または `shift` が非有限値の場合は `NaN` や `Infinity` を返さず 0 を返す（病的入力の安全性）。
 */
export function shiftToLonDelta(shift: number, zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0 || !Number.isFinite(shift)) {
    return 0;
  }
  return (shift * SHIFT_PX_PER_UNIT) / zoom;
}

/**
 * 連続した経度の中心経度にシフト操作量を適用し、新しい連続した経度を返す。
 * 範囲 [-180, 180) への折り返しは行わない。カメラは連続した経度を保持し（FR-07）、
 * 折り返しは表示時にのみ行う（{@link representativeCenterLon} を参照）。
 * 純粋関数であり、ズーム倍率の適用は {@link shiftToLonDelta} の内部のみで行う（教訓 5.16）。
 */
export function applyLongitudeShift(
  centerLon: number,
  shift: number,
  zoom: number,
): number {
  return centerLon + shiftToLonDelta(shift, zoom);
}

// --- 中心経度プリセット（FR-12 0度中心 / 180度中心） ------------------------

/**
 * 名前付きの中心経度プリセット（仕様書 FR-12: 0度中心 / 180度中心 等）。値は範囲 [-180, 180) の
 * 代表値であり、呼び出し側は連続した経度である中心経度にこの値をそのまま設定する（代表値自身も
 * 有効な連続した経度である）。UI のボタンとテストで同じ一覧を共有できるよう変更不可にしている（教訓
 * 5.19）。
 */
export const CENTER_LON_PRESET = {
  /** 本初子午線を中心とする表示（中心経度 0°）。 */
  PrimeMeridian: 'primeMeridian',
  /** 太平洋を中心とする表示（中心経度 180°）。 */
  Pacific: 'pacific',
} as const;

export type CenterLonPreset =
  (typeof CENTER_LON_PRESET)[keyof typeof CENTER_LON_PRESET];

/** 各プリセットに対応する中心経度（度）。 */
export const CENTER_LON_PRESET_VALUE: Readonly<Record<CenterLonPreset, number>> = {
  [CENTER_LON_PRESET.PrimeMeridian]: 0,
  [CENTER_LON_PRESET.Pacific]: 180,
};

/**
 * プリセットに対応する連続した経度の中心経度を返す。呼び出し側はこの値をカメラの中心に設定する。
 * 純粋関数。
 */
export function centerLonForPreset(preset: CenterLonPreset): number {
  return CENTER_LON_PRESET_VALUE[preset];
}

/**
 * 絶対経度指定のテキスト入力値を解析し、連続した経度の中心経度を返す（HB3-1 裁定 2026-08-06: 相対
 * ジョグに加え中心経度の直接入力を提供する）。空文字列・空白のみ・非数値など有限数でない場合は
 * `null` を返し、呼び出し側が推測せず確定操作を無効化できるようにする。
 * 範囲外の値は U05 の `wrapLonDeg` で範囲 [-180, 180) に収める（単一の真実源、R3）。
 * たとえば "190" は 170°W を意味する。代表値自身も有効な連続した経度であるためである
 * （{@link centerLonForPreset} と同じ規約）。純粋関数。
 */
export function parseAbsoluteCenterLon(raw: string): number | null {
  const trimmed = raw.trim();
  // `Number('')` が 0 を返すため、数値変換の前に空文字列を検査する。
  if (trimmed === '') return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return null;
  return wrapLonDeg(value);
}

/**
 * 数値表示に使う中心経度の代表値を返す（仕様書 FR-12 §現在の中心経度を数値表示）。
 * 日付変更線付近で正規の表記になるよう、U05 の `wrapLonDeg` で連続した経度を範囲 [-180, 180) に
 * 収める（単一の真実源、R3）。純粋関数。
 */
export function representativeCenterLon(centerLon: number): number {
  return wrapLonDeg(centerLon);
}

/**
 * 中心経度を数値表示用に整形する（例: "中心経度: 0°"、"中心経度: 170°E"、"中心経度: 180°"）。
 * 日付変更線をまたいでも正規の表記になるよう代表値を使う（受け入れ基準 11）。
 * シフト後の中心経度が整数度に飛ばず連続的に読めるよう、小数点以下 1 桁で表示する。
 */
export function formatCenterLonDisplay(centerLon: number): string {
  const rep = representativeCenterLon(centerLon);
  const rounded = Math.round(rep * 10) / 10;
  if (rounded === 0) return '0°';
  if (rounded === -180 || rounded === 180) return '180°';
  const hemi = rounded > 0 ? 'E' : 'W';
  return `${Math.abs(rounded)}°${hemi}`;
}
