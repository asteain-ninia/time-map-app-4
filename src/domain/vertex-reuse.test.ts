// 「元の頂点の id を新しい持ち主が使い回してよいか」の判定（B136 の直しへの GPT の審査の指摘）。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from './anchor';
import { createAnchorEntry, normalizeSeries } from './anchor-series';
import { createCoordinate } from './coordinate';
import { asAnchorId, asVertexId } from './ids';
import { getCalendar } from './time/calendar';
import { timePointYear } from './time/time-point';
import { createVertex, createVertexStore, type Vertex } from './vertex';
import { REUSE_ALWAYS, createVertexReuseCheck } from './vertex-reuse';

const CAL = getCalendar('gregorian');
const v = (id: string, lon: number, lat: number): Vertex =>
  createVertex(asVertexId(id), createCoordinate(lon, lat));

function series(anchors: readonly (readonly [number, readonly Vertex[]])[]) {
  return normalizeSeries(
    anchors.map(([year, vertices], i) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`a-${String(year)}`), createAnchorSnapshot([], createVertexStore(vertices))),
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

  it('後ろの錨で同じ id が別の座標を持てば使い回せない（どの履歴でも）', () => {
    const histories = [
      { series: series([[0, [v('p', 1, 1)]], [1000, [v('p', 5, 1)]]]) },
      { series: series([[0, [v('q', 2, 2)]], [1200, [v('q', 2, 2)]]]) },
    ];
    const check = createVertexReuseCheck(histories, timePointYear(500), CAL);
    expect(check(v('p', 1, 1))).toBe(false);
    expect(check(v('q', 2, 2))).toBe(true);
  });

  it('確定する年より前（同じ年を含む）の錨は見ない', () => {
    const histories = [{ series: series([[0, [v('p', 1, 1)]], [500, [v('p', 7, 7)]]]) }];
    const check = createVertexReuseCheck(histories, timePointYear(500), CAL);
    expect(check(v('p', 1, 1))).toBe(true);
  });

  it('量子化の目盛りの中の差は同じ座標と見る', () => {
    const histories = [{ series: series([[0, [v('p', 1, 1)]], [1000, [v('p', 1 + 1e-9, 1)]]]) }];
    const check = createVertexReuseCheck(histories, timePointYear(500), CAL);
    expect(check(v('p', 1, 1))).toBe(true);
  });

  it('REUSE_ALWAYS は常に真', () => {
    expect(REUSE_ALWAYS(v('p', 1, 1))).toBe(true);
  });
});
