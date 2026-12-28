// 「元の頂点の id を新しい持ち主が使い回してよいか」の判定（B136 の修正に対する GPT の審査の指摘。3
// 回目の審査で「後ろの錨のどれかがその id を引いていれば、座標が同じでも使い回さない」という
// 方針にした）。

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
import { REUSE_ALWAYS, createMergeVertexReuseCheck, createVertexReuseCheck, seedFromGroups } from './vertex-reuse';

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
    const g = createAggregateFeature(gId, createBasicAttributes('G', 0, 3000), COLOR);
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

  it('同じ年に動かしてから吸着した角は、古い年で分けた新しい片が旧番号を使い回せる（止める指摘3）', () => {
    // 面 A の角 a3 (0,10) を 2000 年に a3m (-1,11) へ動かし、同じ 2000 年に面 B の角 b2 (-5,15) へ
    // 吸着した。2000 年の記録が参照するのは b2 だけで、途中の a3m はどの記録も参照していない。1000
    // 年に分けた新しい片が a3 を使い回せば a3 → a3m → b2 と追従し、B と角を共有し続ける。使い
    // 回せないと新しい番号の角が (0,10) に取り残され、共有が切れる。
    const histories = [
      { series: series([[0, [v('a3', 0, 10)]], [2000, [v('b2', -5, 15)]]]) },
      { series: series([[0, [v('b2', -5, 15)]], [2000, [v('b2', -5, 15)]]]) },
    ];
    const marks = [
      { at: timePointYear(2000), from: asVertexId('a3'), to: asVertexId('a3m'), trackedBefore: null },
      { at: timePointYear(2000), from: asVertexId('a3m'), to: asVertexId('b2') },
    ] as const;
    const check = createVertexReuseCheck(histories, timePointYear(1000), CAL, marks);
    expect(check(v('a3', 0, 10))).toBe(true);
  });

  it('動かした先の新しい番号を新しい年の記録が引いていれば、旧番号は使い回せない（止める指摘2）', () => {
    // 2000 年に a3 を a3m へ動かしただけで吸着は無い。1000 年に分けた新しい片が a3 を使い回すと、
    // その角だけ元の面の動きに追従して片が崩れる。
    const histories = [{ series: series([[0, [v('a3', 0, 10)]], [2000, [v('a3m', -1, 11)]]]) }];
    const marks = [
      { at: timePointYear(2000), from: asVertexId('a3'), to: asVertexId('a3m'), trackedBefore: null },
    ] as const;
    const check = createVertexReuseCheck(histories, timePointYear(1000), CAL, marks);
    expect(check(v('a3', 0, 10))).toBe(false);
  });

  it('吸着した後の年に元の頂点へ戻る角は、戻った年からの記録が引いていても使い回せる（B996）', () => {
    const [Y, D2] = [timePointYear, asVertexId('d2')];
    const marks = [
      { at: Y(1800), from: D2, to: asVertexId('y') },
      { at: Y(1900), from: asVertexId('y'), to: D2, undoesSnap: true },
    ] as const;
    const reusable = (rows: Parameters<typeof series>[0], used = marks as Parameters<typeof createVertexReuseCheck>[3], year = 1200) =>
      createVertexReuseCheck([{ series: series(rows) }], Y(year), CAL, used)(v('d2', 20, 10));
    const [before, snapped, back] = [[1000, [v('d2', 20, 10)]], [1800, [v('y', 22, 12)]], [1900, [v('d2', 20, 10)]]] as const;
    expect(reusable([before, snapped, back])).toBe(true);
    // 吸着より前の記録が参照している・戻った後に別の座標にある・すでに吸着した年を過ぎている・戻る記録が
    // 無い。
    expect(reusable([before, [1750, [v('d2', 20, 10)]], snapped, back])).toBe(false);
    expect(reusable([before, snapped, back, [2000, [v('d2', 25, 10)]]])).toBe(false);
    expect(reusable([before, snapped, back], marks, 1850)).toBe(false);
    expect(reusable([before, snapped, back], marks.slice(0, 1))).toBe(false);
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

describe('createMergeVertexReuseCheck', () => {
  const at = timePointYear(500);

  it('後ろの錨に出てくる id も、体が同じ座標なら使い回す', () => {
    const check = createMergeVertexReuseCheck([{ series: series([[0, [v('p', 1, 1)]], [1000, [v('p', 1, 1)]]]) }], at, CAL);
    expect(check(v('p', 1, 1), true)).toBe(true);
  });

  it('後ろの錨が同じ id を別の座標で持つなら使い回さない（座標が後で戻る形も）', () => {
    const histories = [{ series: series([[0, [v('p', 1, 1)]], [1000, [v('p', 2, 1)]], [2000, [v('p', 1, 1)]]]) }];
    expect(createMergeVertexReuseCheck(histories, at, CAL)(v('p', 1, 1), true)).toBe(false);
  });

  it('後ろの錨の体が、初めは同じ座標でも、より後ろで別の座標になるなら使い回さない', () => {
    const histories = [{ series: series([[0, [v('p', 1, 1)]], [1000, [v('p', 1, 1)]], [2000, [v('p', 2, 1)]]]) }];
    expect(createMergeVertexReuseCheck(histories, at, CAL)(v('p', 1, 1), true)).toBe(false);
  });

  it('同じ座標に別の id が重なる角は、後ろの錨に出てくれば使い回さない', () => {
    const histories = [{ series: series([[0, [v('p', 1, 1), v('q', 1, 1)]], [1000, [v('p', 1, 1)]]]) }];
    const check = createMergeVertexReuseCheck(histories, at, CAL);
    expect(check(v('p', 1, 1), false)).toBe(false);
    expect(seedFromGroups(new Map([['k', [v('p', 1, 1), v('q', 1, 1)]]]), check).reuse.size).toBe(0);
    expect(seedFromGroups(new Map([['k', [v('p', 1, 1)]]]), check).reuse.size).toBe(1);
  });
});
