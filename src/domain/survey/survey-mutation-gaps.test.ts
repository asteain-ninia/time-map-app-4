// M23: survey の比べ方・論理の変異検査で生き残った、動きが変わる境目の固定。
// - 赤道（緯度0）は北緯（度分秒でも十進と同じ取り決め）。
// - 大円の分割数を明示したらその数で割り、下限未満の明示は自動の数に戻す。
// - 当たり判定の許容値0でも、線の真上は当たる。

import { describe, expect, it } from 'vitest';

import { formatLatDms } from './coords-format';
import { greatCirclePath, MIN_PATH_SEGMENTS } from './great-circle-path';
import { surveyLinesAt } from './survey-hit-test';
import type { SurveyLine } from './survey-state';

describe('survey 変異検査の穴', () => {
  it('緯度0ちょうどは北緯と書く', () => {
    expect(formatLatDms(0)).toBe('北緯 0°0′0.00″');
  });

  it('大円の分割数を明示したら、その分割数で点を置く', () => {
    const a = { lon: -60, lat: 50 };
    const b = { lon: 60, lat: 50 };
    // 自動なら中心角ぶんの多くの分割になる距離で、下限ちょうどと明示の数を確かめる。
    expect(greatCirclePath(a, b, MIN_PATH_SEGMENTS)).toHaveLength(MIN_PATH_SEGMENTS + 1);
    expect(greatCirclePath(a, b, 4)).toHaveLength(5);
  });

  it('大円の分割数が下限未満なら、自動の分割数に戻す', () => {
    const a = { lon: -60, lat: 50 };
    const b = { lon: 60, lat: 50 };
    const auto = greatCirclePath(a, b);
    expect(auto.length).toBeGreaterThan(2);
    expect(greatCirclePath(a, b, 0)).toHaveLength(auto.length);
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
