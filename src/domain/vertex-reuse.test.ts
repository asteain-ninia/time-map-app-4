// 「元の頂点の id を新しい持ち主が使い回してよいか」の判定（B136 の直しへの GPT の審査の指摘。
// 3 回目の審査で「後ろの錨のどれかがその id を引いていれば、座標が同じでも使い回さない」に倒した）。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from './anchor';
import { createAnchorEntry, normalizeSeries } from './anchor-series';
import { createBasicAttributes, createColorInfo } from './attributes';
import { createCoordinate } from './coordinate';
import { createAggregateFeature, createLeafFeature, type Feature } from './feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from './ids';
import { createShape, createTerritoryRing } from './ring';
import { getCalendar } from './time/calendar';
import { timePointYear } from './time/time-point';
import { createVertex, createVertexStore, type Vertex } from './vertex';
import { REUSE_ALWAYS, createVertexReuseCheck, seedFromGroups } from './vertex-reuse';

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

describe('createVertexReuseCheck', () => {
  it('後ろの錨に同じ id が無ければ使い回せる', () => {
    const check = createVertexReuseCheck([{ series: series([[0, [v('p', 1, 1)]]]) }], timePointYear(500), CAL);
    expect(check(v('p', 1, 1))).toBe(true);
    expect(check(v('q', 9, 9))).toBe(true);
  });

  it('後ろの錨のどれかが同じ id を引いていれば、座標が同じでも使い回せない（どの履歴でも）', () => {
    const histories = [
      { series: series([[0, [v('p', 1, 1)]], [1000, [v('p', 5, 1)]]]) },
      { series: series([[0, [v('q', 2, 2)]], [1200, [v('q', 2, 2)]]]) },
      { series: series([[0, [v('r', 3, 3)]], [800, [v('r', 3, 3)]], [900, [v('r', 3, 3)]]]) },
    ];
    const check = createVertexReuseCheck(histories, timePointYear(500), CAL);
    expect(check(v('p', 1, 1))).toBe(false);
    expect(check(v('q', 2, 2))).toBe(false);
    expect(check(v('r', 3, 3))).toBe(false);
    expect(check(v('s', 4, 4))).toBe(true);
  });

  it('集約地物の錨に埋まった子が引く id も見る（体の表に無くても地物の参照で拾う）', () => {
    const gId = asFeatureId('G');
    const child = createLeafFeature(
      asFeatureId('C'),
      createBasicAttributes('C', 0, 3000),
      COLOR,
      createShape([createTerritoryRing(asRingId('C-r'), [asVertexId('p'), asVertexId('x'), asVertexId('y')])]),
      { parentId: gId },
    );
    const g = createAggregateFeature(gId, createBasicAttributes('G', 0, 3000), COLOR, [child.id]);
    // 1000 年の錨の体の表には p が無い（壊れた記録）が、子の輪が p を引く。
    const histories = [{ series: series([[0, [v('p', 1, 1)]], [1000, [v('x', 0, 0), v('y', 1, 0)], [g, child]]]) }];
    const check = createVertexReuseCheck(histories, timePointYear(500), CAL);
    expect(check(v('p', 1, 1))).toBe(false);
  });

  it('確定する年より前（同じ年を含む）の錨は見ない', () => {
    const histories = [{ series: series([[0, [v('p', 1, 1)]], [500, [v('p', 7, 7)]]]) }];
    const check = createVertexReuseCheck(histories, timePointYear(500), CAL);
    expect(check(v('p', 1, 1))).toBe(true);
  });

  it('REUSE_ALWAYS は常に真', () => {
    expect(REUSE_ALWAYS(v('p', 1, 1))).toBe(true);
  });
});

describe('seedFromGroups', () => {
  it('同じ座標の組は、全部が使い回せるときだけ先の 1 つを種にする', () => {
    const later = new Set(['q']);
    const reusable = (x: Vertex): boolean => !later.has(String(x.id));
    const byKey = new Map<string, Vertex[]>([
      ['k1', [v('p', 0, 0), v('q', 0, 0)]], // q が後ろに出てくる → 組ごと種にしない
      ['k2', [v('r', 5, 5), v('s', 5, 5)]], // 全部使い回せる → 先の r
      ['k3', [v('t', 9, 9)]],
      ['k4', [v('u', 0.123456789, 0)]], // 目盛りの外の体 → 使い回さない（作り直す）
    ]);
    const seed = seedFromGroups(byKey, reusable).reuse;
    expect(seed.has('k1')).toBe(false);
    expect(seed.get('k2')?.id).toBe(asVertexId('r'));
    expect(seed.get('k3')?.id).toBe(asVertexId('t'));
    expect(seed.has('k4')).toBe(false);
  });
});
