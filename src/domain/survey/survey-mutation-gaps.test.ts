// M23: survey の比べ方・論理の変異検査で生き残った、動きが変わる境目の固定。
// - 赤道（緯度0）は北緯（度分秒でも十進と同じ取り決め）。
// - 当たり判定の許容値0でも、線の真上は当たる。

import { describe, expect, it } from 'vitest';

import { formatLatDms } from './coords-format';
import { surveyLinesAt } from './survey-hit-test';
import type { SurveyLine } from './survey-state';

describe('survey 変異検査の穴', () => {
  it('緯度0ちょうどは北緯と書く', () => {
    expect(formatLatDms(0)).toBe('北緯 0°0′0.00″');
  });

  it('許容値0でも線の真上は当たる', () => {
    const line: SurveyLine = {
      id: 1,
      start: { lon: 0, lat: 0 },
      end: { lon: 20, lat: 0 },
    };
    const hits = surveyLinesAt([line], { lon: 10, lat: 0 }, 4, 0);
    expect(hits).toEqual([{ lineId: 1, distancePx: 0 }]);
  });
});
