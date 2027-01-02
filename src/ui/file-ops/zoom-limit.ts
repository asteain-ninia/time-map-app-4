// ズームの上限・下限の入力検査と、地図へ渡す範囲。既定値と入力可能な範囲は、設定側
// （`../state/settings`）で持つ。倍率を範囲に収める計算は、描画側が行う。

// 境界の判定は共通の 1 つの関数を使う（保存ファイルの読み込みと同じ述語を使い、重複して持たない）。
import { isWithinZoomBoundary } from '../../domain/persistence/settings-constraints';
import {
  ZOOM_LIMIT_CEIL,
  ZOOM_LIMIT_FLOOR,
  type ProjectSettings,
} from '../state/settings';

import { ZOOM_LIMIT_TEXT } from './strings';

/** 地図の倍率の範囲。描画層の `ZoomRange` と同じ構造。2 つの項目のためだけに描画層を読み込まない。 */
export interface ZoomRangeValue {
  readonly minZoom: number;
  readonly maxZoom: number;
}

/** 断る理由と、その欄。 */
export interface ZoomLimitError {
  /** どちらの欄か。 */
  readonly field: 'zoomMin' | 'zoomMax';
  /** 断る理由の文。 */
  readonly message: string;
}

/** 検査の結果。通れば上限・下限、だめなら理由の一覧。 */
export type ZoomLimitValidation =
  | { readonly ok: true; readonly zoomMin: number; readonly zoomMax: number }
  | { readonly ok: false; readonly errors: readonly ZoomLimitError[] };

export const ZOOM_LIMIT_REJECTION = {
  notANumber: ZOOM_LIMIT_TEXT.notANumber,
  outOfRange: ZOOM_LIMIT_TEXT.outOfRange(String(ZOOM_LIMIT_FLOOR), String(ZOOM_LIMIT_CEIL)),
  order: ZOOM_LIMIT_TEXT.order,
} as const;

function isFiniteNumber(n: number): boolean {
  return typeof n === 'number' && Number.isFinite(n);
}

/**
 * 上限・下限を検査する。どちらも入力可能な範囲にあり、下限が上限以下であること。満たさなければ、
 * 理由をすべて返す。
 */
export function validateZoomLimits(
  zoomMin: number,
  zoomMax: number,
): ZoomLimitValidation {
  const errors: ZoomLimitError[] = [];

  if (!isFiniteNumber(zoomMin)) {
    errors.push({ field: 'zoomMin', message: ZOOM_LIMIT_REJECTION.notANumber });
  } else if (!isWithinZoomBoundary(zoomMin)) {
    errors.push({ field: 'zoomMin', message: ZOOM_LIMIT_REJECTION.outOfRange });
  }

  if (!isFiniteNumber(zoomMax)) {
    errors.push({ field: 'zoomMax', message: ZOOM_LIMIT_REJECTION.notANumber });
  } else if (!isWithinZoomBoundary(zoomMax)) {
    errors.push({ field: 'zoomMax', message: ZOOM_LIMIT_REJECTION.outOfRange });
  }

  // 大小は、両方が数のときだけ比べる。
  if (
    isFiniteNumber(zoomMin) &&
    isFiniteNumber(zoomMax) &&
    isWithinZoomBoundary(zoomMin) &&
    isWithinZoomBoundary(zoomMax) &&
    zoomMin > zoomMax
  ) {
    errors.push({ field: 'zoomMin', message: ZOOM_LIMIT_REJECTION.order });
  }

  return errors.length === 0
    ? { ok: true, zoomMin, zoomMax }
    : { ok: false, errors };
}

/**
 * プロジェクトの設定から、地図の倍率の範囲を取り出す。保存された値は検査済みなので、
 * ここでは直さない。
 */
export function zoomRangeOf(settings: ProjectSettings): ZoomRangeValue {
  return { minZoom: settings.zoomMin, maxZoom: settings.zoomMax };
}
