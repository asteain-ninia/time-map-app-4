// 測量の線と点を、描く図形の一覧にする。位置は地図の座標、大きさは px。何も無ければ空を返す。

import type { WorldCoordinate } from '../../domain/coordinate';
import type { GeoParams } from '../../domain/geo/geo-params';
import type { CoordinateDisplay } from '../../domain/survey/coords-format';
import { formatCoordinate } from '../../domain/survey/coords-format';
import {
  equirectangularPath,
  greatCirclePath,
} from '../../domain/survey/great-circle-path';
import { measureSurveyPair } from '../../domain/survey/measure';
import type {
  SurveyDraft,
  SurveyLine,
  SurveyState,
} from '../../domain/survey/survey-state';
import type { DrawPrimitive } from '../../render/map-renderer';
import { toWorldPoint, type WorldPoint } from '../../render/vtransform';

// 線の色や太さ。太さと大きさは px で、拡大しても変わらない。

export interface SurveyStyle {
  /** 大円の線の色。 */
  readonly greatCircleStroke: string;
  /**
   * 大円の線の破線（px の `[線, すき間]`）。正距円筒は実線、大円は破線で見分ける。
   * `SurveyMeasurementPanel` の見本も同じ値を使う。
   */
  readonly greatCircleDashPx: readonly number[];
  /** 正距円筒の線の色。 */
  readonly equirectangularStroke: string;
  /** 測っている途中の線の色。 */
  readonly previewStroke: string;
  /** 点の色。 */
  readonly markerFill: string;
  /** カーソルを追う点の色。 */
  readonly previewMarkerFill: string;
  readonly lineWidthPx: number;
  readonly previewWidthPx: number;
  readonly markerRadiusPx: number;
}

export const DEFAULT_SURVEY_STYLE: SurveyStyle = {
  greatCircleStroke: '#1565c0',
  greatCircleDashPx: [6, 4],
  equirectangularStroke: '#90a4ae',
  previewStroke: '#42a5f5',
  markerFill: '#1565c0',
  previewMarkerFill: '#42a5f5',
  lineWidthPx: 2,
  previewWidthPx: 1.5,
  markerRadiusPx: 5,
};

function toWorldPoints(path: readonly WorldCoordinate[]): WorldPoint[] {
  return path.map(toWorldPoint);
}

/** 測り終えた 1 組の図形。正距円筒の線・大円の線・両端の点の順に重ねる。 */
export function confirmedLinePrimitives(
  line: SurveyLine,
  style: SurveyStyle,
): DrawPrimitive[] {
  const gc = greatCirclePath(line.start, line.end);
  const eq = equirectangularPath(line.start, line.end);
  return [
    {
      kind: 'line',
      points: toWorldPoints(eq),
      widthPx: style.lineWidthPx,
      stroke: style.equirectangularStroke,
    },
    {
      kind: 'line',
      points: toWorldPoints(gc),
      widthPx: style.lineWidthPx,
      stroke: style.greatCircleStroke,
      dashPx: style.greatCircleDashPx,
    },
    {
      kind: 'point',
      at: toWorldPoint(line.start),
      radiusPx: style.markerRadiusPx,
      fill: style.markerFill,
    },
    {
      kind: 'point',
      at: toWorldPoint(line.end),
      radiusPx: style.markerRadiusPx,
      fill: style.markerFill,
    },
  ];
}

/** 測っている途中の図形。始点と、カーソルがあれば大円の線と終点。 */
export function draftPrimitives(
  draft: SurveyDraft,
  style: SurveyStyle,
): DrawPrimitive[] {
  const out: DrawPrimitive[] = [];
  if (draft.hover !== null) {
    const preview = greatCirclePath(draft.start, draft.hover);
    out.push({
      kind: 'line',
      points: toWorldPoints(preview),
      widthPx: style.previewWidthPx,
      stroke: style.previewStroke,
    });
    out.push({
      kind: 'point',
      at: toWorldPoint(draft.hover),
      radiusPx: style.markerRadiusPx,
      fill: style.previewMarkerFill,
    });
  }
  out.push({
    kind: 'point',
    at: toWorldPoint(draft.start),
    radiusPx: style.markerRadiusPx,
    fill: style.markerFill,
  });
  return out;
}

/** 全部の図形。測り終えた線は、測量をやめても描く。 */
export function buildSurveyPrimitives(
  state: SurveyState,
  style: SurveyStyle = DEFAULT_SURVEY_STYLE,
): DrawPrimitive[] {
  const out: DrawPrimitive[] = [];
  for (const line of state.lines) {
    out.push(...confirmedLinePrimitives(line, style));
  }
  if (state.draft !== null) {
    out.push(...draftPrimitives(state.draft, style));
  }
  return out;
}

/** 距離と、両端の座標。座標は度分秒と十進の両方を持つ。 */
export interface SurveyReadout {
  /** 始点。 */
  readonly start: WorldCoordinate;
  /** 終点。 */
  readonly end: WorldCoordinate;
  readonly startDisplay: CoordinateDisplay;
  readonly endDisplay: CoordinateDisplay;
  /** 地図の上の直線（実線）に沿った距離（km）。 */
  readonly equirectangularKm: number;
  /** 大円の距離（km）。 */
  readonly greatCircleKm: number;
}

/**
 * 今測っている線か、無ければ最後に測った線の距離と座標。どちらも無ければ `null`。今の赤道長と
 * 扁平率で、毎回計算する。
 */
export function currentMeasurement(
  state: SurveyState,
  geoParams: GeoParams,
): SurveyReadout | null {
  let start: WorldCoordinate | undefined;
  let end: WorldCoordinate | undefined;
  if (state.draft !== null && state.draft.hover !== null) {
    start = state.draft.start;
    end = state.draft.hover;
  } else {
    const last = state.lines[state.lines.length - 1];
    if (last !== undefined) {
      start = last.start;
      end = last.end;
    }
  }
  if (start === undefined || end === undefined) {
    return null;
  }
  const m = measureSurveyPair(start, end, geoParams);
  return {
    start,
    end,
    startDisplay: formatCoordinate(start),
    endDisplay: formatCoordinate(end),
    equirectangularKm: m.equirectangularKm,
    greatCircleKm: m.greatCircleKm,
  };
}
