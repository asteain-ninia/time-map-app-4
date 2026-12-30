// ステータスバーに出す、カーソルの経緯度（FR-111）。頻繁に変わるので React の外に置き、
// 表示する部品だけが購読する。

import type { WorldCoordinate } from '../../domain/coordinate';
import { formatLatDecimal, formatLonDecimal } from '../../domain/survey/coords-format';
import { clampLat } from '../../render';

/** 表示を更新する間隔（ミリ秒）。最後の位置は必ず届く。 */
export const CURSOR_READOUT_INTERVAL_MS = 50;

/** カーソルが地図の外なら `null`。 */
export type CursorWorldPosition = WorldCoordinate | null;

export type CursorPositionListener = (position: CursorWorldPosition) => void;

/**
 * カーソルの位置の置き場。変わったときだけ知らせ、変わらない間は同じ参照を返す
 * （`useSyncExternalStore` が無限に描き直さないため）。
 */
export class CursorPositionStore {
  private position: CursorWorldPosition = null;
  private readonly listeners = new Set<CursorPositionListener>();

  get(): CursorWorldPosition {
    return this.position;
  }

  set(position: WorldCoordinate): void {
    const current = this.position;
    if (current !== null && current.lon === position.lon && current.lat === position.lat) {
      return;
    }
    this.position = { lon: position.lon, lat: position.lat };
    this.emit();
  }

  clear(): void {
    if (this.position === null) return;
    this.position = null;
    this.emit();
  }

  subscribe(listener: CursorPositionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const l of this.listeners) l(this.position);
  }
}

/**
 * カーソルの座標の文。地図の外と、有限でない座標は null。
 *
 * 緯度が ±90 度を超える所も出さない。視点によっては画面に極の外側が入る。丸めると、
 * その帯が全部「北緯 90 度」になる。
 */
export function cursorCoordinateTexts(
  position: CursorWorldPosition,
): { readonly lat: string; readonly lon: string } | null {
  if (position === null) return null;
  if (!Number.isFinite(position.lat) || !Number.isFinite(position.lon)) return null;
  if (clampLat(position.lat) !== position.lat) return null;
  return { lat: formatLatDecimal(position.lat), lon: formatLonDecimal(position.lon) };
}
