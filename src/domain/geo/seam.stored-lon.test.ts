// 連続の経度へ揃えた輪の各値は「保存された経度＋360 の整数倍」そのものである（計算の誤差を足さない）。
//
// 揃える計算が経度を「前の値＋最短の差」で積み上げていたころは、継ぎ目をまたがない輪でも末尾の桁がずれた
// （練習の地図のチェコの 34 頂点のうち 32 個。15.253416 が 15.253415999999838 になった）。揃えた形を厳密な
// `pointInPolygon` に掛ける FR-29 の判定が、吸着した頂点（保存された座標そのもの）を境界の上と認めず、
// 隣の境をなぞる 2 点目以降を「内側です」と断った（`src/ui/add/snap-trace-border.test.tsx`）。
// 揃える前と後で同じ点が同じ値になっていれば、厳密な述語へ計算で作った点を渡すことにならない（教訓 5.45）。

import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { unwrapClosedLonSequence, unwrapLonSequence } from './longitude';
import { alignMultiPolygon, unwrapRing, unwrapRingClosed } from './seam';

/** 練習の地図のチェコの輪の経度（Natural Earth 1:110m。6 桁の小数）。 */
const CZECH_LONS = [
  15.016996, 15.490972, 16.238627, 16.176253, 16.719476, 16.868769, 17.554567, 17.649445, 18.392914,
  18.853144, 18.554971, 18.399994, 18.170498, 18.104973, 17.913512, 17.886485, 17.545007, 17.101985,
  16.960288, 16.499283, 16.029647, 15.253416, 14.901447, 14.338898, 13.595946, 13.031329, 12.521024,
  12.415191, 12.240111, 12.966837, 13.338132, 14.056228, 14.307013, 14.570718,
];

/** 日付変更線をまたぐ輪の経度。 */
const SEAM_LONS = [179.123457, -179.654321, -178.987654, -179.456789, 178.765432, 179.321987];

const ring = (lons: readonly number[]): WorldCoordinate[] =>
  lons.map((lon, i) => createCoordinate(lon, 10 + i * 0.123457));

/** 各値が「元の経度＋360 の整数倍」をそのまま計算した値か。ずれている位置を返す。 */
function offTurns(out: readonly number[], lons: readonly number[]): number[] {
  return out.flatMap((v, i) => {
    const lon = lons[i]!;
    return v === lon + Math.round((v - lon) / 360) * 360 ? [] : [i];
  });
}

describe('継ぎ目をまたがない輪は、揃えても経度が 1 ビットも変わらない', () => {
  it('unwrapLonSequence・unwrapClosedLonSequence', () => {
    expect(unwrapLonSequence(CZECH_LONS)).toEqual(CZECH_LONS);
    expect(unwrapClosedLonSequence(CZECH_LONS)).toEqual(CZECH_LONS);
  });

  it('unwrapRing・unwrapRingClosed・alignMultiPolygon', () => {
    const r = ring(CZECH_LONS);
    expect(unwrapRing(r)).toEqual(r);
    expect(unwrapRingClosed(r)).toEqual(r);
    expect(alignMultiPolygon([[r]])).toEqual([[r]]);
  });
});

describe('継ぎ目をまたぐ輪は、各値が「元の経度＋360 の整数倍」', () => {
  it('unwrapLonSequence・unwrapClosedLonSequence', () => {
    expect(offTurns(unwrapLonSequence(SEAM_LONS), SEAM_LONS)).toEqual([]);
    expect(offTurns(unwrapClosedLonSequence(SEAM_LONS), SEAM_LONS)).toEqual([]);
  });

  it('alignMultiPolygon（どちらの周へ寄せても）', () => {
    const r = ring(SEAM_LONS);
    for (const ref of [180, -180, 0, 540]) {
      const out = alignMultiPolygon([[r]], ref)[0]![0]!.map((c) => c.lon);
      expect(offTurns(out, SEAM_LONS)).toEqual([]);
    }
  });
});
