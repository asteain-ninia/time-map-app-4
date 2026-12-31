// 変異検査で見つかった、未テストの分岐（`rewriteWithoutBreaks` の外し方と `insertIntoDividedEdges`
// の一周の輪・開いた線・体の無い頂点）を固定する。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature, createLineFeature, referencedVertexIds, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { CAL } from '../persistence/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { createHoleRing, createShape, createTerritoryRing, POLE_SIDE } from '../ring';
import { timePointYear as Y } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { insertCollinearVertex, LEFTOVER } from './shape-neutral-vertex';

const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), createCoordinate(lon, lat));

interface Record {
  readonly start: number;
  readonly end?: number | null;
  readonly feature: Feature;
  readonly bodies: readonly Vertex[];
}

function hist(id: string, ...records: readonly Record[]): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: {
      entries: records.map((r, i) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`${id}-${String(r.start)}-${String(i)}`),
            createAnchorSnapshot([r.feature], createVertexStore(r.bodies))),
          Y(r.start), r.end === undefined ? (records[i + 1] === undefined ? null : Y(records[i + 1]!.start)) : r.end === null ? null : Y(r.end)),
      ),
    },
  };
}

const leaf = (id: string, ring: readonly Vertex[], circling = false): Feature =>
  createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 9999), COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), ring.map((x) => x.id),
      undefined, circling ? POLE_SIDE.South : undefined)]));

const idsAt = (histories: readonly FeatureHistory[], id: string, start: number): string[] =>
  histories.find((h) => h.featureId === asFeatureId(id))!.series.entries
    .filter((e) => e.start.year === start)
    .flatMap((e) => e.anchor.snapshot.features.flatMap(referencedVertexIds)).map(String);

describe('後の錨だけに入れるとき、壊れる錨を外して残りへ入れる', () => {
  // K の東の辺 s1(10,0)–s2(10,10) の途中 m(10,5) を、1500 年より新しい歴史の錨だけへ入れる。1600
  // 年は W が存在しないので入る。1700 年は同じ境界を別の頂点で引く W が存在するので、K へだけ
  // 入れると T 字ができる。1000 年の歴史の錨は対象ではないので入らない。
  const [k0, s1, s2, k3] = [v('k0', 0, 0), v('s1', 10, 0), v('s2', 10, 10), v('k3', 0, 10)];
  const ring = [k0, s1, s2, k3];
  const wRing = [v('w0', 10, 0), v('w1', 20, 0), v('w2', 20, 10), v('w3', 10, 10)];
  const histories = [
    hist('K',
      { start: 1000, feature: leaf('K', ring), bodies: ring },
      { start: 1600, feature: leaf('K', ring), bodies: ring },
      { start: 1700, feature: leaf('K', ring), bodies: ring }),
    hist('W', { start: 1700, end: 1800, feature: leaf('W', wRing), bodies: wRing }),
  ];

  it('T 字ができる 1700 年の錨を外し、1600 年へだけ入れる', () => {
    const r = insertCollinearVertex(histories, { a: new Set([s1.id]), b: new Set([s2.id]) },
      [v('m', 10, 5)], Y(1500), CAL, () => true, 'later');
    expect(r.applied).toBe(true);
    expect(idsAt(r.histories, 'K', 1000)).not.toContain('m');
    expect(idsAt(r.histories, 'K', 1600)).toEqual(['k0', 's1', 'm', 's2', 'k3']);
    expect(idsAt(r.histories, 'K', 1700)).not.toContain('m');
    expect(idsAt(r.histories, 'W', 1700)).not.toContain('m');
  });
});

describe('後の錨だけに入れるとき、領土リングを壊す錨には入れない', () => {
  // 斜辺 s1(0,0)–s2(3,1) の線から目盛り未満だけ外れた m。1500 年の A は外周の斜辺に
  // 穴の辺 s1–s2 が接する形で、穴へ m を入れると穴が外周からはみ出す。
  const s1 = v('s1', 0, 0);
  const s2 = v('s2', 3, 1);
  const a1000 = [s1, s2, v('a2', 3, -4), v('a3', 0, -4)];
  const outer = [v('p', -3, -1), v('q', 6, 2), v('a4', 6, -4), v('a5', -3, -4)];
  const hole = [s1, s2, v('h', 1.5, -2)];
  const a1500 = createLeafFeature(asFeatureId('A'), createBasicAttributes('A', 0, 9999), COLOR,
    createShape([
      createTerritoryRing(asRingId('A-outer'), outer.map((x) => x.id)),
      createHoleRing(asRingId('A-hole'), hole.map((x) => x.id), asRingId('A-outer')),
    ]));
  const histories = [
    hist('A',
      { start: 1000, feature: leaf('A', a1000), bodies: a1000 },
      { start: 1500, feature: a1500, bodies: [...outer, ...hole] }),
  ];

  it('壊れる 1500 年の穴には入れず、対象でない 1000 年にも入れない', () => {
    const r = insertCollinearVertex(histories, { a: new Set([s1.id]), b: new Set([s2.id]) },
      [v('m', 2, 0.6666667)], Y(1300), CAL, () => true, 'later');
    expect(r.applied).toBe(true);
    expect(r.leftover).toBe(LEFTOVER.TJunction);
    expect(idsAt(r.histories, 'A', 1000)).not.toContain('m');
    expect(idsAt(r.histories, 'A', 1500)).not.toContain('m');
  });
});

describe('分かれた辺への挿入と一周の輪・開いた線・体の無い頂点', () => {
  // 東の面 E が西の辺 a(0,0)–b(0,20) を引く。m(0,4) を入れる。
  const [a, b, c, d] = [v('a', 0, 0), v('b', 0, 20), v('c', 10, 20), v('d', 10, 0)];
  const n0 = v('n0', 0, 8);
  const m = v('m', 0, 4);
  const insert = (histories: readonly FeatureHistory[]) =>
    insertCollinearVertex(histories, { a: new Set([a.id]), b: new Set([b.id]) }, [m], Y(1200), CAL);

  it('3 点以上の一周の輪で分かれた辺にも入れる', () => {
    const circling = [a, n0, v('e1', 120, 8), v('e2', -120, 8)];
    const e = hist('E',
      { start: 1000, feature: leaf('E', [a, b, c, d]), bodies: [a, b, c, d] },
      { start: 1600, feature: leaf('E', circling, true), bodies: circling });
    const r = insert([e]);
    expect(idsAt(r.histories, 'E', 1000)).toContain('m');
    expect(idsAt(r.histories, 'E', 1600)).toEqual(['a', 'm', 'n0', 'e1', 'e2']);
  });

  it('2 点の一周の輪は見ない（入れた後に長い辺を割る仕上げが要る）', () => {
    const circling = [a, n0];
    const e = hist('E',
      { start: 1000, feature: leaf('E', [a, b, c, d]), bodies: [a, b, c, d] },
      { start: 1600, feature: leaf('E', circling, true), bodies: circling });
    const r = insert([e]);
    expect(idsAt(r.histories, 'E', 1000)).toContain('m');
    expect(idsAt(r.histories, 'E', 1600)).toEqual(['a', 'n0']);
  });

  it('開いた線の最後と最初の間には辺が無いので、そこを通る線に乗っても入れない', () => {
    // 1600 年の E は線 x(0,8)–y(5,8)–z(5,0)–w(0,0)。m は存在しない辺 w–x の上に乗る。隣の W は
    // 辺 w–x を引くが、辺 a–b を引く地物から見つけた分かれた辺ではないので入らない。
    const [x, y, z, w] = [v('x', 0, 8), v('y', 5, 8), v('z', 5, 0), v('w', 0, 0)];
    const line = createLineFeature(asFeatureId('E'), createBasicAttributes('E', 0, 9999), pointLineColorOf(COLOR),
      [x, y, z, w].map((p) => p.id));
    const e = hist('E',
      { start: 1000, feature: leaf('E', [a, b, c, d]), bodies: [a, b, c, d] },
      { start: 1600, feature: line, bodies: [x, y, z, w] });
    const wRing = [w, x, v('w1', -5, 8), v('w0', -5, 0)];
    const west = hist('W', { start: 1600, feature: leaf('W', wRing), bodies: wRing });
    const r = insert([e, west]);
    expect(idsAt(r.histories, 'E', 1000)).toContain('m');
    expect(idsAt(r.histories, 'E', 1600)).toEqual(['x', 'y', 'z', 'w']);
    expect(idsAt(r.histories, 'W', 1600)).not.toContain('m');
  });

  it('輪が引く頂点の体が頂点表に無くても、その辺を飛ばしてほかの辺へ入れる', () => {
    // 1600 年の輪は a–n0–n1–n2–n3–b–c–d だが n1 の体が頂点表に無い。
    const [n1, n2, n3] = [v('n1', 4, 8), v('n2', 4, 12), v('n3', 0, 12)];
    const notched = [a, n0, n1, n2, n3, b, c, d];
    const e = hist('E',
      { start: 1000, feature: leaf('E', [a, b, c, d]), bodies: [a, b, c, d] },
      { start: 1600, feature: leaf('E', notched), bodies: notched.filter((p) => p.id !== n1.id) });
    const r = insert([e]);
    expect(idsAt(r.histories, 'E', 1600)).toEqual(['a', 'm', 'n0', 'n1', 'n2', 'n3', 'b', 'c', 'd']);
  });
});
