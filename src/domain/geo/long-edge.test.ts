// 集合演算が消した点の挿し直しと、長い辺の刻み。

import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import type { GeoMultiPolygon } from '../geometry/types';

import {
  closingEdgeCirclesWorld,
  countLongEdgesInMultiPolygon,
  longEdgeStartIndexes,
  restoreDroppedPoints,
  restoreDroppedPointsAcross,
  ringCirclesWorld,
  subdivideLongEdges,
  keepsLongitudeFrame,
} from './long-edge';

const c = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);
const SQ: WorldCoordinate[] = [c(0, 0), c(10, 0), c(10, 10), c(0, 10)];

describe('restoreDroppedPoints', () => {
  it('辺の上の点を、辺の順の位置へ挿す', () => {
    const out = restoreDroppedPoints([[SQ]], [c(7, 0), c(3, 0)]);
    expect(out[0]![0]!.map((q) => [q.lon, q.lat])).toEqual([
      [0, 0],
      [3, 0],
      [7, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
  });

  it('sameTurn なら、+180 度と -180 度の辺の途中の点を、両方とも戻す', () => {
    const corners: WorldCoordinate[] = [c(-180, -80), c(-60, -80), c(60, -80), c(180, -80), c(180, -60), c(60, -60), c(-60, -60), c(-180, -60)];
    const middles = [c(180, -72), c(-180, -72)];
    const restored = (options?: { sameTurn: boolean }) => restoreDroppedPoints([[corners]], middles, options)[0]![0]!
      .filter((q) => q.lat === -72).map((q) => q.lon).sort((a, b) => a - b);
    expect(restored({ sameTurn: true })).toEqual([-180, 180]);
    expect(restored()).toHaveLength(1);
  });

  it('別の輪に残っている点も、その点を通る輪へ挿す（点の有無は輪ごと）', () => {
    // A の南の辺の上に P(5,0)。P は B の頂点として残っている。
    const a = SQ;
    const b = [c(5, 0), c(4, -2), c(6, -2)];
    const out = restoreDroppedPoints([[a], [b]], [c(5, 0)]);
    expect(out[0]![0]!.some((q) => q.lon === 5 && q.lat === 0)).toBe(true);
    expect(out[0]![0]).toHaveLength(5);
    // B はもともと持っているので増えない。
    expect(out[1]![0]).toHaveLength(3);
  });

  it('同じ輪が別の位置に持っている点は、もう 1 度挿さない（1 つの輪が同じ点を 2 度引かない）', () => {
    // 外周が自分に接する形。(5,0) は頂点で、別の辺 (3,0)→(7,0) の上にも乗る。
    const pinched = [c(0, 0), c(3, 0), c(7, 0), c(10, 0), c(10, 10), c(5, 0), c(0, 10)];
    expect(restoreDroppedPoints([[pinched]], [c(5, 0)])[0]![0]).toBe(pinched);
  });

  it('同じ座標の候補を 2 度挿さない（+180 と -180 も同じ点）', () => {
    const ring = [c(170, 0), c(190, 0), c(190, 10), c(170, 10)];
    const out = restoreDroppedPoints([[ring]], [c(180, 0), c(-180, 0)]);
    expect(out[0]![0]).toHaveLength(5);
    expect(out[0]![0]![1]).toEqual(c(180, 0));
  });

  it('結果の枠の周へ置く（保存の -170 は枠の 190）', () => {
    const ring = [c(170, 0), c(200, 0), c(200, 10), c(170, 10)];
    const out = restoreDroppedPoints([[ring]], [c(-170, 0)]);
    expect(out[0]![0]![1]).toEqual(c(190, 0));
  });

  it('外積がちょうど 0 の点だけ挿す: 1 格子ずれた点は挿さない', () => {
    const ring = [c(0, 0), c(10, 0), c(10, 10), c(0, 10)];
    expect(restoreDroppedPoints([[ring]], [c(5, 0.0000001)])[0]![0]).toBe(ring);
  });

  it('斜めの長い辺でも、外積は整数の厳密な値で見る（浮動小数点の積では 0 に丸まる）', () => {
    // 辺 (−170, −80) から東へ約 340 度、北へ約 160 度。
    const a = c(-170, -80);
    const b = c(170.0000001, 79.9999999);
    const ring = [a, b, c(170, 85), c(-170, 85)];
    // 辺から 1 格子未満の位置にある点（外積が 1）。積が 2.7e18 まで大きくなるので、倍精度では外積が
    // 0 に見える。
    const nearly = c(-61.1999999, -28.8);
    const dx = 3400000001;
    const dy = 1599999999;
    const px = Math.round(nearly.lon * 1e7) + 1700000000;
    const py = Math.round(nearly.lat * 1e7) + 800000000;
    expect(BigInt(dx) * BigInt(py) - BigInt(dy) * BigInt(px)).toBe(1n); // 手計算の前提。
    expect(dx * py - dy * px).toBe(0); // 手計算の前提: 倍精度では 0 に丸まる。
    expect(restoreDroppedPoints([[ring]], [nearly])[0]![0]).toBe(ring);
  });

  it('許容値を渡すと、辺からその幅以内の点も戻す。端の近くは戻さない（B277）', () => {
    // 切り口の丸めで辺がずれた形: 元の頂点 (5, 0.0000002) は南の辺から 2 目盛り離れている。
    const ring = [c(0, 0), c(10, 0), c(10, 10), c(0, 10)];
    const out = restoreDroppedPoints([[ring]], [c(5, 0.0000002)], { toleranceCells: 2 });
    expect(out[0]![0]!.map((q) => [q.lon, q.lat])).toEqual([
      [0, 0],
      [5, 0.0000002],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    // 3 目盛り離れれば戻さない。端から 2 目盛り以内の点も、短い辺を再び作らないため戻さない。
    expect(restoreDroppedPoints([[ring]], [c(5, 0.0000003)], { toleranceCells: 2 })[0]![0]).toBe(ring);
    expect(restoreDroppedPoints([[ring]], [c(0.0000001, 0.0000001)], { toleranceCells: 2 })[0]![0]).toBe(ring);
    // 許容値を渡さなければ従来どおり、ちょうど乗る点だけ。
    expect(restoreDroppedPoints([[ring]], [c(5, 0.0000002)])[0]![0]).toBe(ring);
  });

  it('挿す点が無ければ入力をそのまま返す', () => {
    const mp: GeoMultiPolygon = [[SQ]];
    expect(restoreDroppedPoints(mp, [c(50, 50)])).toBe(mp);
    expect(restoreDroppedPoints(mp, [])).toBe(mp);
  });
});

describe('longEdgeStartIndexes', () => {
  it('格子の上でちょうど 180 度の辺は、度の差が浮動小数で 180 をわずかに下回っても長い辺に数える', () => {
    expect(269.9 - 89.9).toBeLessThan(180);
    expect(longEdgeStartIndexes([c(89.9, 5), c(269.9, 8)], false)).toEqual([0]);
    // 1 目盛り短ければ数えない。
    expect(longEdgeStartIndexes([c(89.9, 5), c(269.8999999, 8)], false)).toEqual([]);
  });
});

describe('restoreDroppedPointsAcross', () => {
  it('長い辺が無い結果にも、全部の結果へ消えた点を戻す（B279・B280）', () => {
    const left: GeoMultiPolygon = [[[c(0, 0), c(10, 0), c(10, 10), c(0, 10)]]];
    const right: GeoMultiPolygon = [[[c(10, 0), c(20, 0), c(20, 10), c(10, 10)]]];
    const [l, r] = restoreDroppedPointsAcross([left, right], [c(5, 10), c(15, 0)]);
    expect(l![0]![0]!.map((q) => [q.lon, q.lat])).toEqual([[0, 0], [10, 0], [10, 10], [5, 10], [0, 10]]);
    expect(r![0]![0]!.map((q) => [q.lon, q.lat])).toEqual([[10, 0], [15, 0], [20, 0], [20, 10], [10, 10]]);
  });

  it('どの結果にも無い候補だけに絞れる（B277: 片のどれかに残る元の頂点は戻さない）', () => {
    const left: GeoMultiPolygon = [[[c(0, 0), c(10, 0), c(10, 10), c(0, 10)]]];
    // (10, 5) は左の東の辺・右の西の辺の上にあるが、右の頂点として残っている形を
    // テストデータにする。
    const rightWith = [[[c(10, 0), c(20, 0), c(20, 10), c(10, 10), c(10, 5)]]] as GeoMultiPolygon;
    const [l] = restoreDroppedPointsAcross([left, rightWith], [c(10, 5), c(5, 0.0000002)], {
      toleranceCells: 2,
      onlyCandidatesMissingFromAllResults: true,
    });
    // (10, 5) は右に残っているので左へも戻さない。(5, 2目盛り) はどこにも無いので戻す。
    expect(l![0]![0]!.some((q) => q.lon === 10 && q.lat === 5)).toBe(false);
    expect(l![0]![0]!.some((q) => q.lon === 5)).toBe(true);
  });
});

describe('subdivideLongEdges', () => {
  it('長い辺だけを 90 度以下に刻み、形を変えない', () => {
    const ring = [c(0, 0), c(240, 0), c(240, 10), c(0, 10)];
    const out = subdivideLongEdges([[ring]]);
    expect(countLongEdgesInMultiPolygon(out)).toBe(0);
    expect(out[0]![0]!.filter((q) => q.lat === 0).map((q) => q.lon)).toEqual([0, 80, 160, 240]);
    expect(out[0]![0]!.filter((q) => q.lat === 10).map((q) => q.lon)).toEqual([240, 160, 80, 0]);
  });
});

// B660: 世界を一周する形（FR-07）。作成中の形は閉じる辺で、保存されている輪は短いほうでつないだ経度のずれで見分ける。
describe('closingEdgeCirclesWorld / ringCirclesWorld（B660）', () => {
  const at = (points: readonly (readonly [number, number])[]) => points.map(([lon, lat]) => createCoordinate(lon, lat));

  it('作成中の形: 閉じる辺が 180 度を超えるときだけ、世界を一周すると答える', () => {
    expect(closingEdgeCirclesWorld(at([[-150, -70], [-90, -65], [-30, -72], [30, -68], [90, -75], [150, -66]]))).toBe(true);
    expect(closingEdgeCirclesWorld(at([[0, 0], [90, 5], [180.0000001, 10]]))).toBe(true);
    expect(closingEdgeCirclesWorld(at([[0, 0], [90, 5], [180, 10]]))).toBe(false);
    expect(closingEdgeCirclesWorld(at([[170, -70], [190, -70], [190, -80], [170, -80]]))).toBe(false);
    expect(closingEdgeCirclesWorld(at([[0, 0], [200, 0]]))).toBe(false);
  });

  it.each([
    ['南極を囲む輪', [[-150, -70], [-90, -65], [-30, -72], [30, -68], [90, -75], [150, -66]]],
    ['西回りの輪', [[150, -70], [90, -70], [30, -70], [-30, -70], [-90, -70], [-150, -70]]],
    ['北極を囲む 3 点の輪', [[-120, 70], [0, 72], [120, 70]]],
    ['下端の行に途中の点が無い輪', [[-180, -70], [-90, -70], [0, -70], [90, -70], [179.99999, -70], [179.99999, -90], [-180, -90]]],
  ] as const)('保存されている輪: %s は世界を一周する', (_name, points) => {
    expect(ringCirclesWorld(at(points))).toBe(true);
  });

  it.each([
    ['日付変更線をまたぐ四角', [[170, -70], [-170, -70], [-170, -80], [170, -80]]],
    ['地図の下端まで下ろした面', [[-180, -70], [-90, -70], [0, -70], [90, -70], [179.99999, -70], [179.99999, -90], [90, -90], [0, -90], [-90, -90], [-180, -90]]],
    ['両端が経度 -180 と +180 の面', [[-180, -70], [-90, -70], [0, -70], [90, -70], [180, -70], [180, -90], [90, -90], [0, -90], [-90, -90], [-180, -90]]],
    ['同じ面の、+180 を -180 に畳んだ記録', [[-180, -70], [-90, -70], [0, -70], [90, -70], [-180, -70], [-180, -90], [90, -90], [0, -90], [-90, -90], [-180, -90]]],
    ['ちょうど 180 度の辺を 1 本持つ三角', [[-90, 0], [0, 10], [90, 0]]],
    ['ちょうど 180 度の辺を 2 本持つ四角', [[0, 0], [180, 0], [180, 10], [0, 10]]],
    ['ちょうど 180 度の辺を 2 本持つ四角（畳んだ記録）', [[0, 0], [-180, 0], [-180, 10], [0, 10]]],
    ['頂点が 2 つの列', [[0, 0], [200, 0]]],
  ] as const)('保存されている輪: %s は世界を一周しない', (_name, points) => {
    expect(ringCirclesWorld(at(points))).toBe(false);
  });
});

describe('keepsLongitudeFrame', () => {
  // 東西の端まで届く帯。a〜e が北の辺、f〜j が南の辺で、a と e、f と j は同じ場所にある。
  const band = {
    ids: [...'abcdefghij'],
    coordinates: ([[-180, -70], [-90, -70], [0, -70], [90, -70], [-180, -70], [-180, -90], [90, -90], [0, -90], [-90, -90], [-180, -90]] as const)
      .map(([lon, lat]) => createCoordinate(lon, lat)),
  };
  const pick = (ids: string) => ({ ids: [...ids], coordinates: [...ids].map((id) => band.coordinates[band.ids.indexOf(id)] ?? createCoordinate(170, -75)) });

  it.each([
    ['始点だけを替えた輪', 'fghijabcde', true],
    ['帯の途中を削った輪', 'bcdghi', true],
    ['切れ目をまたいでつないだ輪', 'dexbig', false],
    ['残った頂点が 1 つの輪', 'bxyz', false],
    ['残った頂点が無い輪', 'xyz', false],
  ])('%s', (_name, ids, expected) => {
    expect(keepsLongitudeFrame(band, pick(ids))).toBe(expected);
  });

  it('動かして番号の替わった頂点は、前の番号と動かした経度の量で突き合わせる', () => {
    const renamed = (movedLonDeg: number, ids: string) => ({
      ids: [...ids].map((id) => `${id}2`),
      coordinates: pick(ids).coordinates.map(({ lon, lat }) => createCoordinate(((lon + movedLonDeg + 540) % 360) - 180, lat)),
    });
    const previousIdOf = new Map(band.ids.map((id) => [`${id}2`, id]));
    expect(keepsLongitudeFrame(band, renamed(0, 'abcdefghij'))).toBe(false);
    for (const movedLonDeg of [0, 100, 180, 200, -200]) {
      expect(keepsLongitudeFrame(band, renamed(movedLonDeg, 'abcdefghij'), { previousIdOf, movedLonDeg })).toBe(true);
      expect(keepsLongitudeFrame(band, renamed(movedLonDeg, 'dexbig'), { previousIdOf, movedLonDeg })).toBe(false);
    }
  });

  it.each([
    ['動かした点が、残った点に対して半周より多く東へ離れた輪', 0, 200, false],
    ['動かした点が、残った点の西から東へ移った輪', -100, 200, true],
  ])('動かした量を引いて比べる: %s', (_name, lon, movedLonDeg, expected) => {
    const run = (q: string, west: number) => ({
      ids: ['p', q, 'r'],
      coordinates: [createCoordinate(0, 0), createCoordinate(((west + 540) % 360) - 180, 0), createCoordinate(0, 10)],
    });
    const hints = { previousIdOf: new Map([['q2', 'q']]), movedLonDeg };
    expect(keepsLongitudeFrame(run('q', lon + (expected ? 0 : 100)), run('q2', lon + (expected ? 0 : 100) + movedLonDeg), hints)).toBe(expected);
  });

  it('吸着して番号の替わった頂点は、離した座標にあるときだけ、掴んだ頂点として突き合わせる', () => {
    // 切れ目の西の端の a を掴んで t に吸着させ、東の端の側（d・e）とつないだ輪。
    const after = { ids: ['d', 'e', 'x', 't'], coordinates: pick('dexa').coordinates };
    const landing = after.coordinates[3]!;
    expect(keepsLongitudeFrame(band, after)).toBe(true);
    expect(keepsLongitudeFrame(band, after, { snapped: { id: 't', previousId: 'a', landing } })).toBe(false);
    expect(keepsLongitudeFrame(band, after, { snapped: { id: 't', previousId: 'a', landing: createCoordinate(landing.lon, -60) } })).toBe(true);
  });

  it('吸着先の面では、掴んだ頂点の前の番号が輪に無いので、吸着先の頂点を元の番号のまま突き合わせる', () => {
    const after = pick('abxyz');
    const snapped = { id: 'a', previousId: 'q', landing: after.coordinates[0]! };
    expect(keepsLongitudeFrame(band, after, { snapped, movedLonDeg: 200 })).toBe(true);
  });

  it('吸着した頂点も、動かした経度の量を引いて突き合わせる', () => {
    const at = (lon: number, lat: number) => createCoordinate(((lon + 540) % 360) - 180, lat);
    const before = { ids: ['a', 'b', 'c'], coordinates: [at(-100, 0), at(-90, 0), at(-90, 10)] };
    const after = { ids: ['t', 'b2', 'c2'], coordinates: [at(100, 0), at(110, 0), at(110, 10)] };
    const previousIdOf = new Map([['b2', 'b'], ['c2', 'c']]);
    const snapped = { id: 't', previousId: 'a', landing: after.coordinates[0]! };
    expect(keepsLongitudeFrame(before, after, { previousIdOf, snapped, movedLonDeg: 200 })).toBe(true);
  });
});
