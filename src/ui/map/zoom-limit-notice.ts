// 拡大・縮小の上下限を超える操作を、理由を添えて断る。理由が出ないと、故障か上限かが画面から
// 分からない。
//
// 操作の前の倍率がすでに上限か下限なら、その向きの操作は何も変えないので断る。文には設定で入力した
// 倍率を使う。ただし、全体表示に合わせて実際の下限が設定より低いときは、実際の下限を知らせる。

import type { ZoomDirection } from './keyboard-zoom';

import { ZOOM_LIMIT_NOTICE_TEXT } from './strings';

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
  readonly status: string;
}

/** 倍率を画面表示用に整形する。整数ならそのまま、小数がある場合は小数 1 桁まで表示する。 */
function formatTimes(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, '');
}

export const ZOOM_LIMIT_NOTICE_STRINGS = {
  sideMax: (max: number): string => ZOOM_LIMIT_NOTICE_TEXT.sideMax(formatTimes(max)),
  sideMin: (min: number): string => ZOOM_LIMIT_NOTICE_TEXT.sideMin(formatTimes(min)),
  statusMax: (max: number): string =>
    ZOOM_LIMIT_NOTICE_TEXT.statusMax(formatTimes(max)),
  statusMin: (min: number): string =>
    ZOOM_LIMIT_NOTICE_TEXT.statusMin(formatTimes(min)),
} as const;

/**
 * 上限か下限に達しているとみなす相対許容誤差。浮動小数点の往復でわずかにずれても、達していると
 * 判定する。
 */
const AT_LIMIT_EPSILON = 1e-9;

/** その向きの操作を断るべきなら文を、そうでなければ null を返す。 */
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
  /** 拒否した時点の倍率。いまの倍率がこの値と違えば、ボタンの脇のメッセージを消す。 */
  readonly zoom: number;
}

/** ボタンの脇の文を持つ、React の外のストア。 */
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

/** 倍率が断った時点から変わっていなければ true。 */
export function zoomLimitNoteVisible(note: ZoomLimitNote | null, zoomNow: number): boolean {
  if (note === null) return false;
  const scale = Math.max(Math.abs(note.zoom), 1e-12);
  return Math.abs(zoomNow - note.zoom) / scale <= 1e-6;
}
