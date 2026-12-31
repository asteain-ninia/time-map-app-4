// 小さい地図で見えない細さの重なりに付ける印と、その説明に要る値（B743）。普通の太さの重なりでは、
// 描く中身が今までと変わらないことも確かめる。
import { describe, expect, it } from 'vitest';

import type { Conflict } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { createGeoParams } from '../../domain/geo/geo-params';
import { intersection } from '../../domain/geometry/boolean-ops';
import type { GeoMultiPolygon } from '../../domain/geometry/types';
import { asFeatureId } from '../../domain/ids';
import { detectTerminalOverlaps } from '../../domain/spatial/overlap';
import { timePointYear } from '../../domain/time/time-point';
import { worldAreaOfPlanar } from '../../domain/world-ring/world-land';
import type { Viewport } from '../../render/camera';
import type { DrawPrimitive, LinePrimitive } from '../../render/map-renderer';
import { DEFAULT_PROJECT_SETTINGS } from '../state/settings';

import { PREVIEW_COLORS, THIN_MARK, buildConflictPreview, buildThinOverlapView, type ConflictShapes } from './preview';
import { thinOverlapPieces } from './thin-overlap';

const FA = asFeatureId('country');
const FB = asFeatureId('bay');
const VIEWPORT: Viewport = { widthCss: 220, heightCss: 220, devicePixelRatio: 1 };

/** 説明を作るときの値。測地の設定と倍率の上限は、プロジェクトの既定。 */
const THIN_VIEW = {
  viewport: VIEWPORT,
  figureWidthPx: 200,
  geoParams: createGeoParams(DEFAULT_PROJECT_SETTINGS.equatorLengthKm, DEFAULT_PROJECT_SETTINGS.flattening),
  mapMaxZoom: DEFAULT_PROJECT_SETTINGS.zoomMax,
};

type LonLat = readonly [number, number];
const shape = (points: readonly LonLat[]): GeoMultiPolygon => [[points.map(([lon, lat]) => createCoordinate(lon, lat))]];

/** 湾の底の海岸に、両隣を結ぶ線から `h` 度だけ北へ出た頂点がある国と、その頂点を飛ばして湾を埋める面。 */
const shapes = (h: number): ConflictShapes => ({
  aFeatureId: FA,
  aShape: shape([[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [15, 10 + h], [10, 10], [10, 30], [0, 30]]),
  bFeatureId: FB,
  bShape: shape([[10, 10], [20, 10], [20, 30], [10, 30]]),
});
const conflictOf = (overlap: GeoMultiPolygon): Conflict => ({
  id: 'c1',
  kind: 'terminal-overlap',
  time: { kind: 'point', at: timePointYear(1000) },
  a: { featureId: FA, displayName: '国' },
  b: { featureId: FB, displayName: '湾' },
  overlap,
});
const sliver = (h: number): Conflict => conflictOf(shape([[10, 10], [20, 10], [15, 10 + h]]));

it('経度180度をまたぐ湾でも、飛ばした小数の経度の頂点を拡大図に示す', () => {
  const aShape = shape([[165, 0], [-169, 0], [-169, 30], [-175.1, 30], [-175.1, 10],
    [-179.8, 10.00005], [177.1, 10], [177.1, 30], [165, 30]]);
  const bShape = shape([[-175.1, 10], [-175.1, 30], [177.1, 30], [177.1, 10]]);
  const [pair] = detectTerminalOverlaps([{ id: FA, shape: aShape }, { id: FB, shape: bShape }]);
  const view = buildThinOverlapView(conflictOf(pair!.overlap), { aFeatureId: FA, aShape, bFeatureId: FB, bShape },
    { ...THIN_VIEW, drawnFeatureId: FB });
  expect(view?.skipped).toEqual({ by: 'b', count: 1 });
  expect(view?.figure.vertices.filter((v) => v.skipped)).toHaveLength(1);
});

const linesOf = (primitives: readonly DrawPrimitive[]): LinePrimitive[] =>
  primitives.filter((p): p is LinePrimitive => p.kind === 'line');

// 長く細い面の穴を少し覆う。外周全体の幅は 0.0022 度だが、
// 重なりは穴のまわりの厚さ 0.0001 度の輪である。
const holedOverlap = (): { overlap: GeoMultiPolygon; shapes: ConflictShapes } => {
  const a = shape([[0, 0], [30, 0], [30, 0.01], [0, 0.01]]);
  const hole = shape([[10, 0.004], [10, 0.006], [20, 0.006], [20, 0.004]]);
  const aShape: GeoMultiPolygon = [[a[0]![0]!, hole[0]![0]!]];
  const bShape = shape([[9.9999, 0.0039], [20.0001, 0.0039], [20.0001, 0.0061], [9.9999, 0.0061]]);
  const result = intersection(aShape, bShape);
  expect(result.status).toBe('ok');
  if (result.status !== 'ok') throw new Error('重なりの計算が成立しない');
  expect(result.result).toHaveLength(1);
  expect(result.result[0]).toHaveLength(2);
  return { overlap: result.result, shapes: { aFeatureId: FA, aShape, bFeatureId: FB, bShape } };
};

describe('穴のある片の重なり', () => {
  it('外周は細くても、実際の重なりに穴があるなら説明を返さない', () => {
    const { overlap, shapes: pair } = holedOverlap();
    expect(buildThinOverlapView(conflictOf(overlap), pair, THIN_VIEW)).toBeNull();
  });

  it('残す側の選択にかかわらず、穴のある重なりには印を付けず、面を描く', () => {
    const { overlap, shapes: pair } = holedOverlap();
    for (const priorityFeatureId of [undefined, FA, FB]) {
      const { primitives } = buildConflictPreview(conflictOf(overlap), pair, { viewport: VIEWPORT, priorityFeatureId });
      expect(primitives.map((p) => p.kind)).toEqual(['shape', 'shape', 'shape']);
    }
  });

  it('穴のある片が一つでもあれば、ほかの細い片も含めて印や説明の対象にしない', () => {
    const { overlap } = holedOverlap();
    const plain = shape([[40, 0], [50, 0], [50, 0.0001], [40, 0.0001]]);
    expect(thinOverlapPieces(plain, 5)).toHaveLength(1);
    for (const pieces of [[...plain, ...overlap], [...overlap, ...plain]]) {
      expect(thinOverlapPieces(pieces, 5)).toBeNull();
    }
  });
});

describe('小さい地図の、細い重なりの印', () => {
  it('見えない細さの重なりには、白い縁と重なりの色の線を、面より後に描く', () => {
    const { primitives } = buildConflictPreview(sliver(5e-5), shapes(5e-5), { viewport: VIEWPORT, priorityFeatureId: undefined });
    const lines = linesOf(primitives);
    expect(lines.map((l) => [l.stroke, l.widthPx])).toEqual([
      [THIN_MARK.halo, THIN_MARK.haloWidthPx],
      [PREVIEW_COLORS.overlap, THIN_MARK.lineWidthPx],
    ]);
    // 線は重なりの輪郭を 1 周する。
    expect(lines[1]!.points.map((p) => [p.lon, p.lat])).toEqual([[10, 10], [20, 10], [15, 10.00005], [10, 10]]);
    const lastShape = primitives.map((p) => p.kind).lastIndexOf('shape');
    expect(primitives.findIndex((p) => p.kind === 'line')).toBeGreaterThan(lastShape);
  });

  it('短い重なりは、輪でも囲む', () => {
    const tiny = conflictOf(shape([[10, 10], [10.002, 10], [10.001, 10.00001]]));
    const lines = linesOf(buildConflictPreview(tiny, shapes(0), { viewport: VIEWPORT, priorityFeatureId: undefined }).primitives);
    expect(lines).toHaveLength(4);
    const circle = lines[3]!;
    expect(circle.stroke).toBe(PREVIEW_COLORS.overlap);
    expect(circle.points).toHaveLength(THIN_MARK.circleSegments + 1);
    // 輪は、重なりの中ほどを中心に、画面で決まった半径になる。
    const zoom = 220 / (30 * 1.3);
    for (const p of circle.points) {
      expect(Math.hypot(p.lon - 10.001, p.lat - 10.000005) * zoom).toBeCloseTo(THIN_MARK.circleRadiusPx, 6);
    }
  });

  it('番号札は、印より後に描く', () => {
    const { primitives } = buildConflictPreview(sliver(5e-5), shapes(5e-5), {
      viewport: VIEWPORT, priorityFeatureId: undefined, tags: { a: '①', b: '②' },
    });
    const kinds = primitives.map((p) => p.kind);
    expect(kinds.lastIndexOf('line')).toBeLessThan(kinds.indexOf('label'));
  });

  it('普通の太さの重なりには、印を付けない（残す側を選ぶ前も後も）', () => {
    const wide = conflictOf(shape([[10, 5], [20, 5], [20, 10], [10, 10]]));
    const overlapping: ConflictShapes = { ...shapes(0), bShape: shape([[10, 5], [20, 5], [20, 30], [10, 30]]) };
    for (const priorityFeatureId of [undefined, FA, FB]) {
      const { primitives } = buildConflictPreview(wide, overlapping, { viewport: VIEWPORT, priorityFeatureId });
      expect(primitives.map((p) => p.kind)).toEqual(['shape', 'shape', 'shape']);
    }
    expect(buildThinOverlapView(wide, overlapping, THIN_VIEW)).toBeNull();
  });

  it('世界を一周する輪がある組には、印も説明も付けない', () => {
    const base = shapes(5e-5);
    const circling: ConflictShapes = { ...base, aWorld: worldAreaOfPlanar(base.aShape) };
    const { primitives } = buildConflictPreview(sliver(5e-5), circling, { viewport: VIEWPORT, priorityFeatureId: undefined });
    expect(linesOf(primitives)).toEqual([]);
    expect(buildThinOverlapView(sliver(5e-5), circling, THIN_VIEW)).toBeNull();
  });
});

describe('細い重なりの説明に要る値を、小さい地図と同じ倍率で作る', () => {
  it('印を付ける重なりには説明も返し、描いている面が頂点を飛ばした側のときだけ、飛ばした頂点を返す', () => {
    const view = (drawnFeatureId?: typeof FA) =>
      buildThinOverlapView(sliver(5e-5), shapes(5e-5), { ...THIN_VIEW, drawnFeatureId })!;
    expect(view().widthDeg).toBeCloseTo(5e-5, 12);
    expect(view().figure.widthPx).toBe(200);
    expect(view().skipped).toBeUndefined();
    expect(view(FB).skipped).toEqual({ by: 'b', count: 1 });
    expect(view(FA).skipped).toBeUndefined();
    expect(view(asFeatureId('other')).skipped).toBeUndefined();
  });

  it('小さい地図で輪郭線に隠れない幅（3px 以上）なら、印も説明も付けない', () => {
    // 倍率は 220 ÷ (30 × 1.3) で、3px は約 0.532 度。
    const marks = (h: number) =>
      linesOf(buildConflictPreview(sliver(h), shapes(h), { viewport: VIEWPORT, priorityFeatureId: undefined }).primitives);
    expect(buildThinOverlapView(sliver(0.52), shapes(0.52), THIN_VIEW)).not.toBeNull();
    expect(marks(0.52)).toHaveLength(2);
    expect(buildThinOverlapView(sliver(0.54), shapes(0.54), THIN_VIEW)).toBeNull();
    expect(marks(0.54)).toEqual([]);
  });
});
