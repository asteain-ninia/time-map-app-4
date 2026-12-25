// 変異検査（2026-12-25）で生き残った、動きが変わる境目の固定。
// 対象は subtract-across-seam / mid-edge-contact / periodic-union のうち、
// 既存の検査が届いていなかった公開の入口（面積の検算の上限ちょうど、
// 読み直しの検算の周の長さ、足し合わせの範囲と重なり、周ごとの共通部分の
// 並び、T 字探しの段と組の見方）。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, type LeafFeature } from '../feature';
import type { GeoRing } from '../geometry/index';
import { buildForest } from '../hierarchy/forest';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import {
  findMidEdgeContact,
  midEdgeIndexOnRing,
  stageMayComeFromMidEdge,
} from './mid-edge-contact';
import {
  areasMatchWithinRounding,
  commonPartsAcrossSeam,
  landWithinRoundingOf,
  mergeAcrossSeam,
  netLonLatArea,
  sameLandAcrossSeam,
  shapeKeepsArea,
} from './subtract-across-seam';

const c = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);
const box = (w: number, s: number, e: number, n: number): GeoRing => [
  c(w, s),
  c(e, s),
  c(e, n),
  c(w, n),
];

describe('面積の検算の上限ちょうど', () => {
  it('差が許容の上限とちょうど同じなら合う', () => {
    // 周の長さ 0 のとき許容は浮動小数点の誤差ぶん 1e-9 だけ。
    expect(areasMatchWithinRounding(0, 1e-9, 0)).toBe(true);
    expect(areasMatchWithinRounding(0, 2e-9, 0)).toBe(false);
  });
});

describe('読み直した面積の検算（shapeKeepsArea）', () => {
  const shapeOf = (ring: GeoRing) => {
    const vertices: Vertex[] = ring.map((q, i) => createVertex(asVertexId(`v${i}`), q));
    return {
      shape: createShape([
        createTerritoryRing(
          asRingId('r'),
          vertices.map((v) => v.id),
        ),
      ]),
      vertices,
    };
  };

  it('経度の大きい所の面でも、周の長さぶんを超える面積の差は合わない', () => {
    const { shape, vertices } = shapeOf(box(170, 0, 180, 10));
    expect(shapeKeepsArea(shape, vertices, 100)).toBe(true);
    // 周の長さ 40 度ぶんの許容は 4e-6 度²。1e-5 の差は丸めでは説明できない。
    expect(shapeKeepsArea(shape, vertices, 100 - 1e-5)).toBe(false);
  });

  it('緯度の大きい所の面でも同じ', () => {
    const { shape, vertices } = shapeOf(box(0, 80, 10, 90));
    expect(shapeKeepsArea(shape, vertices, 100)).toBe(true);
    expect(shapeKeepsArea(shape, vertices, 100 - 1e-5)).toBe(false);
  });
});

describe('足し合わせ（mergeAcrossSeam）', () => {
  it('範囲（within）の中だけを足す。範囲が無ければ全部足す', () => {
    const base = [[box(0, 0, 10, 10)]];
    const addition = [[box(5, 0, 15, 10)]];
    const clipped = mergeAcrossSeam(base, addition, [[box(0, 0, 12, 10)]], []);
    if (clipped.kind !== 'ok') throw new Error(clipped.kind);
    expect(clipped.area).toBeCloseTo(120, 6);
    const whole = mergeAcrossSeam(base, addition, undefined, []);
    if (whole.kind !== 'ok') throw new Error(whole.kind);
    // 重なりの 50 は二重に数えない（100 + 100 - 50）。
    expect(whole.area).toBeCloseTo(150, 6);
  });

  it('小さい面へ大きい面を足しても、足し算の検算で断らない', () => {
    const r = mergeAcrossSeam([[box(0, 0, 1, 1)]], [[box(0, 0, 20, 20)]], undefined, []);
    if (r.kind !== 'ok') throw new Error(r.kind);
    expect(r.area).toBeCloseTo(400, 6);
  });
});

describe('周ごとの共通部分（commonPartsAcrossSeam）', () => {
  it('写しは -360・0・+360 の順に返す', () => {
    const parts = commonPartsAcrossSeam([[box(350, 0, 355, 10)]], [[box(-10, 0, -5, 10)]]);
    if (parts === undefined) throw new Error('undefined');
    expect(parts.map((p) => netLonLatArea(p))).toEqual([0, 0, 50]);
  });
});

describe('丸めの細片（斜めの切り口）', () => {
  const triangle = [[[c(0, 0), c(10, 0), c(5, 9)]]];
  const trimmed = (x: number, y = 0) => [[[c(0, 0), c(4.9, y), c(x, 5.961039), c(5, 9)]]];

  it('辺の途中へ細片の幅だけはみ出した頂点は通る（内側に頂点があっても）', () => {
    expect(landWithinRoundingOf(trimmed(6.6883118), triangle)).toBe(true);
    // 内側の頂点があっても、はみ出しの判定は外側の頂点だけを見る。
    expect(landWithinRoundingOf(trimmed(6.6883117, 0.5), triangle)).toBe(true);
  });

  it('細片ぶんだけ違う 2 つの形は同じ土地', () => {
    expect(sameLandAcrossSeam(trimmed(6.6883117), trimmed(6.6883116))).toBe(true);
  });
});

describe('T 字が原因になりうる段（stageMayComeFromMidEdge）', () => {
  it('和・引き算・面積の検算・組み立ての段だけが該当する', () => {
    for (const stage of ['resolve', 'children', 'diff', 'add-up', 'area-mismatch', 'build']) {
      expect(stageMayComeFromMidEdge(stage)).toBe(true);
    }
    for (const stage of ['original', 'long-edge', '']) {
      expect(stageMayComeFromMidEdge(stage)).toBe(false);
    }
  });
});

const COLOR = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

function leaf(
  id: string,
  points: readonly (readonly [number, number])[],
  parentId?: string,
) {
  const vertices: Vertex[] = points.map(([lon, lat], i) =>
    createVertex(asVertexId(`${id}-${i}`), c(lon, lat)),
  );
  const feature: LeafFeature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 0),
    COLOR,
    createShape([
      createTerritoryRing(
        asRingId(`${id}-r`),
        vertices.map((v) => v.id),
      ),
    ]),
    parentId === undefined ? {} : { parentId: asFeatureId(parentId) },
  );
  return { feature, vertices };
}

describe('T 字探し（findMidEdgeContact）', () => {
  const parent = leaf('P', [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ]);
  // 最初の頂点 (5,0) が親の最初の辺（0,0)→(10,0) の途中に乗る。
  const child = leaf('A', [
    [5, 0],
    [8, 5],
    [2, 5],
  ]);

  it('下位領域の頂点が上位領域の辺の途中に乗る形を見つける', () => {
    const store = createVertexStore([...parent.vertices, ...child.vertices]);
    const found = findMidEdgeContact(
      parent.feature,
      buildForest([parent.feature, child.feature]),
      [child.feature.id],
      store,
    );
    expect(found?.vertexOwner.id).toBe(child.feature.id);
    expect(found?.edgeOwner.id).toBe(parent.feature.id);
    expect(found?.vertexId).toBe(asVertexId('A-0'));
  });

  it('居ない地物の番号や集約が混ざっても、末端どうしの T 字を見つける', () => {
    const aggregate = createAggregateFeature(
      asFeatureId('G'),
      createBasicAttributes('G', 0, 0),
      COLOR,
      [child.feature.id],
    );
    const underAggregate = leaf(
      'A',
      [
        [5, 0],
        [8, 5],
        [2, 5],
      ],
      'G',
    );
    const store = createVertexStore([...parent.vertices, ...underAggregate.vertices]);
    const found = findMidEdgeContact(
      parent.feature,
      buildForest([parent.feature, aggregate, underAggregate.feature]),
      [asFeatureId('missing'), aggregate.id],
      store,
    );
    expect(found?.vertexId).toBe(asVertexId('A-0'));
  });

  it('下位領域どうしの T 字も見つける', () => {
    const far = leaf('P', [
      [40, 40],
      [50, 40],
      [50, 50],
      [40, 50],
    ]);
    const a = leaf('A', [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    const b = leaf('B', [
      [5, 0],
      [8, -5],
      [2, -5],
    ]);
    const store = createVertexStore([...far.vertices, ...a.vertices, ...b.vertices]);
    const found = findMidEdgeContact(
      far.feature,
      buildForest([far.feature, a.feature, b.feature]),
      [a.feature.id, b.feature.id],
      store,
    );
    expect(found?.vertexOwner.id).toBe(b.feature.id);
    expect(found?.edgeOwner.id).toBe(a.feature.id);
  });

  it('T 字が無ければ undefined（下位領域が 2 つあっても）', () => {
    const far = leaf('P', [
      [40, 40],
      [50, 40],
      [50, 50],
      [40, 50],
    ]);
    const a = leaf('A', [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    const b = leaf('B', [
      [20, 0],
      [30, 0],
      [30, 10],
      [20, 10],
    ]);
    const store = createVertexStore([...far.vertices, ...a.vertices, ...b.vertices]);
    expect(
      findMidEdgeContact(
        far.feature,
        buildForest([far.feature, a.feature, b.feature]),
        [a.feature.id, b.feature.id],
        store,
      ),
    ).toBeUndefined();
  });

  it('頂点の体が欠けた記録では探さない（上位領域でも下位領域でも）', () => {
    const forest = buildForest([parent.feature, child.feature]);
    const parentMissing = createVertexStore([
      ...parent.vertices.filter((v) => v.id !== asVertexId('P-2')),
      ...child.vertices,
    ]);
    expect(
      findMidEdgeContact(parent.feature, forest, [child.feature.id], parentMissing),
    ).toBeUndefined();
    const childMissing = createVertexStore([
      ...parent.vertices,
      ...child.vertices.filter((v) => v.id !== asVertexId('A-1')),
    ]);
    expect(
      findMidEdgeContact(parent.feature, forest, [child.feature.id], childMissing),
    ).toBeUndefined();
  });

  it('体の無い頂点の辺は見ず、残りの辺で判定する', () => {
    const store = createVertexStore(parent.vertices.filter((v) => v.id !== asVertexId('P-1')));
    const ring = parent.feature.shape.rings[0]!;
    expect(midEdgeIndexOnRing(c(5, 10), ring, store)).toBe(2);
    expect(midEdgeIndexOnRing(c(5, 0), ring, store)).toBe(-1);
  });
});
