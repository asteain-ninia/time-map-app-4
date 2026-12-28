// 形を変えない頂点挿入の処理（`insertCollinearVertex`）は、辺 a–b を途中の頂点で分けて参照する歴史の錨へも頂点を
// 挿入する（B732）。分割・穴あけの切り口、重なりの解決で削った角、直轄領の交点が、この処理を通る。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature, referencedVertexIds } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { CAL } from '../persistence/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear as Y } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { insertCollinearVertex } from './shape-neutral-vertex';

const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), createCoordinate(lon, lat));

/** 面情報 1 つの記録。`[始まりの年, 輪, 輪のほかに頂点表が持つ頂点]` を古い順に書く。 */
function hist(id: string, ...records: readonly (readonly [number, readonly Vertex[], (readonly Vertex[])?])[]): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: {
      entries: records.map(([year, ring, extra = []], i) => {
        const feature = createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 9999), COLOR,
          createShape([createTerritoryRing(asRingId(`${id}-r`), ring.map((x) => x.id))]));
        const next = records[i + 1];
        return createAnchorEntry(
          createAnchor(asAnchorId(`${id}-${String(year)}`), createAnchorSnapshot([feature], createVertexStore([...ring, ...extra]))),
          Y(year), next === undefined ? null : Y(next[0]));
      }),
    },
  };
}

// 東の面 E が、西の辺 a(0,0)–b(0,20) を 1000 年から引く。1600 年は (0,8)–(0,12) の所を別の面に削られている。
const [a, b, c, d] = [v('a', 0, 0), v('b', 0, 20), v('c', 10, 20), v('d', 10, 0)];
const [n0, n1, n2, n3] = [v('n0', 0, 8), v('n1', 4, 8), v('n2', 4, 12), v('n3', 0, 12)];
const NOTCHED = [a, n0, n1, n2, n3, b, c, d];
const E = hist('E', [1000, [a, b, c, d]], [1600, NOTCHED]);
const m = v('m', 0, 4);
const k = v('k', 0, 15);

const insert = (histories: readonly FeatureHistory[], vertices: readonly Vertex[], year = 1200) =>
  insertCollinearVertex(histories, { a: new Set([a.id]), b: new Set([b.id]) }, vertices, Y(year), CAL);
const idsOf = (histories: readonly FeatureHistory[], id: string, year: number): string[] =>
  histories.find((h) => h.featureId === asFeatureId(id))!.series.entries
    .filter((e) => JSON.stringify(e.start) === JSON.stringify(Y(year)))
    .flatMap((e) => e.anchor.snapshot.features.flatMap(referencedVertexIds)).map(String);

describe('辺が途中の頂点で分かれた歴史の錨へも頂点を入れる（B732）', () => {
  it('より新しい年に辺の一部が削られていても、残った辺に乗る頂点は入る。歴史の錨は増えない', () => {
    const r = insert([E], [m, k]);
    expect(idsOf(r.histories, 'E', 1000)).toEqual(['a', 'm', 'k', 'b', 'c', 'd']);
    expect(idsOf(r.histories, 'E', 1600)).toEqual(['a', 'm', 'n0', 'n1', 'n2', 'n3', 'k', 'b', 'c', 'd']);
    expect(r.histories[0]!.series.entries).toHaveLength(2);
  });

  it('分かれた同じ辺に 2 つ乗るときは、辺に沿った順に入る', () => {
    const r = insert([E], [m, v('m2', 0, 2)]);
    expect(idsOf(r.histories, 'E', 1600).slice(0, 4)).toEqual(['a', 'm2', 'm', 'n0']);
  });

  it('より古い年に辺が分かれていても入る', () => {
    const old = hist('E', [1000, NOTCHED], [1600, [a, b, c, d]]);
    expect(idsOf(insert([old], [m], 1700).histories, 'E', 1000)).toContain('m');
  });

  it('より古い年に同じ境を別の id の長い辺で引いていても、その年の隣と一緒に入る', () => {
    // 1000 年の E は、同じ西の境を (0,-5)–(0,20) の 1 本の辺で引き、W と共有する。W は 1200 年には存在しない。
    const [s, t] = [v('s', 0, -5), v('t', 0, 20)];
    const old = hist('E', [1000, [s, t, v('c0', 10, 20), v('d0', 10, -5)]], [1200, [a, b, c, d]]);
    const w = hist('W', [1000, [s, t, v('w1', -5, 20), v('w0', -5, -5)]], [1100, [v('x0', -9, 0), v('x1', -8, 0), v('x2', -8, 1)]]);
    const r = insert([old, w], [m]);
    expect(idsOf(r.histories, 'E', 1000)).toEqual(['s', 'm', 't', 'c0', 'd0']);
    expect(idsOf(r.histories, 'W', 1000)).toEqual(['s', 'm', 't', 'w1', 'w0']);
    expect(r.histories[1]!.series.entries[1]).toBe(w.series.entries[1]);
  });

  it('分かれた辺を同じ頂点で引く隣にも入る', () => {
    const w = hist('W', [1600, [a, n0, v('w1', -5, 8), v('w0', -5, 0)]]);
    const r = insert([E, w], [m]);
    expect(idsOf(r.histories, 'E', 1600)).toContain('m');
    expect(idsOf(r.histories, 'W', 1600)).toEqual(['a', 'm', 'n0', 'w1', 'w0']);
  });

  it('同じ境を別の頂点で引く隣が居る年には、片方にだけ入れない', () => {
    const w = hist('W', [1600, [v('x0', 0, 0), v('x1', 0, 8), v('w1', -5, 8), v('w0', -5, 0)]]);
    const r = insert([E, w], [m]);
    expect(idsOf(r.histories, 'E', 1000)).toContain('m');
    expect(idsOf(r.histories, 'E', 1600)).not.toContain('m');
    expect(idsOf(r.histories, 'W', 1600)).not.toContain('m');
  });

  it('その年に別の座標にある頂点は入れない（B198 の (イ)）', () => {
    // 角 m は 1600 年に (−3,4) へ動く。
    const mover = hist('X', [1200, [m, v('x1', -5, 0), v('x2', -5, 8)]], [1600, [v('m', -3, 4), v('x1', -5, 0), v('x2', -5, 8)]]);
    const before = insert([hist('E', [1000, [a, b, c, d]], [1500, NOTCHED], [1600, NOTCHED])], [m]);
    expect(idsOf(before.histories, 'E', 1600)).toContain('m');
    const r = insert([hist('E', [1000, [a, b, c, d]], [1500, NOTCHED], [1600, NOTCHED]), mover], [m]);
    expect(idsOf(r.histories, 'E', 1500)).toContain('m');
    expect(idsOf(r.histories, 'E', 1600)).not.toContain('m');
  });

  it('その年の輪が頂点を 1 点で横切るだけなら入れない', () => {
    // 1600 年の E は、西の辺が (−4,4)–(4,4) を通る別の形になっている。
    const moved = hist('E', [1000, [a, b, c, d]], [1600, [v('p', -4, 4), v('q', 4, 4), v('r', 4, -4), v('s', -4, -4)]]);
    expect(idsOf(insert([moved], [m]).histories, 'E', 1600)).not.toContain('m');
  });

  it('分かれた辺の端から目盛り 3 つ以内の頂点は入れない（目盛りほどの長さの辺を作らない）', () => {
    const near = v('near', 0, 7.9999998);
    const r = insert([E], [near]);
    expect(idsOf(r.histories, 'E', 1000)).toContain('near');
    expect(idsOf(r.histories, 'E', 1600)).not.toContain('near');
  });
});
