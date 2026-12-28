// UI 層（地図）: ズームの上下限を超えた操作を理由を添えて拒否する（増分 8E / G-21）。
//
// 解決する課題: 拡大の上限（既定 50 倍）で［＋］や Ctrl+= を押しても地図は何も変化せず、
// 故障か上限かが画面から分からなかった（設計書 §H.5 の「無反応にしない」）。
// 設計書 §F の G-21 では「地図内のズームボタンの脇と状態行」に表示すると定めている。
//
// このモジュールに置くのは判定・文言・小さなストアだけである。
// ズーム処理本体（U17 の `zoomStepAtCursor` とクランプ、`keyboardZoomCamera`）は変更しない。
// 増分 8A が上限で［拡大］ボタンを表示しないようにする修正を入れているため、
// 変更箇所を分離している（依頼書の制約 3）。判定は現在の上限値を読むだけであり、
// 押下前の倍率がすでに上限または下限に達していれば、その向きの 1 操作は何も変化させないため
// 拒否する。
//
// 上限値には 2 種類ある。カメラが実際にクランプに使う値（`ZoomRange`、描画単位）と、
// 利用者が設定で入力した倍率（`projectSettings.zoomMin / zoomMax`）である。
// 文言には設定値を使うが、全体表示に合わせて実際の下限が設定より低いときは、
// 実際の下限を知らせる（B85）。

import type { ZoomDirection } from './keyboard-zoom';

import { ZOOM_LIMIT_NOTICE_TEXT } from './strings';

/** 判定に使う範囲（`render/camera` の `ZoomRange` と同じ形式）。 */
export interface ZoomLimitRange {
  readonly minZoom: number;
  readonly maxZoom: number;
}

/** 文言に表示する、利用者が設定した倍率（`ProjectSettings` の 2 項目）。 */
export interface ZoomLimitSettings {
  readonly zoomMin: number;
  readonly zoomMax: number;
}

/** 拒否したときに表示する 2 種類の文言。 */
export interface ZoomLimitRefusal {
  /** ズームボタンの脇に出す短い文。 */
  readonly side: string;
  /** 状態行に出す文言（何が起きたか、なぜか、次に何をするか。§H.5）。 */
  readonly status: string;
}

/** 倍率を画面表示用に整形する。整数ならそのまま、小数がある場合は小数 1 桁まで表示する。 */
function formatTimes(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, '');
}

/** 画面に表示する文言（教訓 5.19: 文言は定数を経由する）。 */
export const ZOOM_LIMIT_NOTICE_STRINGS = {
  sideMax: (max: number): string => ZOOM_LIMIT_NOTICE_TEXT.sideMax(formatTimes(max)),
  sideMin: (min: number): string => ZOOM_LIMIT_NOTICE_TEXT.sideMin(formatTimes(min)),
  statusMax: (max: number): string =>
    ZOOM_LIMIT_NOTICE_TEXT.statusMax(formatTimes(max)),
  statusMin: (min: number): string =>
    ZOOM_LIMIT_NOTICE_TEXT.statusMin(formatTimes(min)),
} as const;

/**
 * 上限または下限に達しているとみなす相対許容誤差。クランプでは上限値そのものを代入するため本来は
 * 等しくなるが、浮動小数点演算の往復でごくわずかにずれても到達していると判定する。
 */
const AT_LIMIT_EPSILON = 1e-9;

/**
 * その向きの 1 操作を拒否すべきかどうかを判定する。押下前の倍率がすでに拡大上限または縮小下限に
 * 達していれば拒否の文言を返し、そうでなければ null を返す（通常どおりズームが進む）。
 */
export function zoomLimitRefusal(
  direction: ZoomDirection,
  zoomBefore: number,
  range: ZoomLimitRange,
  settings: ZoomLimitSettings,
): ZoomLimitRefusal | null {
  if (!Number.isFinite(zoomBefore)) return null;
  if (direction === 'in') {
    if (zoomBefore < range.maxZoom * (1 - AT_LIMIT_EPSILON)) return null;
    return {
      side: ZOOM_LIMIT_NOTICE_STRINGS.sideMax(settings.zoomMax),
      status: ZOOM_LIMIT_NOTICE_STRINGS.statusMax(settings.zoomMax),
    };
  }
  if (zoomBefore > range.minZoom * (1 + AT_LIMIT_EPSILON)) return null;
  const minimum = Math.min(settings.zoomMin, range.minZoom);
  return {
    side: ZOOM_LIMIT_NOTICE_STRINGS.sideMin(minimum),
    status: ZOOM_LIMIT_NOTICE_STRINGS.statusMin(minimum),
  };
}

/** ズームボタンの脇に表示している拒否メッセージ。非表示の場合は null とする。 */
export interface ZoomLimitNote {
  readonly text: string;
  /**
   * 拒否した時点の倍率。倍率がこの値から変化したら上限ではなくなるため、ボタン脇の文言を消去する。
   */
  readonly zoom: number;
}

/**
 * ボタン脇の文言を保持するストア（React の外の最小限の pub/sub。`StatusMessageStore` と同じ形式）。
 * 地図のマウント時（`onMapMount`）に値を更新し、ボタン脇のコンポーネントだけが購読する。
 */
export class ZoomLimitNoteStore {
  private note: ZoomLimitNote | null = null;
  private readonly listeners = new Set<() => void>();

  get = (): ZoomLimitNote | null => this.note;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  show(text: string, zoom: number): void {
    const current = this.note;
    if (current !== null && current.text === text && current.zoom === zoom) return;
    this.note = { text, zoom };
    this.emit();
  }

  clear(): void {
    if (this.note === null) return;
    this.note = null;
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}

/**
 * ボタン脇の文言を表示し続けてよいかを判定する。倍率が拒否時点から変化していなければ true を返す。
 */
export function zoomLimitNoteVisible(note: ZoomLimitNote | null, zoomNow: number): boolean {
  if (note === null) return false;
  const scale = Math.max(Math.abs(note.zoom), 1e-12);
  return Math.abs(zoomNow - note.zoom) / scale <= 1e-6;
}
