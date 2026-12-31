// U19 feature-layer tests (FR-17 / FR-21 / FR-71 / FR-86, NFR 5.1 / 5.2).
// Pure primitive-building: existence/即時更新, hole透過/飛び地独立, derived aggregate
// shape (single source), per-type label visibility, constant on-screen size, view
// clipping + LOD, and purity. No Canvas — we inspect the中間表現 (教訓 5.41).

import { describe, expect, it, vi } from 'vitest';

import type { GeoMultiPolygon } from '../domain/geometry/types';

import type { Camera, Viewport } from './camera';
import { DEFAULT_EDIT_HANDLE_STYLE } from './edit-handles-layer';
import { measureFixedLabel } from './label-extent';
import {
  type BuildOptions,
  type EvaluatedArea,
  type EvaluatedFeature,
  type FeatureStyle,
  DEFAULT_LABEL_THRESHOLDS,
  DEFAULT_SCREEN_SIZES,
  areaRingLabelVisible,
  buildFeaturePrimitives,
  clipViewRect,
  featureIntersectsViewport,
  selectVisibleFeatures,
  lineLabelVisible,
  lodToleranceForZoom,
  pointLabelVisible,
  ringOccupancy,
  shapeRect,
  pointsRect,
  simplifyRing,
  viewportWorldRect,
  SELECTION_ROLE,
} from './feature-layer';
import type {
  LabelPrimitive,
  PlacedNamePrimitive,
  PointPrimitive,
  PolygonShapePrimitive,
} from './map-renderer';
import { NAME_LAYOUT, type PlacedName } from './name-placement';
import type { GeoRing } from '../domain/geometry/types';

const VP: Viewport = { widthCss: 800, heightCss: 600, devicePixelRatio: 1 };
const CAM: Camera = { centerLon: 0, centerLat: 0, zoom: 10 };

const STYLE: FeatureStyle = { fill: '#3366cc', stroke: '#123456', selectedColor: '#00e5ff' };

function opts(over: Partial<BuildOptions> = {}): BuildOptions {
  return {
    camera: CAM,
    viewport: VP,
    sizes: DEFAULT_SCREEN_SIZES,
    thresholds: DEFAULT_LABEL_THRESHOLDS,
    ...over,
  };
}

function shapes(prims: readonly { kind: string }[]): PolygonShapePrimitive[] {
  return prims.filter((p): p is PolygonShapePrimitive => p.kind === 'shape');
}
function points(prims: readonly { kind: string }[]): PointPrimitive[] {
  return prims.filter((p): p is PointPrimitive => p.kind === 'point');
}
function labels(prims: readonly { kind: string }[]): LabelPrimitive[] {
  return prims.filter((p): p is LabelPrimitive => p.kind === 'label');
}

// --- 受け入れ基準 1: existence + 即時更新 -------------------------------------

describe('受け入れ基準 1: selected-time drawing + immediate update (FR-71)', () => {
  it('draws every supplied (existing) feature; absent features never appear', () => {
    const features: EvaluatedFeature[] = [
      { kind: 'point', id: 'p1', at: { lon: 0, lat: 0 }, style: STYLE, label: '', selected: false },
      {
        kind: 'line',
        id: 'l1',
        points: [
          { lon: -2, lat: 0 },
          { lon: 2, lat: 0 },
        ],
        style: STYLE,
        label: '',
        selected: false,
      },
    ];
    const prims = buildFeaturePrimitives(features, opts());
    // p1 + l1 drawn; a feature with id 'gone' was never in the list ⇒ never drawn.
    expect(points(prims).length).toBe(1);
    expect(prims.some((p) => p.kind === 'line')).toBe(true);
  });

  it('reflects a replaced evaluated state (existence appears/disappears)', () => {
    const before: EvaluatedFeature[] = [
      { kind: 'point', id: 'p1', at: { lon: 0, lat: 0 }, style: STYLE, label: '', selected: false },
    ];
    const after: EvaluatedFeature[] = []; // the feature ceased to exist at the new time.
    expect(points(buildFeaturePrimitives(before, opts())).length).toBe(1);
    expect(points(buildFeaturePrimitives(after, opts())).length).toBe(0);
  });

  it('reflects a shape change at a new time (different geometry ⇒ different primitive)', () => {
    const t0: EvaluatedArea = {
      kind: 'area',
      id: 'a',
      shape: [[squareRing(0, 0, 1)]],
      style: STYLE,
      label: '',
      selected: false,
    };
    const t1: EvaluatedArea = { ...t0, shape: [[squareRing(0, 0, 5)]] };
    const s0 = shapes(buildFeaturePrimitives([t0], opts()))[0]!;
    const s1 = shapes(buildFeaturePrimitives([t1], opts()))[0]!;
    expect(s0.pieces[0]![0]).not.toEqual(s1.pieces[0]![0]);
  });
});

// --- 受け入れ基準 2: hole透過 / 飛び地独立 (FR-21) ---------------------------

function squareRing(lon: number, lat: number, r: number) {
  return [
    { lon: lon - r, lat: lat - r },
    { lon: lon + r, lat: lat - r },
    { lon: lon + r, lat: lat + r },
    { lon: lon - r, lat: lat + r },
  ];
}

describe('受け入れ基準 2: hole透過 + 飛び地独立 (FR-21)', () => {
  it('emits ONE shape primitive carrying outer + hole rings, single fill (hole透過)', () => {
    const area: EvaluatedArea = {
      kind: 'area',
      id: 'a',
      shape: [[squareRing(0, 0, 5), squareRing(0, 0, 1)]], // outer + hole
      style: STYLE,
      label: '',
      selected: false,
    };
    const s = shapes(buildFeaturePrimitives([area], opts()))[0]!;
    expect(s.pieces.length).toBe(1);
    expect(s.pieces[0]!.length).toBe(2); // outer + hole, both in ONE primitive (even-odd透過)
    expect(s.fill).toBe(STYLE.fill); // single fill color, no per-ring color
  });

  it('emits飛び地 as a separate piece with the SAME fill/stroke (no連結線, FR-101)', () => {
    const area: EvaluatedArea = {
      kind: 'area',
      id: 'a',
      shape: [[squareRing(-10, 0, 2)], [squareRing(10, 0, 2)]], // mainland + enclave
      style: STYLE,
      label: '',
      selected: false,
    };
    const s = shapes(buildFeaturePrimitives([area], opts()))[0]!;
    expect(s.pieces.length).toBe(2); // two independent territory pieces
    expect(s.fill).toBe(STYLE.fill); // identical fill — 飛び地 is not recolored
    expect(s.stroke).toBe(STYLE.stroke);
  });

  it('白い線と太い輪郭は選んだ面にだけ付き、選択の色で塗る強調の面には付かない', () => {
    const plain: EvaluatedArea = {
      kind: 'area', id: 'a', shape: [[squareRing(0, 0, 20)]], style: STYLE, label: '', selected: false,
    };
    const drawn = (f: EvaluatedArea) => shapes(buildFeaturePrimitives([f], opts()))[0]!;
    const base = drawn(plain);
    const emphasized = drawn({ ...plain, selected: true });
    const picked = drawn({ ...plain, selected: true, selectionRole: SELECTION_ROLE.Selected });
    expect(emphasized.fill).toBe(STYLE.selectedColor);
    expect(emphasized.strokeHalo).toBeUndefined();
    expect(emphasized.strokeWidthPx).toBe(base.strokeWidthPx);
    expect(picked.strokeHalo).toBeDefined();
    expect(picked.strokeWidthPx).toBeGreaterThan(base.strokeWidthPx!);
  });

  it('selected state changes only the COLOR, never the ring structure (教訓 5.25)', () => {
    const base: EvaluatedArea = {
      kind: 'area',
      id: 'a',
      shape: [[squareRing(0, 0, 5), squareRing(0, 0, 1)], [squareRing(20, 0, 2)]],
      style: STYLE,
      label: '',
      selected: false,
    };
    const normal = shapes(buildFeaturePrimitives([base], opts()))[0]!;
    const sel = shapes(buildFeaturePrimitives([{ ...base, selected: true }], opts()))[0]!;
    // Same pieces / same ring counts; only fill color differs.
    expect(sel.pieces.map((p) => p.length)).toEqual(normal.pieces.map((p) => p.length));
    expect(normal.fill).toBe(STYLE.fill);
    expect(sel.fill).toBe(STYLE.selectedColor);
  });

  it('nested enclave (hole-then-territory) is kept as its own piece (交互規則)', () => {
    // piece0 = outer+hole; piece1 = enclave sitting inside that hole.
    const area: EvaluatedArea = {
      kind: 'area',
      id: 'a',
      shape: [[squareRing(0, 0, 9), squareRing(0, 0, 5)], [squareRing(0, 0, 2)]],
      style: STYLE,
      label: '',
      selected: false,
    };
    const s = shapes(buildFeaturePrimitives([area], opts()))[0]!;
    expect(s.pieces.length).toBe(2);
  });
});

// --- 受け入れ基準 3: aggregate derived shape, single source (教訓 5.29/5.1) ---

describe('受け入れ基準 3: aggregate derived shape (single resolution, 教訓 5.29/5.1)', () => {
  it('draws all pieces of a multi-piece derived union (片落とししない, 教訓 5.1)', () => {
    // U08 resolved an aggregate to TWO disjoint pieces; both must be drawn.
    const derived: GeoMultiPolygon = [[squareRing(-30, 0, 3)], [squareRing(30, 0, 3)]];
    const agg: EvaluatedArea = {
      kind: 'area',
      id: 'agg',
      shape: derived,
      style: STYLE,
      label: '',
      selected: false,
    };
    const s = shapes(buildFeaturePrimitives([agg], opts({ camera: { centerLon: 0, centerLat: 0, zoom: 2 } })))[0]!;
    expect(s.pieces.length).toBe(2);
  });

  it('uses the SAME shape for fill and label anchor (no divergence, 教訓 5.29)', () => {
    // 原点を挟んで離れた 2 片。どちらの四角も画面内に収まり、ラベルの寄せ直しは起きない。
    const derived: GeoMultiPolygon = [[squareRing(-18, -8, 6)], [squareRing(16, 9, 6)]];
    const agg: EvaluatedArea = {
      kind: 'area',
      id: 'agg',
      shape: derived,
      style: STYLE,
      label: 'AGG',
      selected: false,
    };
    const prims = buildFeaturePrimitives([agg], opts());
    expect(shapes(prims).map((s) => s.pieces)).toEqual([derived]);
    expect(labels(prims).map(({ text, at }) => ({ text, at }))).toEqual([
      { text: 'AGG', at: { lon: -18, lat: -8 } },
      { text: 'AGG', at: { lon: 16, lat: 9 } },
    ]);
  });

  it('HB3-26: an area label uses a readable fill + halo, not the polygon fill', () => {
    const derived: GeoMultiPolygon = [[squareRing(0, 0, 20)]];
    const agg: EvaluatedArea = {
      kind: 'area',
      id: 'agg',
      shape: derived,
      style: STYLE,
      label: 'COUNTRY',
      selected: false,
    };
    const lbl = labels(buildFeaturePrimitives([agg], opts()))[0];
    expect(lbl).toBeDefined();
    // Regression: the label was drawn in STYLE.fill (== the polygon) → invisible.
    expect(lbl?.fill).not.toBe(STYLE.fill);
    expect(lbl?.halo).toBeDefined();
  });
});

// B595: 点と線の名前は地物の色で縁取りなしだったので、海や同じ色の国の上では見えなかった。
describe('B595: 面・線・点の名前は、同じ文字の色と縁取りで書く', () => {
  const point: EvaluatedFeature = {
    kind: 'point', id: 'p', at: { lon: 0, lat: 0 }, style: STYLE, label: 'ミナ市', selected: false,
  };
  const line: EvaluatedFeature = {
    kind: 'line', id: 'l', points: [{ lon: -10, lat: 0 }, { lon: 0, lat: 0 }, { lon: 10, lat: 0 }],
    style: STYLE, label: '塩の道', selected: false,
  };
  const area: EvaluatedFeature = {
    kind: 'area', id: 'a', shape: [[squareRing(0, 0, 20)]], style: STYLE, label: 'アルド王国', selected: false,
  };
  const labelOf = (f: EvaluatedFeature): LabelPrimitive => labels(buildFeaturePrimitives([f], opts()))[0]!;

  it('点・線・面とも 240px まで 1 行、超えたら語の切れ目で 2 行にする（B949）', () => {
    for (const f of [point, line, area]) {
      expect(labelOf({ ...f, label: '山'.repeat(20) }).wrapped).toBeUndefined();
      const first = '山'.repeat(13);
      const last = 'アルドニア王国連邦';
      expect(labelOf({ ...f, label: first + last }).wrapped?.lines).toEqual([first, last]);
    }
  });

  it('区切りのない英数字や結合文字も見た目の 1 字を保って分ける（B949）', () => {
    for (const glyph of ['A', '葛\u{E0100}', '👩‍🚀']) {
      const half = glyph.repeat(40);
      expect(labelOf({ ...point, label: half + half }).wrapped?.lines).toEqual([half, half]);
    }
  });

  it('画面外の点は測らずに、2 行の高さと 1 行の幅の上限で除く（B949）', () => {
    const measureLabel = vi.fn(measureFixedLabel);
    const at = (lon: number, lat: number): number =>
      selectVisibleFeatures([{ ...point, at: { lon, lat }, label: '山'.repeat(22) }], CAM, VP, DEFAULT_SCREEN_SIZES).length;
    // 余白を含めて左端は -46.4、上端は 36.4。幅の上限は 240px。
    expect(at(-73, 0)).toBe(0);
    expect(at(-59, 0)).toBe(1);
    expect(at(0, 37.5)).toBe(1);
    expect(at(0, 39)).toBe(0);
    buildFeaturePrimitives([{ ...point, at: { lon: -73, lat: 0 }, label: '山'.repeat(22) }], opts({ measureLabel }));
    expect(measureLabel).not.toHaveBeenCalled();
  });

  it('文字の色と縁取りは 3 種類とも同じで、選択しても変わらない', () => {
    const base = labelOf(area);
    expect(base.halo).toBeDefined();
    for (const f of [point, line, area]) {
      for (const selected of [false, true]) {
        const l = labelOf({ ...f, selected });
        expect({ fill: l.fill, halo: l.halo }).toEqual({ fill: base.fill, halo: base.halo });
      }
    }
  });

  it('点の名前は、印とその選択の輪の右に、縦をそろえて置く', () => {
    const l = labelOf(point);
    const ring = DEFAULT_EDIT_HANDLE_STYLE.selectedRing;
    const ringEdge = DEFAULT_EDIT_HANDLE_STYLE.vertexRadiusPx + ring.gapPx + ring.widthPx / 2;
    expect(l.offsetPx!.x).toBeGreaterThan(Math.max(DEFAULT_SCREEN_SIZES.pointRadiusPx, ringEdge));
    expect(l.offsetPx!.y).toBe(0);
    expect(l.baseline).toBe('middle');
  });

  it('面の名前は、置く位置を中心に書く', () => {
    const l = labelOf(area);
    expect(l.at).toEqual({ lon: 0, lat: 0 });
    expect([l.align, l.baseline, l.offsetPx]).toEqual(['center', 'middle', undefined]);
  });

  it('点は、本体が画面の左の外でも、名前が画面に届く間は残す。線は、画面に入っていなければ残さない（B896）', () => {
    // 画面の左端は経度 -40（1 度 10px）。全角 10 字の名前は 120px。
    const name = 'あいうえおかきくけこ';
    const at = (lon: number): EvaluatedFeature[] => [
      { ...point, at: { lon, lat: 0 }, label: name },
      { ...line, points: [{ lon: lon - 5, lat: 0 }, { lon, lat: 0 }], label: name },
    ];
    const kept = (f: EvaluatedFeature[]): number => selectVisibleFeatures(f, CAM, VP, DEFAULT_SCREEN_SIZES).length;
    expect(at(-50).filter((f) => kept([f]) === 1).map((f) => f.kind)).toEqual(['point']);
    expect(kept(at(-60))).toBe(0);
    // 右の外からは届かない。名前が無ければ残さない。
    expect(kept(at(55))).toBe(0);
    expect(kept(at(-50).map((f) => ({ ...f, label: '' })))).toBe(0);
  });

  it('面は、本体が画面の左右どちらの外でも、中央に置く名前が画面に届く間は残す', () => {
    // 画面は経度 -40〜40（1 度 10px）で、余裕の 64px を足して -46.4〜46.4。名前の幅は上限の 240px なので、左右へ 12 度ずつ。
    const at = (lon: number, label: string): EvaluatedFeature[] =>
      [{ ...area, shape: [[squareRing(lon, 0, 1)]], label }];
    const name = 'あ'.repeat(30);
    const kept = (f: EvaluatedFeature[]): number => selectVisibleFeatures(f, CAM, VP, DEFAULT_SCREEN_SIZES).length;
    for (const side of [-1, 1]) {
      expect(kept(at(side * 52, name))).toBe(1);
      expect(kept(at(side * 65, name))).toBe(0);
      expect(kept(at(side * 52, ''))).toBe(0);
    }
  });
});

describe('B327: 選んだ地物の名前と重なる上位領域・下位領域の名前は出さない', () => {
  const area = (id: string, over: Partial<EvaluatedArea>): EvaluatedArea => ({
    kind: 'area', id, shape: [[squareRing(0, 0, 20)]], style: STYLE, label: id, selected: false, ...over,
  });
  const names = (fs: EvaluatedFeature[], over: Partial<BuildOptions> = {}): string[] =>
    labels(buildFeaturePrimitives(fs, opts(over))).map((l) => l.text);
  const state = area('州', { selected: true, selectionRole: SELECTION_ROLE.Selected });

  it('2 行の名前は左右の重なりが狭くなり、上下の重なりが広がる（B949）', () => {
    const label = '山'.repeat(22);
    const at = (lon: number, lat: number): string[] =>
      names([area('国', { label, shape: [[squareRing(lon, lat, 10)]], selectionRole: SELECTION_ROLE.Ancestor }), state]);
    expect(at(9, 0)).toEqual([label, '州']);
    expect(at(360, 1.6)).toEqual(['州']);
    expect(at(0, 2.5)).toEqual([label, '州']);
  });

  it('2 行の名前の短い行の横に離れて並ぶ名前は、重なりに数えない（B949）', () => {
    // 1 行目は「山」18 字、2 行目は「カナダ」。州は国の中心から右へ 7 度・下へ 1.6 度（70px・16px）。
    const label = `${'山'.repeat(18)}カナダ`;
    const at = (lon: number, lat: number): string[] =>
      names([area('国', { label, shape: [[squareRing(-lon, -lat, 10)]], selectionRole: SELECTION_ROLE.Ancestor }), state]);
    expect(at(7, -1.6)).toEqual([label, '州']);
    expect(at(1, -1.6)).toEqual(['州']);
    expect(at(7, 1.6)).toEqual(['州']);
  });

  it('2 行に分けた上位領域の名前は、選んでいない下位領域の名前とも重ねない（B949）', () => {
    const label = '山'.repeat(22);
    const at = (lat: number): string[] => names([
      area('国', { label, shape: [[squareRing(0, 30, 10)]], selectionRole: SELECTION_ROLE.Ancestor }),
      area('乙', { shape: [[squareRing(0, 30 + lat, 10)]] }), state,
    ], { camera: { centerLon: 0, centerLat: 15, zoom: 10 } });
    expect(at(-1.3)).toEqual(['乙', '州']);
    expect(at(-2.5)).toEqual([label, '乙', '州']);
  });

  it('上位領域の名前は、2 行に分けた、選んでいない下位領域の名前とも重ねない（B949）', () => {
    // 1 行なら 14px 離れるが、2 行の近いほうの行とは 6.8px しか離れない。
    const label = '山'.repeat(22);
    const at = (lat: number): string[] => names([
      area('国', { shape: [[squareRing(0, 30, 10)]], selectionRole: SELECTION_ROLE.Ancestor }),
      area('乙', { label, shape: [[squareRing(0, 30 + lat, 10)]] }), state,
    ], { camera: { centerLon: 0, centerLat: 15, zoom: 10 } });
    expect(at(1.4)).toEqual([label, '州']);
    expect(at(2.5)).toEqual(['国', label, '州']);
  });

  it('2 行に分けた上位領域の名前は、点と線の名前とは比べない（B949）', () => {
    const label = '山'.repeat(22);
    const nation = area('国', { label, selectionRole: SELECTION_ROLE.Ancestor });
    const selected = area('州', { shape: [[squareRing(25, 20, 10)]], selected: true, selectionRole: SELECTION_ROLE.Selected });
    const point: EvaluatedFeature = { kind: 'point', id: 'p', at: { lon: 7, lat: 0 }, style: STYLE, label: 'WWWWWW', selected: false };
    const line: EvaluatedFeature = {
      kind: 'line', id: 'l', points: [{ lon: -10, lat: 0 }, { lon: 7, lat: 0 }, { lon: 24, lat: 0 }], style: STYLE, label: '塩の道', selected: false,
    };
    for (const other of [point, line]) {
      expect(names([nation, selected, other])).toEqual([label, '州', other.label]);
    }
    expect(names([nation, selected, area('乙', { shape: [[squareRing(7, 0, 10)]] })])).toEqual(['州', '乙']);
  });

  it('1 行の名前も、描くフォントで測った幅で重なりを調べる（B949）', () => {
    // 国は 6 字ずつの 2 行、州は 10 字の 1 行。中心は 11 度＝110px 離れている。
    const nationName = '山'.repeat(22);
    const stateName = 'W'.repeat(10);
    const at = (wPx: number): string[] => names([
      area('国', { label: nationName, shape: [[squareRing(11, 0, 10)]], selectionRole: SELECTION_ROLE.Ancestor }),
      { ...state, label: stateName },
    ], { measureLabel: (text, fontPx) => measureFixedLabel(text, fontPx, (s: string) => [...s].reduce((w, c) => w + (c === 'W' ? wPx : 12), 0)) });
    expect(at(11)).toEqual([stateName]);
    expect(at(8)).toEqual([nationName, stateName]);
  });

  it('同じ位置に重なる上位領域の名前は消え、選んだ地物の名前が残る（描く順によらない）', () => {
    const nation = area('国', { selectionRole: SELECTION_ROLE.Ancestor });
    expect(names([nation, state])).toEqual(['州']);
    expect(names([state, nation])).toEqual(['州']);
  });

  it('重なる片の名前だけを消し、離れた飛び地の名前は残す', () => {
    const nation = area('国', { shape: [[squareRing(0, 0, 20)], [squareRing(28, 0, 10)]], selectionRole: SELECTION_ROLE.Ancestor });
    const drawn = labels(buildFeaturePrimitives([nation, state], opts()));
    expect(drawn.map((l) => [l.text, l.at.lon])).toEqual([['国', 28], ['州', 0]]);
  });

  it('離れていれば両方出す。拡大して離れたときも両方出す', () => {
    // 中心どうしは 2 度ずれている。名前は 12px の高さ・1 字ずつ。
    const nation = area('国', { shape: [[squareRing(2, 0, 20)]], selectionRole: SELECTION_ROLE.Ancestor });
    expect(names([nation, state], { camera: { ...CAM, zoom: 4 } })).toEqual(['州']);
    expect(names([nation, state], { camera: { ...CAM, zoom: 10 } })).toEqual(['国', '州']);
  });

  it('世界 1 周ぶんずれて記録された同じ場所の名前も、重なりとみなす', () => {
    const nation = area('国', { shape: [[squareRing(360, 0, 20)]], selectionRole: SELECTION_ROLE.Ancestor });
    expect(names([nation, state])).toEqual(['州']);
  });

  it('選んだ地物の名前が出ていなければ、上位領域の名前は残す', () => {
    const nation = area('国', { selectionRole: SELECTION_ROLE.Ancestor });
    const small = area('州', { shape: [[squareRing(0, 0, 0.5)]], selected: true, selectionRole: SELECTION_ROLE.Selected });
    expect(names([nation, small])).toEqual(['国']);
    expect(names([nation, { ...state, label: '' }])).toEqual(['国']);
  });

  it('上位領域を選んだときは、重なる下位領域の名前だけを消す', () => {
    const nation = area('国', { selected: true, selectionRole: SELECTION_ROLE.Selected });
    const under = area('州', { selectionRole: SELECTION_ROLE.Descendant });
    const away = area('島', { shape: [[squareRing(28, 0, 10)]], selectionRole: SELECTION_ROLE.Descendant });
    expect(names([under, away, nation])).toEqual(['島', '国']);
    expect(names([under, { ...nation, label: '' }])).toEqual(['州']);
  });

  it('B327: 見えている近い上位領域だけが、より遠い上位領域の名前を隠す', () => {
    const ancestor=(name:string,lon:number,distance:number)=>area(name,{
      shape:[[squareRing(lon,0,10)]],selectionRole:SELECTION_ROLE.Ancestor,ancestorDistance:distance,
    });
    const selected=area('州',{shape:[[squareRing(20,0,10)]],selected:true,selectionRole:SELECTION_ROLE.Selected});
    const far=ancestor('甲',0,3), mid=ancestor('乙',1,2), near=ancestor('丙',2,1);
    // 甲と乙、乙と丙は重なる。隠れた乙が甲まで消さない。
    expect(names([far,mid,near,selected])).toEqual(['甲','丙','州']);
    expect(names([near,mid,far,selected])).toEqual(['丙','甲','州']);
    // 近い上位領域が選んだ地物に隠れた場合、重ならない遠い名前は残す。
    const picked=area('州',{shape:[[squareRing(2,0,10)]],selected:true,selectionRole:SELECTION_ROLE.Selected});
    expect(names([far,mid,picked])).toEqual(['甲','州']);
    // 経度の書き方が1周違う名前も同じ場所にある。
    expect(names([ancestor('甲',360,3),ancestor('丙',0,1),selected])).toEqual(['丙','州']);
  });

  it('道筋に無い地物の名前は、重なっても消さない', () => {
    expect(names([area('隣', { selected: true }), state])).toEqual(['隣', '州']);
  });
});

// --- 受け入れ基準 4: per-type label visibility + constant size (FR-86/FR-17) --

describe('受け入れ基準 4: point label min-zoom boundary (FR-86)', () => {
  const th = { ...DEFAULT_LABEL_THRESHOLDS, pointMinZoom: 5 };
  it('hides below, shows at/above (境界含む)', () => {
    expect(pointLabelVisible(4.999, th)).toBe(false);
    expect(pointLabelVisible(5, th)).toBe(true);
    expect(pointLabelVisible(5.001, th)).toBe(true);
  });
  it('build path drops the point label below min-zoom', () => {
    const f: EvaluatedFeature = {
      kind: 'point',
      id: 'p',
      at: { lon: 0, lat: 0 },
      style: STYLE,
      label: 'P',
      selected: false,
    };
    const below = buildFeaturePrimitives([f], opts({ camera: { ...CAM, zoom: 4 }, thresholds: th }));
    const above = buildFeaturePrimitives([f], opts({ camera: { ...CAM, zoom: 6 }, thresholds: th }));
    expect(labels(below).length).toBe(0);
    expect(labels(above).length).toBe(1);
  });
});

describe('受け入れ基準 4: line label visible-length boundary (FR-86)', () => {
  it('hides a short line, shows a long line', () => {
    const shortLine = [
      { lon: 0, lat: 0 },
      { lon: 1, lat: 0 },
    ];
    const longLine = [
      { lon: -20, lat: 0 },
      { lon: 20, lat: 0 },
    ];
    // At zoom 10: 1° = 10px (short=10px), 40° = 400px (long).
    expect(lineLabelVisible(shortLine, CAM, VP, DEFAULT_LABEL_THRESHOLDS)).toBe(false);
    expect(lineLabelVisible(longLine, CAM, VP, DEFAULT_LABEL_THRESHOLDS)).toBe(true);
  });
});

describe('受け入れ基準 4: area-ring occupancy, per ring (FR-86 リング単位)', () => {
  it('labels only rings whose occupancy passes the threshold', () => {
    // Big outer (passes) + tiny enclave (fails) at the same feature.
    const big = squareRing(-30, 0, 12); // 24°×24° = 576 deg²
    const tiny = squareRing(40, 0, 0.2); // 0.4° square, negligible
    const area: EvaluatedArea = {
      kind: 'area',
      id: 'a',
      shape: [[big], [tiny]],
      style: STYLE,
      label: 'L',
      selected: false,
    };
    const camOut: Camera = { centerLon: 0, centerLat: 0, zoom: 5 };
    const prims = buildFeaturePrimitives([area], opts({ camera: camOut }));
    // exactly one ring (the big one) passes ⇒ one label.
    expect(labels(prims).length).toBe(1);
  });

  it('a zero occupancy threshold accepts even a ring outside the viewport', () => {
    const thresholds = { ...DEFAULT_LABEL_THRESHOLDS, areaMinOccupancy: 0 };
    const far = squareRing(160, 70, 1);
    expect(ringOccupancy(far, CAM, VP)).toBe(0);
    expect(areaRingLabelVisible(far, CAM, VP, thresholds)).toBe(true);
    expect(areaRingLabelVisible([], CAM, VP, thresholds)).toBe(true);
  });

  it('reads occupation again if the camera or viewport values change', () => {
    const ring = squareRing(0, 0, 5);
    const cached = ringOccupancy(ring, CAM, VP);
    expect(ringOccupancy(ring, { ...CAM }, { ...VP })).toBe(cached);
    expect(ringOccupancy(ring, { ...CAM, centerLon: 100 }, VP)).toBe(0);
    expect(ringOccupancy(ring, CAM, VP)).toBe(cached);
    expect(ringOccupancy(ring, CAM, { ...VP, widthCss: VP.widthCss * 2 })).toBeCloseTo(cached / 2);
    const wide = { ...CAM, zoom: 1 };
    const whole = ringOccupancy(ring, wide, VP);
    expect(ringOccupancy(ring, { ...wide, centerLon: 175 }, VP)).toBe(whole);
    expect(ringOccupancy(ring, { ...wide, centerLon: -545 }, VP)).toBe(whole);
    expect(ringOccupancy(ring, { ...wide, centerLat: 500 }, VP)).toBe(0);
    expect(ringOccupancy(ring, wide, VP)).toBe(whole);
  });

  it('areaRingLabelVisible boundary uses occupancy threshold', () => {
    const ring = squareRing(0, 0, 10);
    const occ = ringOccupancy(ring, CAM, VP);
    const thBelow = { ...DEFAULT_LABEL_THRESHOLDS, areaMinOccupancy: occ + 0.001 };
    const thAt = { ...DEFAULT_LABEL_THRESHOLDS, areaMinOccupancy: occ };
    expect(areaRingLabelVisible(ring, CAM, VP, thBelow)).toBe(false);
    expect(areaRingLabelVisible(ring, CAM, VP, thAt)).toBe(true);
  });
});

describe('受け入れ基準 4 / FR-17: constant on-screen size across zoom', () => {
  it('point radius, stroke width, label font are zoom-independent', () => {
    const f: EvaluatedFeature = {
      kind: 'point',
      id: 'p',
      at: { lon: 0, lat: 0 },
      style: STYLE,
      label: 'P',
      selected: false,
    };
    const a = buildFeaturePrimitives([f], opts({ camera: { ...CAM, zoom: 3 } }));
    const b = buildFeaturePrimitives([f], opts({ camera: { ...CAM, zoom: 30 } }));
    expect(points(a)[0]!.radiusPx).toBe(points(b)[0]!.radiusPx);
    expect(labels(a)[0]!.fontPx).toBe(labels(b)[0]!.fontPx);
    expect(points(a)[0]!.radiusPx).toBe(DEFAULT_SCREEN_SIZES.pointRadiusPx);
  });
});

// --- 受け入れ基準 5: clipping + LOD --------------------------------------------

describe('受け入れ基準 5: view clipping drops off-screen features', () => {
  it('clip ON removes a feature outside the viewport; clip OFF keeps it', () => {
    const onScreen: EvaluatedFeature = {
      kind: 'point',
      id: 'in',
      at: { lon: 0, lat: 0 },
      style: STYLE,
      label: '',
      selected: false,
    };
    const offScreen: EvaluatedFeature = {
      kind: 'point',
      id: 'out',
      at: { lon: 170, lat: 0 }, // far outside a zoom-10 viewport centered at 0
      style: STYLE,
      label: '',
      selected: false,
    };
    const clipped = buildFeaturePrimitives([onScreen, offScreen], opts({ clip: true }));
    const unclipped = buildFeaturePrimitives([onScreen, offScreen], opts({ clip: false }));
    expect(points(clipped).length).toBe(1);
    expect(points(unclipped).length).toBe(2);
  });

  it('viewportWorldRect reflects the camera span', () => {
    const r = viewportWorldRect(CAM, VP);
    // 800px / 10 = 80° wide ⇒ ±40°.
    expect(r.minLon).toBeCloseTo(-40, 5);
    expect(r.maxLon).toBeCloseTo(40, 5);
  });

  it('featureIntersectsViewport handles each kind', () => {
    const view = viewportWorldRect(CAM, VP);
    expect(
      featureIntersectsViewport(
        { kind: 'point', id: 'p', at: { lon: 0, lat: 0 }, style: STYLE, label: '', selected: false },
        view,
      ),
    ).toBe(true);
    expect(
      featureIntersectsViewport(
        { kind: 'point', id: 'p', at: { lon: 120, lat: 0 }, style: STYLE, label: '', selected: false },
        view,
      ),
    ).toBe(false);
  });

  it('memoizes shapeRect / pointsRect per geometry reference without losing correctness (bughunt3 #low)', () => {
    // The bounding rect is recomputed from coordinates on EVERY visibility check
    // (every frame, every feature). The fix caches it keyed by the immutable
    // geometry reference. This regression pins BOTH halves of that contract:
    //  (1) CORRECTNESS — the cached value equals a fresh full computation, AND
    //  (2) REFERENCE-KEYED CACHE — the SAME array reference returns the identical
    //      result object (cache hit, no recompute) while a structurally-equal but
    //      DIFFERENT reference yields an equal-but-distinct object (cache miss,
    //      i.e. caching never serves a stale rect after the domain rebuilds it).
    const shape: GeoMultiPolygon = [
      [
        [
          { lon: -10, lat: -5 },
          { lon: 20, lat: -5 },
          { lon: 20, lat: 15 },
          { lon: -10, lat: 15 },
        ],
        // A hole ring whose vertices fall INSIDE the outer bbox (must not widen it).
        [
          { lon: 0, lat: 0 },
          { lon: 5, lat: 0 },
          { lon: 5, lat: 5 },
        ],
      ],
      // A second disjoint piece that DOES widen the bbox (片落とし禁止 教訓 5.1).
      [
        [
          { lon: 40, lat: 30 },
          { lon: 50, lat: 30 },
          { lon: 50, lat: 35 },
        ],
      ],
    ];
    const expected = { minLon: -10, maxLon: 50, minLat: -5, maxLat: 35 };
    const first = shapeRect(shape);
    expect(first).toEqual(expected);
    // Same reference ⇒ exact same object back (proves it was cached, not recomputed).
    expect(shapeRect(shape)).toBe(first);
    // Structurally identical but a NEW reference ⇒ recomputed (equal, not same).
    const cloned: GeoMultiPolygon = shape.map((piece) => piece.map((ring) => ring.map((c) => ({ ...c }))));
    const cloneRect = shapeRect(cloned);
    expect(cloneRect).toEqual(expected);
    expect(cloneRect).not.toBe(first);

    // Same contract for the line-vertex bounding rect.
    const pts = [
      { lon: 3, lat: 7 },
      { lon: -2, lat: 1 },
      { lon: 9, lat: 9 },
    ];
    const pr = pointsRect(pts);
    expect(pr).toEqual({ minLon: -2, maxLon: 9, minLat: 1, maxLat: 9 });
    expect(pointsRect(pts)).toBe(pr);
    expect(pointsRect([...pts])).not.toBe(pr);

    // Empty geometry caches `undefined` (教訓 5.18 absence, not a crash) — the
    // sentinel `.has` path must treat undefined as a real cached result.
    const empty: GeoMultiPolygon = [];
    expect(shapeRect(empty)).toBeUndefined();
    expect(pointsRect([])).toBeUndefined();
  });

  it('keeps a feature whose ±360° replica is on screen after panning past one turn (Codex high #1)', () => {
    // Pan east past a whole world period: centerLon 360 ⇒ view span ~[320, 400].
    // A feature at lon=0 is NOT in [320,400] raw, but its +360° replica (lon=360)
    // IS — and the renderer draws that replica. Period-aware clipping must KEEP it.
    const panned: Camera = { centerLon: 360, centerLat: 0, zoom: 10 };
    const view = viewportWorldRect(panned, VP);
    const atZero = {
      kind: 'point' as const,
      id: 'p',
      at: { lon: 0, lat: 0 },
      style: STYLE,
      label: '',
      selected: false,
    };
    expect(featureIntersectsViewport(atZero, view)).toBe(true);
    // And it survives the full build pipeline (clip ON) so it actually draws.
    const prims = buildFeaturePrimitives([atZero], opts({ camera: panned }));
    expect(points(prims).length).toBe(1);
    // A feature with no visible replica (lon=180, half a turn from any edge) is dropped.
    const atFar = { ...atZero, id: 'far', at: { lon: 180, lat: 0 } };
    expect(featureIntersectsViewport(atFar, view)).toBe(false);
  });

  it('keeps an edge-straddling point whose radius pokes into view (Codex medium #4)', () => {
    // A point a few px outside the bare viewport span but within pointRadiusPx of
    // the edge is still partly visible ⇒ must NOT be clipped (inflated clip rect).
    // View is ±40°; place the point just past the edge by less than radius/zoom.
    const marginDeg = DEFAULT_SCREEN_SIZES.pointRadiusPx / CAM.zoom; // 5/10 = 0.5°
    const justOutside = {
      kind: 'point' as const,
      id: 'edge',
      at: { lon: 40 + marginDeg / 2, lat: 0 },
      style: STYLE,
      label: '',
      selected: false,
    };
    expect(points(buildFeaturePrimitives([justOutside], opts())).length).toBe(1);
  });
});

describe('HB-14: selectVisibleFeatures is the single clip source + survives zoom-in', () => {
  it('selectVisibleFeatures returns exactly the features buildFeaturePrimitives draws', () => {
    const inView: EvaluatedFeature = {
      kind: 'point', id: 'in', at: { lon: 0, lat: 0 }, style: STYLE, label: '', selected: false,
    };
    const outView: EvaluatedFeature = {
      kind: 'point', id: 'out', at: { lon: 170, lat: 0 }, style: STYLE, label: '', selected: false,
    };
    const visible = selectVisibleFeatures([inView, outView], CAM, VP, DEFAULT_SCREEN_SIZES);
    expect(visible.map((f) => f.id)).toEqual(['in']);
    // The pipeline draws exactly those — one point primitive.
    expect(points(buildFeaturePrimitives([inView, outView], opts())).length).toBe(visible.length);
  });

  it('clip OFF returns the input unchanged (harness parity)', () => {
    const f: EvaluatedFeature = {
      kind: 'point', id: 'p', at: { lon: 170, lat: 0 }, style: STYLE, label: '', selected: false,
    };
    expect(selectVisibleFeatures([f], CAM, VP, DEFAULT_SCREEN_SIZES, false)).toEqual([f]);
  });

  it('clipViewRect widens the bare viewport rect by the inflate margin', () => {
    const bare = viewportWorldRect(CAM, VP);
    const clip = clipViewRect(CAM, VP, DEFAULT_SCREEN_SIZES);
    expect(clip.minLon).toBeLessThan(bare.minLon);
    expect(clip.maxLon).toBeGreaterThan(bare.maxLon);
  });

  it('a centred feature stays in the clip set across progressive zoom-in (HB-14 core)', () => {
    const at = { lon: 12, lat: -7 };
    const feature: EvaluatedFeature = {
      kind: 'point', id: 'c', at, style: STYLE, label: '', selected: false,
    };
    let lastZoom = 0;
    for (const zoom of [1, 2, 5, 10, 25, 60, 150, 400, 1000]) {
      const camera: Camera = { centerLon: at.lon, centerLat: at.lat, zoom };
      const kept = selectVisibleFeatures([feature], camera, VP, DEFAULT_SCREEN_SIZES);
      expect(kept).toHaveLength(1); // never culled while centred — no "消える"
      expect(zoom).toBeGreaterThan(lastZoom);
      lastZoom = zoom;
    }
  });
});

describe('受け入れ基準 5: LOD reduces vertex count but preserves topology', () => {
  it('simplifyRing collapses near vertices at coarse tolerance', () => {
    const ring = [
      { lon: 0, lat: 0 },
      { lon: 0.01, lat: 0 }, // very close to previous
      { lon: 5, lat: 0 },
      { lon: 5, lat: 5 },
      { lon: 0, lat: 5 },
    ];
    const simplified = simplifyRing(ring, 1);
    expect(simplified.length).toBeLessThan(ring.length);
    expect(simplified.length).toBeGreaterThanOrEqual(3);
  });

  it('simplifyRing force-keeps BOTH the first and last vertex (Codex medium #3)', () => {
    // A long run of near-anchor vertices then a far tail: the radial test would, at
    // the previous impl, only keep the tail if it passed against the running anchor.
    // The contract now force-keeps ring[last] so the closing edge is preserved.
    const ring = [
      { lon: 0, lat: 0 }, // first (force-kept)
      { lon: 0.01, lat: 0 },
      { lon: 0.02, lat: 0 },
      { lon: 10, lat: 0 },
      { lon: 10, lat: 10 },
      { lon: 9.99, lat: 9.99 }, // last: very close to previous ⇒ fails distance test
    ];
    const simplified = simplifyRing(ring, 2);
    expect(simplified[0]).toEqual(ring[0]);
    expect(simplified[simplified.length - 1]).toEqual(ring[ring.length - 1]);
  });

  it.each([1, 1.000001, 2, 2.000001, 4, 4.000001, 8, 8.000001, 16, 16.000001])(
    'B1079: at zoom %s no part of the original ring is displaced by one CSS pixel',
    (zoom) => {
      // Dense protrusions near the north edge; rotate/reverse to exercise
      // each possible anchor of the distance-based simplifier.
      const base: GeoRing = [
        { lon: 0, lat: 0 }, { lon: 10, lat: 0 }, { lon: 10, lat: 10 },
        { lon: 9.9, lat: 10.2 }, { lon: 9.7, lat: 10 }, { lon: 9.5, lat: 10.15 },
        { lon: 8.5, lat: 10.6 }, { lon: 8, lat: 10 }, { lon: 0, lat: 10 },
      ];
      function distanceToRing(point: GeoRing[number], ring: GeoRing): number {
        return Math.min(...ring.map((a, i) => {
          const b = ring[(i + 1) % ring.length]!;
          const dx = b.lon - a.lon;
          const dy = b.lat - a.lat;
          const norm = dx * dx + dy * dy;
          const t = norm === 0 ? 0 : Math.max(0, Math.min(1, ((point.lon - a.lon) * dx + (point.lat - a.lat) * dy) / norm));
          return Math.hypot(point.lon - a.lon - t * dx, point.lat - a.lat - t * dy);
        }));
      }
      for (const direction of [base, [...base].reverse()]) {
        for (let offset = 0; offset < direction.length; offset += 1) {
          const ring = direction.slice(offset).concat(direction.slice(0, offset));
          const area: EvaluatedArea = { kind: 'area', id: 'a', shape: [[ring]], style: STYLE, label: '', selected: false };
          const drawn = shapes(buildFeaturePrimitives([area], opts({ camera: { ...CAM, zoom } })))[0]!.pieces[0]![0]!;
          for (const [from, to] of [[ring, drawn], [drawn, ring]] as const) {
            for (let i = 0; i < from.length; i += 1) {
              const a = from[i]!;
              const b = from[(i + 1) % from.length]!;
              for (const t of [0, 0.25, 0.5, 0.75]) {
                const point = { lon: a.lon + t * (b.lon - a.lon), lat: a.lat + t * (b.lat - a.lat) };
                expect(distanceToRing(point, to) * zoom).toBeLessThan(1);
              }
            }
          }
        }
      }
    },
  );

  it('B1079: fixed-size name does not jump when a perfectly straight edge loses vertices', () => {
    const ring: GeoRing = [
      ...Array.from({ length: 31 }, (_, i) => ({ lon: i - 15, lat: -10 })),
      { lon: 15, lat: 10 }, { lon: -15, lat: 10 },
    ];
    const area: EvaluatedArea = { kind: 'area', id: 'a', shape: [[ring]], style: STYLE, label: 'COUNTRY', selected: false };
    const at = (zoom: number) => {
      const primitives = buildFeaturePrimitives([area], opts({ camera: { ...CAM, zoom } }));
      return { label: labels(primitives)[0]!.at, vertices: shapes(primitives)[0]!.pieces[0]![0]!.length };
    };
    const below = at(16);
    const above = at(16.000001);
    expect(below.vertices).toBeLessThan(above.vertices);
    // Read the original vertex average even though the paint can omit
    // straight-edge vertices. Neither a legacy nor the current LOD sets the anchor.
    expect(below.label).toEqual(above.label);
    expect(below.label.lat).toBeCloseTo(-290 / 33);
  });

  it('B1079: an offscreen fixed name finds its seat on the original land, not the simplified border', () => {
    function jag(x: number, y: number, w: number, h: number, n: number): GeoRing {
      return [
        ...Array.from({ length: n }, (_, i) => ({ lon: x + w * i / n, lat: y + (i % 2) * 0.3 })),
        ...Array.from({ length: n }, (_, i) => ({ lon: x + w + (i % 2) * 0.2, lat: y + h * i / n })),
        ...Array.from({ length: n }, (_, i) => ({ lon: x + w - w * i / n, lat: y + h + (i % 2) * 0.9 })),
        ...Array.from({ length: n }, (_, i) => ({ lon: x - (i % 2) * 0.1, lat: y + h - h * i / n })),
      ];
    }
    const w = 138.16579099278897;
    const h = 71.8777757929638;
    const x = -w / 2;
    const y = -h / 2;
    const outer = jag(x, y, w, h, 18);
    const hole = jag(x + w * 0.2, y + h * 0.2, w * 0.33, h * 0.35, 11);
    const area: EvaluatedArea = {
      kind: 'area', id: 'a', shape: [[outer, hole]], style: STYLE, label: 'COUNTRY', selected: false,
    };
    const options = opts({
      camera: { centerLon: -83.80303391515439, centerLat: 0, zoom: 2 },
      viewport: { widthCss: 220, heightCss: 120, devicePixelRatio: 1 }, clip: false,
    });
    const primitives = buildFeaturePrimitives([area], options);
    expect(labels(primitives)).toEqual(labels(buildFeaturePrimitives([area], { ...options, lod: false })));
    const anchor = labels(primitives)[0]!.at;
    expect(anchor.lon).toBeCloseTo(-55.28289549639449, 8);
    expect(anchor.lat).toBeCloseTo(12.9, 8);
  });

  it('B1079: bounded simplification preserves all unchecked segments within tolerance', () => {
    // Repeated alternating spikes create long, badly balanced subdivisions.
    const ring: GeoRing = Array.from({ length: 4000 }, (_, i) => ({
      lon: i / 100, lat: i % 2 === 0 ? 0 : 0.6,
    }));
    const tolerance = 0.1;
    const kept = simplifyRing(ring, tolerance);
    const index = new Map(ring.map((p, i) => [p, i]));
    expect(kept[0]).toBe(ring[0]);
    expect(kept.at(-1)).toBe(ring.at(-1));
    expect(kept.length).toBeGreaterThan(3);
    let maximum = 0;
    for (let j = 1; j < kept.length; j += 1) {
      const a = kept[j - 1]!;
      const b = kept[j]!;
      const dx = b.lon - a.lon;
      const dy = b.lat - a.lat;
      const norm = dx * dx + dy * dy;
      for (let i = index.get(a)! + 1; i < index.get(b)!; i += 1) {
        const p = ring[i]!;
        const x = p.lon - a.lon;
        const y = p.lat - a.lat;
        const t = norm === 0 ? 0 : Math.max(0, Math.min(1, (x * dx + y * dy) / norm));
        maximum = Math.max(maximum, Math.hypot(x - t * dx, y - t * dy));
      }
    }
    expect(maximum).toBeLessThanOrEqual(tolerance);
  });

  it('B1079: the bounded cache ladder never exceeds half a CSS pixel', () => {
    const samples = [0.1, 1, 1.000001, 2, 2.000001, 4, 4.000001, 8, 8.000001, 16, 16.000001, 50];
    expect(samples.map(lodToleranceForZoom)).toEqual([0.5, 0.5, 0.25, 0.25, 0.125, 0.125, 0.0625, 0.0625, 0.03125, 0.03125, 0, 0]);
    for (const zoom of samples) expect(lodToleranceForZoom(zoom) * zoom).toBeLessThanOrEqual(0.5);
    for (const zoom of [0, -1, Infinity, NaN]) expect(lodToleranceForZoom(zoom)).toBe(0);
  });
});

// --- bughunt4 #4: ringToWorldPoints memoization (lonSpanCache defeat) ---------
//
// buildAreaPrimitives converted every ring to a NEW WorldPoint[] every frame, so the
// renderer's lonSpanCache (keyed by that array reference) missed every frame. The fix
// memoizes the converted array by (rawRing, LOD-tolerance), so an UNCHANGED ring at
// the same zoom bucket reuses the SAME WorldPoint[] reference. This pins BOTH halves:
//  (1) REFERENCE-KEYED CACHE — the same GeoRing returns the same array; a different
//      GeoRing (a domain edit recreates rings) returns a different array, and a zoom
//      change to a different LOD bucket returns a different (correct-detail) array; AND
//  (2) IDENTICAL OUTPUT — the produced vertices equal a fresh un-memoized
//      ringToWorldPoints(simplifyRing(ring, tol)) for every zoom bucket.
describe('bughunt4 #4: ringToWorldPoints is memoized by (ring, LOD tol) without losing correctness', () => {
  // A reference oracle for the un-memoized result: map the (separately) simplified
  // ring to {lon,lat}. Tolerance per zoom mirrors lodToleranceForZoom.
  function oracleRingPoints(ring: GeoRing, tol: number): { lon: number; lat: number }[] {
    return simplifyRing(ring, tol).map((c) => ({ lon: c.lon, lat: c.lat }));
  }
  function tolForZoom(zoom: number): number {
    if (zoom <= 1) return 0.5;
    if (zoom <= 2) return 0.25;
    if (zoom <= 4) return 0.125;
    if (zoom <= 8) return 0.0625;
    if (zoom <= 16) return 0.03125;
    return 0;
  }
  // A ring with enough vertices that Medium/Coarse tolerance actually drops some, so a
  // zoom-bucket change visibly changes the simplified vertex count (proves scoping).
  function denseRing(): GeoRing {
    const pts: GeoRing[number][] = [];
    for (let i = 0; i <= 400; i += 1) {
      const t = (i / 400) * Math.PI * 2;
      pts.push({ lon: 6 + 5 * Math.cos(t), lat: -4 + 5 * Math.sin(t) });
    }
    return pts;
  }
  function areaOf(ring: GeoRing): EvaluatedArea {
    return { kind: 'area', id: 'a', shape: [[ring]], style: STYLE, label: '', selected: false };
  }
  function piece0Ring0(prims: readonly { kind: string }[]): readonly { lon: number; lat: number }[] {
    return shapes(prims)[0]!.pieces[0]![0]!;
  }

  it('same GeoRing + same zoom bucket ⇒ SAME WorldPoint[] reference (cache hit)', () => {
    const ring = denseRing();
    const area = areaOf(ring);
    // lod ON, zoom 10 (zoom 8–16 bucket, tol 0.03125). The SAME EvaluatedArea built twice
    // must reuse the exact converted array (so lonSpanCache hits across frames).
    const camMed: Camera = { centerLon: 6, centerLat: -4, zoom: 10 };
    const first = piece0Ring0(buildFeaturePrimitives([area], opts({ camera: camMed })));
    const second = piece0Ring0(buildFeaturePrimitives([area], opts({ camera: camMed })));
    expect(second).toBe(first);
    const sameBucket = piece0Ring0(buildFeaturePrimitives([area], opts({ camera: { ...camMed, zoom: 16 } })));
    expect(sameBucket).toBe(first);
    // A NEW (structurally-equal) ring is a fresh reference ⇒ a different array (a real
    // edit recreates rings as new objects, naturally superseding the WeakMap entry).
    const clonedRing = ring.map((c) => ({ ...c }));
    const cloned = piece0Ring0(buildFeaturePrimitives([areaOf(clonedRing)], opts({ camera: camMed })));
    expect(cloned).not.toBe(first);
    expect(cloned).toEqual(first); // same values though (structurally-equal input)
  });

  it('a different zoom BUCKET ⇒ a different, correct-detail array (LOD scoping)', () => {
    const ring = denseRing();
    const area = areaOf(ring);
    const camFull: Camera = { centerLon: 6, centerLat: -4, zoom: 50 }; // Full, tol 0
    const camMed: Camera = { centerLon: 6, centerLat: -4, zoom: 10 }; // zoom 8–16, tol 0.03125
    const camCoarse: Camera = { centerLon: 6, centerLat: -4, zoom: 1 }; // zoom ≤1, tol 0.5
    const full = piece0Ring0(buildFeaturePrimitives([area], opts({ camera: camFull })));
    const med = piece0Ring0(buildFeaturePrimitives([area], opts({ camera: camMed })));
    const coarse = piece0Ring0(buildFeaturePrimitives([area], opts({ camera: camCoarse })));
    // Each zoom bucket caches its OWN array reference; they must be distinct objects.
    expect(med).not.toBe(full);
    expect(coarse).not.toBe(full);
    expect(coarse).not.toBe(med);
    // And each equals the un-memoized oracle for ITS tolerance (no stale cross-bucket).
    expect(full).toEqual(oracleRingPoints(ring, tolForZoom(50)));
    expect(med).toEqual(oracleRingPoints(ring, tolForZoom(10)));
    expect(coarse).toEqual(oracleRingPoints(ring, tolForZoom(1)));
    // Coarser tolerance drops more vertices (the LOD actually depends on zoom).
    expect(coarse.length).toBeLessThan(full.length);
    // Re-querying an EARLIER bucket still returns its own correct array (no clobber).
    const fullAgain = piece0Ring0(buildFeaturePrimitives([area], opts({ camera: camFull })));
    expect(fullAgain).toBe(full);
  });

  it('produced WorldPoint[] is identical to the un-memoized conversion (clip/lod off)', () => {
    const ring = denseRing();
    const area = areaOf(ring);
    // lod off ⇒ tol 0 ⇒ a verbatim pass-through; memoized result must equal the oracle.
    const got = piece0Ring0(buildFeaturePrimitives([area], opts({ clip: false, lod: false })));
    expect(got).toEqual(oracleRingPoints(ring, 0));
  });
});

// --- 受け入れ基準 6: purity + draw order --------------------------------------

describe('受け入れ基準 6: purity + draw order', () => {
  it('does not mutate the input features or shapes', () => {
    const shape: GeoMultiPolygon = [[squareRing(0, 0, 5), squareRing(0, 0, 1)]];
    const f: EvaluatedFeature = {
      kind: 'area',
      id: 'a',
      shape,
      style: STYLE,
      label: 'L',
      selected: false,
    };
    const snapshot = JSON.stringify(f);
    buildFeaturePrimitives([f], opts());
    expect(JSON.stringify(f)).toBe(snapshot);
  });

  it('same input yields the same output (deterministic)', () => {
    const f: EvaluatedFeature = {
      kind: 'point',
      id: 'p',
      at: { lon: 1, lat: 2 },
      style: STYLE,
      label: 'P',
      selected: false,
    };
    expect(buildFeaturePrimitives([f], opts())).toEqual(buildFeaturePrimitives([f], opts()));
  });

  it('orders primitives areas → lines → points → labels', () => {
    const features: EvaluatedFeature[] = [
      { kind: 'point', id: 'p', at: { lon: 0, lat: 0 }, style: STYLE, label: 'P', selected: false },
      {
        kind: 'area',
        id: 'a',
        shape: [[squareRing(0, 0, 20)]],
        style: STYLE,
        label: 'A',
        selected: false,
      },
      {
        kind: 'line',
        id: 'l',
        points: [
          { lon: -20, lat: 0 },
          { lon: 20, lat: 0 },
        ],
        style: STYLE,
        label: 'L',
        selected: false,
      },
    ];
    const prims = buildFeaturePrimitives(features, opts());
    const kinds = prims.map((p) => p.kind);
    const firstLabel = kinds.indexOf('label');
    const lastNonLabel = Math.max(
      kinds.lastIndexOf('shape'),
      kinds.lastIndexOf('line'),
      kinds.lastIndexOf('point'),
    );
    // every label comes after every non-label.
    expect(firstLabel).toBeGreaterThan(lastNonLabel);
    // shape (area) is first band.
    expect(kinds[0]).toBe('shape');
  });

  // bughunt3 regression: buildFeaturePrimitivesWithVisible used to allocate four
  // band staging arrays (areas/lines/points/labels) and spread-concat them into a
  // fifth output array every frame. It now emits into a single output array (plus a
  // deferred labels array) via push() only. This pins the EXACT band ordering across
  // MANY interleaved features per band so the allocation refactor cannot regress the
  // areas → lines → points → labels contract or interleave bodies across bands.
  it('keeps strict band order (all areas, then all lines, then all points, then all labels) with multiple features per band', () => {
    const features: EvaluatedFeature[] = [
      // intentionally interleaved input order across kinds
      { kind: 'point', id: 'p1', at: { lon: -5, lat: -5 }, style: STYLE, label: 'P1', selected: false },
      {
        kind: 'line',
        id: 'l1',
        points: [
          { lon: -20, lat: 1 },
          { lon: 20, lat: 1 },
        ],
        style: STYLE,
        label: 'L1',
        selected: false,
      },
      { kind: 'area', id: 'a1', shape: [[squareRing(0, 0, 20)]], style: STYLE, label: 'A1', selected: false },
      { kind: 'point', id: 'p2', at: { lon: 5, lat: 5 }, style: STYLE, label: 'P2', selected: false },
      {
        kind: 'line',
        id: 'l2',
        points: [
          { lon: -20, lat: -1 },
          { lon: 20, lat: -1 },
        ],
        style: STYLE,
        label: 'L2',
        selected: false,
      },
      { kind: 'area', id: 'a2', shape: [[squareRing(0, 0, 18)]], style: STYLE, label: 'A2', selected: false },
    ];
    const kinds = buildFeaturePrimitives(features, opts()).map((p) => p.kind);

    // Bodies (non-label) must appear in contiguous band blocks: shape* line* point*,
    // and ALL labels after every body — no body of a later band may precede an
    // earlier band's body, and no label may precede any body.
    const bands = ['shape', 'line', 'point', 'label'] as const;
    const rank = (k: string): number => bands.indexOf(k as (typeof bands)[number]);
    expect(kinds.every((k) => rank(k) >= 0)).toBe(true);
    for (let i = 1; i < kinds.length; i += 1) {
      expect(rank(kinds[i]!)).toBeGreaterThanOrEqual(rank(kinds[i - 1]!));
    }
    // sanity: every band is actually represented (two features each → ≥2 bodies/band).
    expect(kinds.filter((k) => k === 'shape').length).toBe(2);
    expect(kinds.filter((k) => k === 'line').length).toBe(2);
    expect(kinds.filter((k) => k === 'point').length).toBe(2);
    expect(kinds.filter((k) => k === 'label').length).toBeGreaterThanOrEqual(2);
  });
});

// --- 土地の形に合わせた面情報の名前（FR-86） ---------------------------------

describe('土地の形に合わせた面情報の名前', () => {
  const placed = (lon: number, fontDeg: number): PlacedName => ({
    layout: NAME_LAYOUT.Level,
    at: { lon, lat: 0 },
    fontDeg,
    glyphs: [{ text: '国', x: 0, y: 0, angle: 0, mirrored: false }],
    extent: { left: -0.6, right: 0.6, top: -0.6, bottom: 0.6 },
  });
  const land = (id: string, over: Partial<EvaluatedArea> = {}): EvaluatedArea => ({
    kind: 'area',
    id,
    shape: [[[{ lon: -20, lat: -20 }, { lon: 20, lat: -20 }, { lon: 20, lat: 20 }, { lon: -20, lat: 20 }]]],
    style: STYLE,
    label: id,
    selected: false,
    ...over,
  });
  const placedNames = (prims: readonly { kind: string }[]): PlacedNamePrimitive[] =>
    prims.filter((p): p is PlacedNamePrimitive => p.kind === 'placedName');
  const build = (features: readonly EvaluatedFeature[], names: Record<string, PlacedName | null>, zoom = 10) =>
    buildFeaturePrimitives(features, opts({ camera: { ...CAM, zoom }, placeAreaName: (f) => names[f.id] ?? null }));

  it('地物ごとに 1 つ描き、同じ大きさの名前は描かない。大きさは倍率と一緒に変わる', () => {
    const near = build([land('a')], { a: placed(0, 4) }, 10);
    expect(placedNames(near).map((p) => p.fontPx)).toEqual([40]);
    expect(labels(near)).toHaveLength(0);
    expect(placedNames(build([land('a')], { a: placed(0, 4) }, 20))[0]!.fontPx).toBe(80);
  });

  it('11px に届かない名前は描かず、110px より大きくしない', () => {
    expect(placedNames(build([land('a')], { a: placed(0, 1.09) }))).toHaveLength(0);
    expect(placedNames(build([land('a')], { a: placed(0, 1.1) }))).toHaveLength(1);
    expect(placedNames(build([land('a')], { a: placed(0, 50) }))[0]!.fontPx).toBe(110);
  });

  it('画面占有率のしきい値を使わない', () => {
    const prims = buildFeaturePrimitives([land('a')], opts({
      thresholds: { ...DEFAULT_LABEL_THRESHOLDS, areaMinOccupancy: 1 },
      placeAreaName: () => placed(0, 4),
    }));
    expect(placedNames(prims)).toHaveLength(1);
  });

  it('まだ決まっていない名前と、名前の無い面では、何も描かない', () => {
    const prims = build([land('a'), land('b', { label: '' })], { b: placed(0, 4) });
    expect(placedNames(prims)).toHaveLength(0);
    expect(labels(prims)).toHaveLength(0);
  });

  it('点情報と線情報の名前は変わらない', () => {
    const point: EvaluatedFeature = { kind: 'point', id: 'p', at: { lon: 0, lat: 0 }, style: STYLE, label: '港', selected: false };
    expect(labels(build([land('a'), point], { a: placed(0, 4) }))).toEqual(labels(buildFeaturePrimitives([point], opts())));
  });

  it('上位領域の名前は、選んだ地物か、ほかの面の名前と重なるときに出さない', () => {
    const nation = land('国', { selectionRole: SELECTION_ROLE.Ancestor });
    const state = land('州', { selected: true, selectionRole: SELECTION_ROLE.Selected });
    const shown = (names: Record<string, PlacedName>): string[] =>
      placedNames(build([nation, state, land('隣')], names)).map((p) => Object.keys(names).find((k) => names[k] === p.name)!);
    expect(shown({ 国: placed(0, 4), 州: placed(1, 2), 隣: placed(15, 2) })).toEqual(['州', '隣']);
    expect(shown({ 国: placed(0, 4), 州: placed(15, 2), 隣: placed(1, 2) })).toEqual(['州', '隣']);
    expect(shown({ 国: placed(0, 4), 州: placed(15, 2), 隣: placed(-15, 2) })).toEqual(['国', '州', '隣']);
  });

  it('B327: 消える途中の近い上位領域の名前は、遠い上位領域の名前を隠さない', () => {
    const union=land('連邦',{selectionRole:SELECTION_ROLE.Ancestor,ancestorDistance:2});
    const nation=land('国',{selectionRole:SELECTION_ROLE.Ancestor,ancestorDistance:1});
    const a={...placed(0,4),glyphs:[{text:'連',x:0,y:0,angle:0,mirrored:false}]};
    const b=placed(0,4);
    const show=(leaving:boolean)=>placedNames(buildFeaturePrimitives([nation,union],opts({
      placeAreaName:f=>f.id==='国'?b:a,
      shownAreaNames:(f,name)=>[{name,opacity:1,leaving:f.id==='国'&&leaving}],
    }))).map(p=>p.uncapped);
    expect(show(false)).toEqual([b]);
    expect(show(true)).toEqual([b,a]);
  });

  it('選んだ上位領域の名前を残し、それと重なる下位領域の名前を出さない。消した名前は、その上の領域の名前を隠さない', () => {
    const union = land('連邦', { selectionRole: SELECTION_ROLE.Ancestor });
    const nation = land('国', { selected: true, selectionRole: SELECTION_ROLE.Selected });
    const state = land('州', { selectionRole: SELECTION_ROLE.Descendant });
    const shown = (names: Record<string, PlacedName>): string[] =>
      placedNames(build([union, nation, state], names)).map((p) => Object.keys(names).find((k) => names[k] === p.name)!);
    expect(shown({ 連邦: placed(-15, 2), 国: placed(0, 4), 州: placed(1, 2) })).toEqual(['連邦', '国']);
    expect(shown({ 連邦: placed(-15, 2), 国: placed(0, 4), 州: placed(15, 2) })).toEqual(['連邦', '国', '州']);
    // 州は国と重なって消え、連邦は州とだけ重なる。
    expect(shown({ 連邦: placed(5.3, 1.1), 国: placed(0, 4), 州: placed(3, 4) })).toEqual(['連邦', '国']);
  });
});
