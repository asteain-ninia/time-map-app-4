// 変異検査（M17）で見つけた、vertex-reuse.ts の判定の境目を押さえる検査。
// 既存の vertex-reuse.test.ts と広い範囲（apply-proposal 等）でも落ちなかった
// 変異のうち、動きが変わるものだけをここで固定する。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from './anchor';
import { createAnchorEntry, normalizeSeries } from './anchor-series';
import { createBasicAttributes, createColorInfo } from './attributes';
import { createCoordinate } from './coordinate';
import { createLeafFeature, type Feature } from './feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from './ids';
import { createShape, createTerritoryRing } from './ring';
import { getCalendar } from './time/calendar';
import { timePointYear } from './time/time-point';
import { createVertex, createVertexStore, type Vertex } from './vertex';
import { createMergeVertexReuseCheck, createVertexReuseCheck } from './vertex-reuse';

const CAL = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const v = (id: string, lon: number, lat: number): Vertex =>
  createVertex(asVertexId(id), createCoordinate(lon, lat));

function series(anchors: readonly (readonly [number, readonly Vertex[], (readonly Feature[])?])[]) {
  return normalizeSeries(
    anchors.map(([year, vertices, features], i) =>
      createAnchorEntry(
        createAnchor(
          asAnchorId(`a-${String(year)}`),
          createAnchorSnapshot(features ?? [], createVertexStore(vertices)),
        ),
        timePointYear(year),
        i + 1 < anchors.length ? timePointYear(anchors[i + 1]![0]) : null,
      ),
    ),
    CAL,
  );
}

describe('vertex-reuse の境目（M17）', () => {
  it('呼び名の変更が確定する年ちょうどなら、旧番号は使い回せる', () => {
    // 1000 年に a3 を a3m へ動かし、1000 年に分ける。変更は確定の年より
    // 後ろではないので、新しい片が a3 を使い回しても後の動きに
    // 付いて行く形にはならない（後ろの錨が引くのは a3m だけ）。
    const histories = [
      { series: series([[0, [v('a3', 0, 10)]], [1000, [v('a3m', -1, 11)]], [2000, [v('a3m', -1, 11)]]]) },
    ];
    const marks = [
      { at: timePointYear(1000), from: asVertexId('a3'), to: asVertexId('a3m'), trackedBefore: null },
    ] as const;
    const check = createVertexReuseCheck(histories, timePointYear(1000), CAL, marks);
    expect(check(v('a3', 0, 10))).toBe(true);
  });

  it('結合では、後ろの錨が地物の参照だけで引く id（体が無い）も使い回す', () => {
    // 1000 年の錨の体の表に p は無く、地物の輪だけが p を引く。
    // 別の座標の体が後ろに無いので、結合の結果は p を使い回してよい。
    const feature = createLeafFeature(
      asFeatureId('C'),
      createBasicAttributes('C', 0, 3000),
      COLOR,
      createShape([createTerritoryRing(asRingId('C-r'), [asVertexId('p'), asVertexId('x'), asVertexId('y')])]),
      {},
    );
    const histories = [
      { series: series([[0, [v('p', 1, 1)]], [1000, [v('x', 0, 0), v('y', 1, 0)], [feature]]]) },
    ];
    const check = createMergeVertexReuseCheck(histories, timePointYear(500), CAL);
    expect(check(v('p', 1, 1), true)).toBe(true);
  });

  it('結合では、確定する年ちょうどの錨の体は後ろの体として数えない', () => {
    // 500 年（確定する年）の錨では p が (7,7)、1000 年では元の (1,1)。
    // 後ろの体は 1000 年のものだけなので、(1,1) の p は使い回せる。
    const histories = [
      { series: series([[0, [v('p', 1, 1)]], [500, [v('p', 7, 7)]], [1000, [v('p', 1, 1)]]]) },
    ];
    const check = createMergeVertexReuseCheck(histories, timePointYear(500), CAL);
    expect(check(v('p', 1, 1), true)).toBe(true);
  });
});
