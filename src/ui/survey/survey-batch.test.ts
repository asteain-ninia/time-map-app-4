import { describe, expect, it } from 'vitest';

import { createGeoParams } from '../../domain/geo/geo-params';
import { greatCircleDistanceKm } from '../../domain/geo/geodesy';
import {
  formatCoordinate,
  formatLatDecimal,
  formatLatDms,
  formatLonDecimal,
  formatLonDms,
} from '../../domain/survey/coords-format';
import {
  clickPoint,
  enableSurveyMode,
  initialSurveyState,
  updateHover,
} from '../../domain/survey/survey-state';
import {
  DEFAULT_SURVEY_STYLE,
  buildSurveyPrimitives,
  confirmedLinePrimitives,
  currentMeasurement,
  draftPrimitives,
} from './survey-batch';

const GEO = createGeoParams(40075, 0);
const P = (lon: number, lat: number) => ({ lon, lat });

function withTwoConfirmed() {
  let s = enableSurveyMode(initialSurveyState());
  s = clickPoint(s, P(0, 0));
  s = clickPoint(s, P(20, 10));
  s = clickPoint(s, P(-30, -5));
  s = clickPoint(s, P(40, 15));
  return s;
}

describe('buildSurveyPrimitives (FR-15 描画記述)', () => {
  it('empty state yields an empty list (教訓 5.18)', () => {
    expect(buildSurveyPrimitives(initialSurveyState())).toEqual([]);
  });

  it('増分 8C / N-52: 正距円筒の線は実線、大円の線は破線（色見本と同じ値）', () => {
    const prims = confirmedLinePrimitives(
      { id: 1, start: P(0, 0), end: P(20, 10) },
      DEFAULT_SURVEY_STYLE,
    );
    const lines = prims.flatMap((p) => (p.kind === 'line' ? [p] : []));
    const eq = lines.find((l) => l.stroke === DEFAULT_SURVEY_STYLE.equirectangularStroke);
    const gc = lines.find((l) => l.stroke === DEFAULT_SURVEY_STYLE.greatCircleStroke);
    expect(lines).toHaveLength(2);
    expect(prims.filter((p) => p.kind === 'point')).toHaveLength(2);
    expect(eq?.points).toHaveLength(2);
    expect(eq?.dashPx).toBeUndefined();
    expect(gc?.points.length).toBeGreaterThan(2);
    expect(gc?.dashPx).toEqual(DEFAULT_SURVEY_STYLE.greatCircleDashPx);
    expect(DEFAULT_SURVEY_STYLE.greatCircleDashPx.length).toBeGreaterThan(0);
  });

  it('two confirmed lines + a draft all appear', () => {
    let s = withTwoConfirmed();
    s = clickPoint(s, P(5, 5)); // start a 3rd draft
    s = updateHover(s, P(9, 9));
    const prims = buildSurveyPrimitives(s);
    const points = prims.filter((p) => p.kind === 'point');
    // 2 lines * 2 markers = 4, + draft start + draft hover = 6.
    expect(points.length).toBe(6);
  });

  it('confirmed lines render even when survey mode is OFF (FR-15 残存)', () => {
    let s = withTwoConfirmed();
    s = { ...s, active: false };
    const prims = buildSurveyPrimitives(s);
    expect(prims.length).toBeGreaterThan(0);
  });

  it('FR-17: all marker/line sizes are screen-fixed px from the style', () => {
    const prims = buildSurveyPrimitives(withTwoConfirmed());
    // Two confirmed lines: each gives 2 markers and 2 lines (equirectangular
    // and great-circle), so both checks below run on 4 primitives each.
    expect(prims.filter((p) => p.kind === 'point')).toHaveLength(4);
    expect(prims.filter((p) => p.kind === 'line')).toHaveLength(4);
    for (const p of prims) {
      if (p.kind === 'point') expect(p.radiusPx).toBe(DEFAULT_SURVEY_STYLE.markerRadiusPx);
      if (p.kind === 'line') expect(p.widthPx).toBe(DEFAULT_SURVEY_STYLE.lineWidthPx);
    }
  });
});

describe('draftPrimitives (一時表示 / 教訓 5.18)', () => {
  it('start placed, no hover yet -> only the start marker', () => {
    const prims = draftPrimitives({ start: P(0, 0), hover: null }, DEFAULT_SURVEY_STYLE);
    expect(prims.filter((p) => p.kind === 'point')).toHaveLength(1);
    expect(prims.filter((p) => p.kind === 'line')).toHaveLength(0);
  });

  it('with hover -> preview line + preview marker + start marker', () => {
    const prims = draftPrimitives({ start: P(0, 0), hover: P(5, 5) }, DEFAULT_SURVEY_STYLE);
    expect(prims.filter((p) => p.kind === 'line')).toHaveLength(1);
    expect(prims.filter((p) => p.kind === 'point')).toHaveLength(2);
  });
});

describe('currentMeasurement (FR-14 readout)', () => {
  it('returns null when there is nothing to measure (教訓 5.18)', () => {
    expect(currentMeasurement(initialSurveyState(), GEO)).toBeNull();
    const drafting = clickPoint(enableSurveyMode(initialSurveyState()), P(0, 0));
    // start placed but hover === start initially -> still measurable (0 distance)
    expect(currentMeasurement(drafting, GEO)).not.toBeNull();
  });

  it('measures the draft (start<->hover) while drafting', () => {
    let s = enableSurveyMode(initialSurveyState());
    s = clickPoint(s, P(0, 0));
    s = updateHover(s, P(10, 0));
    const m = currentMeasurement(s, GEO);
    expect(m).not.toBeNull();
    expect(m?.greatCircleKm).toBeCloseTo(greatCircleDistanceKm(P(0, 0), P(10, 0), GEO), 6);
  });

  it('measures the last confirmed line when idle', () => {
    const s = withTwoConfirmed();
    const m = currentMeasurement(s, GEO);
    expect(m?.startDisplay).toEqual(formatCoordinate(P(-30, -5)));
    expect(s.lines.at(-1)?.start).toEqual(P(-30, -5));
    expect(m?.endDisplay).toEqual(formatCoordinate(P(40, 15)));
    expect(s.lines.at(-1)?.end).toEqual(P(40, 15));
  });

  it('re-derives distance from the supplied geoParams (教訓 5.3, no stale cache)', () => {
    const s = withTwoConfirmed();
    const small = currentMeasurement(s, createGeoParams(40075, 0));
    const big = currentMeasurement(s, createGeoParams(80150, 0));
    expect(big?.greatCircleKm).toBeCloseTo((small?.greatCircleKm ?? 0) * 2, 3);
  });
});

describe('currentMeasurement lat/lon dual-format display (AC-4 / FR-16 表示経路)', () => {
  it('exposes BOTH 度分秒 and 十進 forms for start AND end (formatCoordinate consumed)', () => {
    let s = enableSurveyMode(initialSurveyState());
    s = clickPoint(s, P(139.7671 + 360, 35.6812)); // Tokyo-ish。右へ 1 周ぶん送った画面で押した形
    s = updateHover(s, P(-0.1276, 51.5072)); // London-ish
    const m = currentMeasurement(s, GEO);
    expect(m).not.toBeNull();
    if (m === null) return;
    // 押した経度はそのまま持ち、文字だけを折りたたむ。
    expect(s.draft?.start.lon).toBeCloseTo(499.7671, 9);
    // The display contract carries all four strings per endpoint (both forms).
    expect(m.startDisplay.latDms).toBe(formatLatDms(35.6812));
    expect(m.startDisplay.lonDms).toBe(formatLonDms(139.7671));
    expect(m.startDisplay.latDecimal).toBe(formatLatDecimal(35.6812));
    expect(m.startDisplay.lonDecimal).toBe(formatLonDecimal(139.7671));
    expect(m.endDisplay.latDms).toBe(formatLatDms(51.5072));
    expect(m.endDisplay.lonDms).toBe(formatLonDms(-0.1276));
    expect(m.endDisplay.latDecimal).toBe(formatLatDecimal(51.5072));
    expect(m.endDisplay.lonDecimal).toBe(formatLonDecimal(-0.1276));
  });
});

describe('B143: 極より外を押して ±90 度へ寄せた端でも、線・距離・座標が壊れない', () => {
  /** 描く線の座標と、読み取りの数がどれも有限か。 */
  function expectFinite(s: ReturnType<typeof enableSurveyMode>): ReturnType<typeof currentMeasurement> {
    const json = JSON.stringify(buildSurveyPrimitives(s));
    expect(json).not.toContain('null');
    expect(buildSurveyPrimitives(s).length).toBeGreaterThan(0);
    const m = currentMeasurement(s, GEO);
    expect(m).not.toBeNull();
    expect(Number.isFinite(m!.equirectangularKm)).toBe(true);
    expect(Number.isFinite(m!.greatCircleKm)).toBe(true);
    return m;
  }

  it('片方の端だけが極（北極より上を押した）', () => {
    let s = enableSurveyMode(initialSurveyState());
    s = clickPoint(s, P(30, 104));
    s = clickPoint(s, P(-40, 10));
    const m = expectFinite(s);
    expect(m!.startDisplay).toEqual(formatCoordinate(P(30, 90)));
    expect(s.lines.at(-1)?.start).toEqual(P(30, 90));
    expect(m!.startDisplay.latDecimal).toBe(formatLatDecimal(90));
    // 北極から北緯 10 度までの大円の距離は、経度に依らず子午線に沿った 80 度ぶん。
    expect(m!.greatCircleKm).toBeCloseTo(greatCircleDistanceKm(P(0, 90), P(0, 10), GEO), 6);
  });

  it('両方の端が同じ極（経度だけが違う）: 地球の上では同じ点なので、大円の距離は 0', () => {
    let s = enableSurveyMode(initialSurveyState());
    s = clickPoint(s, P(-120, -95));
    s = clickPoint(s, P(60, -130));
    const m = expectFinite(s);
    expect(m!.startDisplay).toEqual(formatCoordinate(P(-120, -90)));
    expect(s.lines.at(-1)?.start).toEqual(P(-120, -90));
    expect(m!.endDisplay).toEqual(formatCoordinate(P(60, -90)));
    expect(s.lines.at(-1)?.end).toEqual(P(60, -90));
    expect(m!.greatCircleKm).toBeCloseTo(0, 6);
  });

  it('北極から南極（ちょうど反対側の 2 点）', () => {
    let s = enableSurveyMode(initialSurveyState());
    s = clickPoint(s, P(10, 120));
    s = clickPoint(s, P(10, -120));
    const m = expectFinite(s);
    expect(m!.startDisplay).toEqual(formatCoordinate(P(10, 90)));
    expect(s.lines.at(-1)?.start).toEqual(P(10, 90));
    expect(m!.endDisplay).toEqual(formatCoordinate(P(10, -90)));
    expect(s.lines.at(-1)?.end).toEqual(P(10, -90));
    // 扁平率 0 の赤道長 40,075 km では、極から極は半周の 20,037.5 km。
    expect(m!.greatCircleKm).toBeCloseTo(40075 / 2, 0);
  });

  it('下書きの線の先（カーソル）が極より外にあっても同じ', () => {
    let s = enableSurveyMode(initialSurveyState());
    s = clickPoint(s, P(0, 0));
    s = updateHover(s, P(50, 200));
    const m = expectFinite(s);
    expect(m!.endDisplay).toEqual(formatCoordinate(P(50, 90)));
    expect(s.draft?.hover).toEqual(P(50, 90));
  });
});
