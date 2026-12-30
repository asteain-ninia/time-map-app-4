import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import {
  POINT_LOCATION,
  SEGMENT_RELATION,
  orientationSign,
  pointInPolygon,
  ringHasNoArea,
  ringHasZeroLengthEdge,
  ringSelfIntersects,
  ringZeroLengthEdgeCount,
  segmentRelation,
  segmentsIntersect,
} from './predicates';
import type { GeoPolygon, GeoRing } from './types';

const c = createCoordinate;
const ring = (points: readonly (readonly [number, number])[]): GeoRing =>
  points.map(([lon, lat]) => c(lon, lat));

// 変異検査（2026-12-27）で、既存の検査では落ちなかった変異を落とすための検査。
describe('predicates mutation gaps', () => {
  it('a one-vertex ring reports its vertex as boundary', () => {
    expect(pointInPolygon(c(1, 1), [[c(1, 1)]])).toBe(POINT_LOCATION.Boundary);
    expect(pointInPolygon(c(2, 1), [[c(1, 1)]])).toBe(POINT_LOCATION.Outside);
    expect(pointInPolygon(c(1, 1), [[]])).toBe(POINT_LOCATION.Outside);
  });

  it('every hole is examined, not every other hole', () => {
    const polygon: GeoPolygon = [
      ring([[0, 0], [20, 0], [20, 20], [0, 20]]),
      ring([[2, 2], [6, 2], [6, 6], [2, 6]]),
      ring([[12, 12], [16, 12], [16, 16], [12, 16]]),
    ];
    expect(pointInPolygon(c(14, 14), polygon)).toBe(POINT_LOCATION.Outside);
    expect(pointInPolygon(c(4, 4), polygon)).toBe(POINT_LOCATION.Outside);
    expect(pointInPolygon(c(10, 10), polygon)).toBe(POINT_LOCATION.Inside);
  });

  it('pointInPolygon distinguishes interior, boundary and exterior', () => {
    const polygon: GeoPolygon = [ring([[0, 0], [10, 0], [10, 10], [0, 10]])];
    expect(pointInPolygon(c(5, 5), polygon)).toBe(POINT_LOCATION.Inside);
    expect(pointInPolygon(c(0, 5), polygon)).toBe(POINT_LOCATION.Boundary);
    expect(pointInPolygon(c(15, 5), polygon)).toBe(POINT_LOCATION.Outside);
  });

  it('subnormal coordinates keep their exact scale in the orientation sign', () => {
    // 行列式は 2^-600 * (2^-470 ± 2^-522) - 2^-1070 で、符号は ±2^-1122 の分だけ決まる。
    // 非正規化数の位取りが 2 倍・半分になると符号が反転する。
    const a = c(1, 2 ** -600);
    const origin = c(0, 0);
    expect(orientationSign(a, c(2 ** -470 + 2 ** -522, 2 ** -1070), origin)).toBe(1);
    expect(orientationSign(a, c(2 ** -470 - 2 ** -522, 2 ** -1070), origin)).toBe(-1);
  });

  it('a single tiny coordinate still routes to exact orientation', () => {
    // s はしきい値ちょうどで極小ではなく、u はその ulp、t だけが極小。
    // t=0 なら共線で、真の行列式は ±t*u = ±2^-1402。orient2d は
    // 展開の項が非正規化数の下限を下回って 0 に潰れるため、極小の座標が
    // 1か所だけでも厳密計算へ回す必要がある（|| を && に変える変異が落ちる）。
    const s = 2 ** -350;
    const u = 2 ** -402;
    const t = 2 ** -1000;
    expect(orientationSign(c(t, 0), c(s + u, s + u), c(s, s))).toBe(-1);
    expect(orientationSign(c(0, t), c(s + u, s + u), c(s, s))).toBe(1);
    expect(orientationSign(c(s, s), c(t, 0), c(s + u, s + u))).toBe(-1);
    expect(orientationSign(c(s, s), c(0, t), c(s + u, s + u))).toBe(1);
    expect(orientationSign(c(s + u, s + u), c(s, s), c(t, 0))).toBe(-1);
    expect(orientationSign(c(s + u, s + u), c(s, s), c(0, t))).toBe(1);
  });

  it('a crossing exactly on a half cell rounds toward positive infinity', () => {
    // 交点は (-1/256, 1/256) 度 = (-39062.5, 39062.5) 目盛り。
    const result = segmentsIntersect(
      c(-1 / 128, 0),
      c(0, 1 / 128),
      c(-1 / 128, 1 / 128),
      c(0, 0),
    );
    expect(result).toEqual({
      relation: SEGMENT_RELATION.Proper,
      point: c(-0.0039062, 0.0039063),
    });
  });

  it('segments meeting only at a shared endpoint are not collinear', () => {
    expect(segmentRelation(c(0, 0), c(2, 2), c(0, 0), c(4, 0)).relation).toBe(
      SEGMENT_RELATION.Endpoint,
    );
  });

  it('collinear vertical segments overlapping in a run are collinear', () => {
    expect(segmentRelation(c(100, 0), c(100, 4), c(100, 2), c(100, 6)).relation).toBe(
      SEGMENT_RELATION.Collinear,
    );
    expect(segmentRelation(c(100, -2), c(100, 2), c(100, 0), c(100, 4)).relation).toBe(
      SEGMENT_RELATION.Collinear,
    );
  });

  it('self-crossing is found even when edge boxes only touch', () => {
    expect(ringSelfIntersects(ring([[0, 0], [1, 0], [1, 3], [2, 1], [4, 0]]))).toBe(true);
    expect(
      ringSelfIntersects(ring([[3, 3], [0, 4], [3, 4], [3, 2], [0, 3], [1, 3]])),
    ).toBe(true);
    expect(
      ringSelfIntersects(ring([[2, 2], [2, 1], [4, 1], [4, 3], [1, 1], [3, 4]])),
    ).toBe(true);
  });

  it('rings with fewer than three vertices do not self-intersect', () => {
    expect(ringSelfIntersects(ring([[0, 0], [2, 0]]))).toBe(false);
    expect(ringSelfIntersects(ring([[0, 0], [4, 0], [2, 3]]))).toBe(false);
    expect(ringSelfIntersects(ring([[0, 0]]))).toBe(false);
  });

  it('saved on-grid coordinates decide collinearity after snapping the measured ring', () => {
    const saved = ring([[0, 0], [0.1, 0.3], [0.3, 0.9]]);
    const measured = ring([[0, 0], [0.1, 0.30000001], [0.3, 0.9]]);
    expect(ringHasNoArea(saved, measured)).toBe(true);
  });

  it('zero-length edges are counted in two-vertex rings, not in one-vertex rings', () => {
    expect(ringZeroLengthEdgeCount(ring([[1, 1], [1, 1]]))).toBe(2);
    expect(ringHasZeroLengthEdge(ring([[1, 1], [1, 1]]))).toBe(true);
    expect(ringZeroLengthEdgeCount(ring([[1, 1]]))).toBe(0);
    expect(ringZeroLengthEdgeCount([])).toBe(0);
  });
});
