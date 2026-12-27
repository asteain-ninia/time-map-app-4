// 右サイドバーと詳細パネルに出す、記録から計算した値（FR-99・B891）。

import { describe, expect, it } from 'vitest';

import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { createGeoParams } from '../../domain/geo/geo-params';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';

import { createDetailValuesReader, featureAreaKm2At, type DetailValuesSource } from './derived-values';

const CAL = getCalendar('gregorian');
const YEAR = timePointYear(1000);

/** 上位領域 agg の下に a がある。 */
function source(): DetailValuesSource {
  const a = leafTile('a', 0, 0, 10, 10, 'agg');
  const series = (id: string, anchor: ReturnType<typeof anchorOf>) => ({
    featureId: fid(id),
    series: { entries: [{ anchor, start: YEAR, end: null }] },
  });
  return {
    domain: {
      histories: [
        series('agg', anchorOf('agg-1000', [aggregate('agg')], [])),
        series('a', anchorOf('a-1000', [a.feature], a.vertices)),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    },
    currentTime: YEAR,
    projectSettings: { equatorLengthKm: 40_000, flattening: 0 },
  };
}

describe('詳細パネルの値（FR-99）', () => {
  it('上位領域の名前・面積・存続期間を、いまの記録から出す', () => {
    const now = source();
    const read = createDetailValuesReader(() => now, CAL);
    const sub = read(fid('a'));
    expect(sub.parentName).toBe('agg-agg');
    expect(sub.areaKm2).toBe(featureAreaKm2At(now.domain, YEAR, fid('a'), createGeoParams(40_000, 0)));
    expect(sub.areaKm2).toBeGreaterThan(0);
    expect(sub.lifetimeLabel).toBe('1000年 → 継続中');
    expect(sub.lengthKm).toBeUndefined();
    // 上位領域は、下位領域の和を測る。最上位なので上位領域は無い。
    const top = read(fid('agg'));
    expect(top.parentName).toBeNull();
    expect(top.areaKm2).toBeCloseTo(sub.areaKm2!, 3);
  });

  it('記録・年・設定が同じ間は前の答えを返し、変わったら計算し直す', () => {
    let now = source();
    const read = createDetailValuesReader(() => now, CAL);
    const first = read(fid('a'));
    expect(read(fid('a'))).toBe(first);
    now = { ...now, projectSettings: { equatorLengthKm: 20_000, flattening: 0 } };
    expect(read(fid('a')).areaKm2).toBeCloseTo(first.areaKm2! / 4, 3);
    now = { ...now, currentTime: timePointYear(900) };
    expect(read(fid('a')).areaKm2).toBeUndefined();
  });
});
