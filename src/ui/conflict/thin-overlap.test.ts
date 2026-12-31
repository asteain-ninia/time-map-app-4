// 見えない細さの重なりの測り方・拡大図・飛ばした頂点の見分け方。形は、海岸線の頂点を飛ばして
// 湾を埋めたときに実際に見つかる重なり（飛ばした頂点と両隣の 3 点の三角形）から取る。
import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../../domain/coordinate';
import { createGeoParams } from '../../domain/geo/geo-params';
import type { GeoMultiPolygon } from '../../domain/geometry/types';

import {
  OVERLAP_VISIBILITY,
  THIN_OVERLAP_MAX_PX,
  buildThinFigure,
  overlapVisibility,
  skippedVertices,
  thinOverlapPieces,
  thinOverlapView,
} from './thin-overlap';

type LonLat = readonly [number, number];
const shape = (...rings: readonly LonLat[][]): GeoMultiPolygon => [rings.map((ring) => ring.map(([lon, lat]) => createCoordinate(lon, lat)))];

/** 幅 40 度の形が 220px に収まる小さい地図の倍率（1 度あたりの px）。 */
const ZOOM = 220 / (30 * 1.3);

/** 北へ開いた湾を持つ国。湾の底の海岸に、両隣を結ぶ線から `h` 度だけ北へ出た頂点が 1 つある。 */
const country = (h: number, east = 0): GeoMultiPolygon =>
  shape([[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [15, 10 + h], [10, 10], [10, 30], [0, 30]].map(([x, y]) => [x! + east, y!] as const));
/** 湾を埋める面。海岸の出た頂点を飛ばして、両隣を結ぶ。 */
const bay = (east = 0): GeoMultiPolygon => shape([[10, 10], [20, 10], [20, 30], [10, 30]].map(([x, y]) => [x! + east, y!] as const));
/** 見つかる重なり: 飛ばした頂点と両隣の三角形。 */
const sliver = (h: number, east = 0): GeoMultiPolygon => shape([[10 + east, 10], [20 + east, 10], [15 + east, 10 + h]]);

/** 図のパスに出てくる数。 */
const numbersIn = (path: string): number[] => (path.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);

describe('細い重なりを測る', () => {
  it.each([2e-7, 1e-6, 5e-5, 1e-3])('長さ 10 度・幅 %s 度の重なりは、幅と向きが測れる', (h) => {
    const pieces = thinOverlapPieces(sliver(h), ZOOM);
    expect(pieces).toHaveLength(1);
    const piece = pieces![0]!;
    expect(piece.widthDeg).toBeCloseTo(h, 12);
    expect(piece.lengthDeg).toBeCloseTo(10, 6);
    // 長さの向きは東西、幅の向きは南北。
    expect(Math.abs(piece.along.x)).toBeCloseTo(1, 9);
    expect(Math.abs(piece.across.y)).toBeCloseTo(1, 9);
    expect(piece.center.x).toBeCloseTo(15, 6);
    expect(piece.center.y).toBeCloseTo(10 + h / 2, 12);
  });

  it('斜めの細い重なりは、傾いた向きのまま測る', () => {
    // (0,0)-(10,10) の線から、直角に 1e-5 度だけ離れた点。
    const d = 1e-5 / Math.SQRT2;
    const piece = thinOverlapPieces(shape([[0, 0], [10, 10], [5 - d, 5 + d]]), ZOOM)![0]!;
    expect(piece.widthDeg).toBeCloseTo(1e-5, 11);
    expect(Math.abs(piece.along.x)).toBeCloseTo(Math.SQRT1_2, 6);
    expect(Math.abs(piece.along.y)).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it('見えない細さの上限は、輪郭線の幅の 2 倍（3px）', () => {
    expect(THIN_OVERLAP_MAX_PX).toBe(3);
    expect([0.99, 1, 2.99, 3].map(overlapVisibility)).toEqual([
      OVERLAP_VISIBILITY.Subpixel,
      OVERLAP_VISIBILITY.UnderOutline,
      OVERLAP_VISIBILITY.UnderOutline,
      OVERLAP_VISIBILITY.Visible,
    ]);
  });

  it('小さい地図で輪郭線に隠れない幅がある重なりは、細いとみなさない', () => {
    const visible = (THIN_OVERLAP_MAX_PX / ZOOM) * 1.01;
    expect(thinOverlapPieces(sliver(visible), ZOOM)).toBeNull();
    expect(thinOverlapPieces(sliver(visible * 0.98), ZOOM)).not.toBeNull();
    expect(thinOverlapPieces(shape([[10, 5], [20, 5], [20, 15], [10, 15]]), ZOOM)).toBeNull();
  });

  it('太い片が 1 つでも混じれば、細いとみなさない', () => {
    const mixed: GeoMultiPolygon = [...sliver(1e-5), ...shape([[40, 0], [50, 0], [50, 10], [40, 10]])];
    expect(thinOverlapPieces(mixed, ZOOM)).toBeNull();
  });

  it('重なりが無い・倍率が決まらないときは null', () => {
    expect(thinOverlapPieces([], ZOOM)).toBeNull();
    expect(thinOverlapPieces(sliver(1e-5), 0)).toBeNull();
    expect(thinOverlapPieces(sliver(1e-5), Number.NaN)).toBeNull();
  });
});

describe('頂点を飛ばして結んだ形を見分ける', () => {
  it('湾を埋める面が海岸の頂点を 1 つ飛ばした形は、飛ばした側と頂点が分かる', () => {
    const found = skippedVertices(sliver(5e-5), country(5e-5), bay());
    expect(found?.by).toBe('b');
    expect(found?.vertices.map((p) => [p.lon, p.lat])).toEqual([[15, 10.00005]]);
    // 2 件の順が逆でも同じ。
    expect(skippedVertices(sliver(5e-5), bay(), country(5e-5))?.by).toBe('a');
  });

  it('続けて 2 つ飛ばした形も分かる', () => {
    const coast = shape([[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [17, 10.00002], [13, 10.00003], [10, 10], [10, 30], [0, 30]]);
    const overlap = shape([[10, 10], [20, 10], [17, 10.00002], [13, 10.00003]]);
    const found = skippedVertices(overlap, coast, bay());
    expect(found?.by).toBe('b');
    expect(found?.vertices).toHaveLength(2);
  });

  it('経度が 360 度ずれて渡った形でも分かる', () => {
    expect(skippedVertices(sliver(5e-5, 360), country(5e-5), bay())?.by).toBe('b');
  });

  it('辺が交わってできた角のある重なりは、飛ばした形とみなさない', () => {
    // 海岸の辺を斜めに横切る面。重なりの角のうち 2 つは交点で、どちらの面の頂点でもない。
    const crossing = shape([[12, 9.99999], [18, 9.99999], [18, 30], [12, 30]]);
    const overlap = shape([[12, 9.99999], [18, 9.99999], [18, 10], [12, 10]]);
    expect(skippedVertices(overlap, country(0), crossing)).toBeNull();
  });

  it('両端を結ぶ辺が相手に無ければ、飛ばした形とみなさない', () => {
    // 両隣の頂点は使っているが、間にもう 1 点を置いている（飛ばしたのではなく、別の所を通っている）。
    const detour = shape([[10, 10], [15, 10.00002], [20, 10], [20, 30], [10, 30]]);
    const overlap = shape([[10, 10], [15, 10.00002], [20, 10], [15, 10.00005]]);
    expect(skippedVertices(overlap, country(5e-5), detour)).toBeNull();
  });

  it('穴のある片・片ごとに飛ばした側が違う重なりは、見分けない', () => {
    const withHole: GeoMultiPolygon = [[sliver(5e-5)[0]![0]!, sliver(5e-5)[0]![0]!]];
    expect(skippedVertices(withHole, country(5e-5), bay())).toBeNull();
    // 東へ 40 度離れた所では、2 件の役が逆になっている。
    const a: GeoMultiPolygon = [...country(5e-5), ...bay(40)];
    const b: GeoMultiPolygon = [...bay(), ...country(5e-5, 40)];
    expect(skippedVertices([...sliver(5e-5), ...sliver(5e-5, 40)], a, b)).toBeNull();
    expect(skippedVertices(sliver(5e-5), a, b)?.by).toBe('b');
  });
});

describe('拡大図', () => {
  it('長くて細い重なりは、幅の向きだけを引き伸ばし、3 つの頂点と飛ばした頂点が図に入る', () => {
    const h = 5e-5;
    const piece = thinOverlapPieces(sliver(h), ZOOM)![0]!;
    const figure = buildThinFigure(piece, sliver(h), country(h), bay(), {
      widthPx: 220,
      skipped: [createCoordinate(15, 10 + h)],
    });
    // 幅が長さの 0.3 倍になるまで引き伸ばす。
    expect(figure.stretch).toBeCloseTo((10 * 0.3) / h, 0);
    expect(figure.widthPx).toBe(220);
    expect(figure.heightPx).toBeGreaterThanOrEqual(110);
    expect(figure.heightPx).toBeLessThanOrEqual(220);
    // 図に出す座標は、切った後なので、図の少し外までに収まる。
    for (const path of [figure.aPath, figure.bPath, figure.overlapPath]) {
      expect(path).not.toBe('');
      const numbers = numbersIn(path);
      expect(numbers.every((n) => Number.isFinite(n) && n >= -16 && n <= 236)).toBe(true);
    }
    // 重なりの三角形は、図の中で縦に 20px 以上の厚みを持つ。
    const ys = numbersIn(figure.overlapPath).filter((_, i) => i % 2 === 1);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(20);
    // 頂点は両隣と飛ばした頂点の 3 つ。北が上なので、北へ出た頂点は両隣より上に描かれる。
    expect(figure.vertices).toHaveLength(3);
    const skipped = figure.vertices.filter((v) => v.skipped);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.x).toBeCloseTo(110, 0);
    for (const end of figure.vertices.filter((v) => !v.skipped)) expect(end.y).toBeGreaterThan(skipped[0]!.y + 20);
  });

  it('長さ 0.002 度・幅 1e-5 度の短く細い重なりも、引き伸ばして描く', () => {
    const land = shape([[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [10.002, 10], [10.001, 10.00001], [10, 10], [10, 30], [0, 30]]);
    const sea = shape([[10, 10], [10.002, 10], [20, 10], [20, 30], [10, 30]]);
    const overlap = shape([[10, 10], [10.002, 10], [10.001, 10.00001]]);
    const view = thinOverlapView(overlap, land, sea, { zoom: ZOOM, figureWidthPx: 220, drawn: 'b' })!;
    expect(view.widthDeg).toBeCloseTo(1e-5, 12);
    expect(view.figure.stretch).toBeCloseTo(60, 0);
    expect(view.skipped).toEqual({ by: 'b', count: 1 });
    expect(view.figure.vertices.filter((v) => v.skipped)).toHaveLength(1);
  });

  it('縦横の差が小さい重なりは、引き伸ばさない', () => {
    const land = shape([[0, 0], [30, 0], [30, 30], [0, 30]]);
    const other = shape([[29.99, 29.99], [40, 29.99], [40, 40], [29.99, 40]]);
    const overlap = shape([[29.99, 29.99], [30, 29.99], [30, 30], [29.99, 30]]);
    const view = thinOverlapView(overlap, land, other, { zoom: ZOOM, figureWidthPx: 220 })!;
    expect(view.figure.stretch).toBe(1);
    expect(view.figure.heightPx).toBe(220);
    expect(view.figure.overlapPath).not.toBe('');
  });

  it('番号札は、相手と重ならない所に 1 つずつ置く', () => {
    const h = 5e-5;
    const piece = thinOverlapPieces(sliver(h), ZOOM)![0]!;
    const { tagAt, heightPx } = buildThinFigure(piece, sliver(h), country(h), bay(), { widthPx: 220, withTags: true });
    // 国は重なりの南（図では下）、湾を埋める面は北（図では上）。
    expect(tagAt.a!.y).toBeGreaterThan(heightPx / 2);
    expect(tagAt.b!.y).toBeLessThan(heightPx / 2);
    expect(buildThinFigure(piece, sliver(h), country(h), bay(), { widthPx: 220 }).tagAt).toEqual({});
  });

  it('経度が 360 度ずれた形も、同じ所に描く', () => {
    const h = 5e-5;
    const piece = thinOverlapPieces(sliver(h), ZOOM)![0]!;
    const here = buildThinFigure(piece, sliver(h), country(h), bay(), { widthPx: 220 });
    const turned = buildThinFigure(piece, sliver(h), country(h, 360), bay(-360), { widthPx: 220 });
    expect(turned.aPath).toBe(here.aPath);
    expect(turned.bPath).toBe(here.bPath);
  });

  it('頂点が多すぎるときは、飛ばした頂点だけを打つ', () => {
    // 図に入る所に、海岸の頂点が 400 個ある。
    const h = 5e-5;
    const dense: LonLat[] = Array.from({ length: 400 }, (_, i) => [22 - i * 0.005, 10 - (1 + (i % 20)) * 2e-6] as const);
    const land = shape([[0, 0], [30, 0], [30, 30], [25, 30], [25, 10], ...dense, [20, 10], [15, 10 + h], [10, 10], [10, 30], [0, 30]]);
    const piece = thinOverlapPieces(sliver(h), ZOOM)![0]!;
    const figure = buildThinFigure(piece, sliver(h), land, bay(), { widthPx: 220, skipped: [createCoordinate(15, 10 + h)] });
    expect(figure.vertices).toEqual([expect.objectContaining({ skipped: true })]);
  });
});

describe('細い重なりの説明に要る値', () => {
  const EARTH = createGeoParams(40075, 0);

  it('幅を惑星の上の長さで返す', () => {
    const view = thinOverlapView(sliver(5e-5), country(5e-5), bay(), { zoom: ZOOM, figureWidthPx: 220, geoParams: EARTH })!;
    // 緯度 1 度は 40075 km ÷ 360。
    expect(view.widthMetres).toBeCloseTo((40075_000 / 360) * 5e-5, 3);
    expect(thinOverlapView(sliver(5e-5), country(5e-5), bay(), { zoom: ZOOM, figureWidthPx: 220 })!.widthMetres).toBeUndefined();
  });

  it('本体の地図を上限まで拡大したときの見え方を、上限が渡ったときだけ返す', () => {
    const at = (h: number, mapMaxZoom?: number) =>
      thinOverlapView(sliver(h), country(h), bay(), { zoom: ZOOM, figureWidthPx: 220, mapMaxZoom })!.atMaxZoom;
    // 倍率の上限が 1 度あたり 5000px なら、0.00005 度は 0.25px、0.0004 度は 2px、0.001 度は 5px。
    expect(at(5e-5, 5000)).toBe(OVERLAP_VISIBILITY.Subpixel);
    expect(at(4e-4, 5000)).toBe(OVERLAP_VISIBILITY.UnderOutline);
    expect(at(1e-3, 5000)).toBe(OVERLAP_VISIBILITY.Visible);
    expect(at(5e-5)).toBeUndefined();
  });

  it('小さい地図で 1px 以上あっても、輪郭線に隠れる幅なら説明を返し、そう分かるようにする', () => {
    // 小さい地図の倍率は 1 度あたり約 5.64px。0.2 度は約 1.1px、0.4 度は約 2.3px、0.6 度は約 3.4px。
    const on = (h: number) => thinOverlapView(sliver(h), country(h), bay(), { zoom: ZOOM, figureWidthPx: 220 })?.onMinimap;
    expect(on(5e-5)).toBe(OVERLAP_VISIBILITY.Subpixel);
    expect(on(0.2)).toBe(OVERLAP_VISIBILITY.UnderOutline);
    expect(on(0.4)).toBe(OVERLAP_VISIBILITY.UnderOutline);
    expect(on(0.6)).toBeUndefined();
  });

  it('頂点を飛ばしたのが描いている面のときだけ、飛ばした頂点を返す', () => {
    const of = (drawn?: 'a' | 'b') =>
      thinOverlapView(sliver(5e-5), country(5e-5), bay(), { zoom: ZOOM, figureWidthPx: 220, drawn })!;
    expect(of('b').skipped).toEqual({ by: 'b', count: 1 });
    expect(of('b').figure.vertices.some((v) => v.skipped)).toBe(true);
    // 描いている面が国のほう（飛ばされた側）なら、描き直しても直らない。
    expect(of('a').skipped).toBeUndefined();
    expect(of('a').figure.vertices.some((v) => v.skipped)).toBe(false);
    expect(of().skipped).toBeUndefined();
  });

  it('細い片が何か所もあれば全部を返し、図はいちばん幅の広い片にする', () => {
    const overlap: GeoMultiPolygon = [...sliver(1e-5), ...sliver(5e-5, 40)];
    const a: GeoMultiPolygon = [...country(1e-5), ...country(5e-5, 40)];
    const b: GeoMultiPolygon = [...bay(), ...bay(40)];
    const view = thinOverlapView(overlap, a, b, { zoom: ZOOM, figureWidthPx: 220, drawn: 'b' })!;
    expect(view.pieces).toHaveLength(2);
    expect(view.widthDeg).toBeCloseTo(5e-5, 12);
    expect(view.skipped).toEqual({ by: 'b', count: 2 });
    expect(view.figure.stretch).toBeCloseTo((10 * 0.3) / 5e-5, 0);
  });

  it('普通の太さの重なりは null', () => {
    const overlap = shape([[10, 5], [20, 5], [20, 15], [10, 15]]);
    expect(thinOverlapView(overlap, country(0), shape([[10, 5], [20, 5], [20, 15], [10, 15]]), { zoom: ZOOM, figureWidthPx: 220 })).toBeNull();
  });
});
