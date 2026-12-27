// shared-edge-insert.ts の変異検査で残った判定を固定する検査。一周の輪の辺へ頂点を入れた後の後処理
// （半周以上の辺を分割する）、分割した点をほかの面へ配る処理、動かない頂点の一覧、辺の両端が不明な
// 場合に入れない処理、領土リングを壊す歴史の錨へのガードを確認する。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature, createLineFeature, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type VertexId } from '../ids';
import { CAL } from '../persistence/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { createHoleRing, createShape, createTerritoryRing, POLE_SIDE, type Ring } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import {
  applyEdgeInsertToHistories,
  insertVertexIntoAreaEdge,
  shareAlongBorders,
  shareSplitVertices,
  tryInsertAreaVerticesTogether,
  unmovingVerticesAt,
  type StoredFace,
} from './shared-edge-insert';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const vid = (s: string): VertexId => asVertexId(s);
const v = (id: string, lon: number, lat: number): Vertex => createVertex(vid(id), createCoordinate(lon, lat));

const leaf = (id: string, rings: readonly Ring[]): Feature =>
  createLeafFeature(asFeatureId(id), createBasicAttributes(`${id}国`, 0, 100), COLOR, createShape(rings));
const ringOf = (id: string, ids: readonly string[], circling = false): Ring =>
  createTerritoryRing(asRingId(`${id}-r`), ids.map(vid), undefined, circling ? POLE_SIDE.North : undefined);
const simpleLeaf = (id: string, ids: readonly string[], circling = false): Feature => leaf(id, [ringOf(id, ids, circling)]);

interface AnchorSpec {
  readonly year: number;
  readonly vertices: readonly Vertex[];
  readonly features?: readonly Feature[];
}

function history(id: string, anchors: readonly AnchorSpec[], feature: Feature): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      anchors.map(({ year, vertices, features }) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`${id}-${String(year)}`), createAnchorSnapshot(features ?? [feature], createVertexStore(vertices))),
          timePointYear(year),
          null,
        ),
      ),
      CAL,
    ),
  };
}

function ringsAt(histories: readonly FeatureHistory[], id: string, year: number): readonly (readonly string[])[] {
  const h = histories.find((x) => x.featureId === asFeatureId(id))!;
  const r = resolveAt(h.series, timePointYear(year), CAL);
  if (r.kind !== 'present') throw new Error('no snapshot');
  return r.entry.anchor.snapshot.features.flatMap((f) =>
    f.kind === 'leaf' ? f.shape.rings.map((ring) => ring.vertexIds.map(String)) : [],
  );
}

const mintFrom = (prefix: string): (() => VertexId) => {
  let n = 0;
  return () => vid(`${prefix}${String(n++)}`);
};

describe('unmovingVerticesAt: 動かない頂点だけを、効いている年のものを先に集める', () => {
  it('年で動く頂点と線情報の頂点は入れず、同じ場所に居続ける頂点は入れる', () => {
    const a = simpleLeaf('A', ['a', 'b', 'c']);
    const line = createLineFeature(asFeatureId('L'), createBasicAttributes('L', 0, 100), COLOR, [vid('z'), vid('y')]);
    const histories = [
      history(
        'A',
        [
          { year: 0, vertices: [v('a', 0, 0), v('b', 10, 0), v('c', 10, 10), v('z', 30, 30), v('y', 40, 30)], features: [a, line] },
          { year: 2000, vertices: [v('a', 0, 5), v('b', 10, 0), v('c', 10, 10)] },
        ],
        a,
      ),
    ];
    const out = unmovingVerticesAt(histories, timePointYear(0), CAL);
    expect(out.get('10,0')).toBe(vid('b'));
    expect(out.get('10,10')).toBe(vid('c'));
    expect([...out.values()]).not.toContain(vid('a'));
    expect([...out.values()]).not.toContain(vid('z'));
  });

  it('同じ場所の頂点が2つあるときは、その年に効いている錨の頂点を使う', () => {
    // F2 を先に置く。効いている年（0 年）に居るのは F1 の x だけなので、x が選ばれる。
    const f2 = simpleLeaf('F2', ['y', 'f2a', 'f2b']);
    const f1 = simpleLeaf('F1', ['x', 'f1a', 'f1b']);
    const histories = [
      history('F2', [{ year: 2000, vertices: [v('y', 5, 5), v('f2a', 15, 5), v('f2b', 15, 15)] }], f2),
      history('F1', [{ year: 0, vertices: [v('x', 5, 5), v('f1a', -5, 5), v('f1b', -5, 15)] }], f1),
    ];
    expect(unmovingVerticesAt(histories, timePointYear(0), CAL).get('5,5')).toBe(vid('x'));
  });
});

describe('一周の輪の辺へ頂点を入れる', () => {
  const circlingHistories = (): FeatureHistory[] => {
    const p = simpleLeaf('P', ['a', 'b'], true);
    return [history('P', [{ year: 0, vertices: [v('a', 0, 60), v('b', 120, 60)] }], p)];
  };

  it('採番があれば、入れた後に残った半周以上の辺を割って体の記録も足す', () => {
    const out = insertVertexIntoAreaEdge(
      circlingHistories(),
      { startVertexId: vid('a'), endVertexId: vid('b'), way: { eastward: true, long: false } },
      v('s', 60, 60),
      timePointYear(0),
      CAL,
      undefined,
      mintFrom('m'),
    );
    expect(ringsAt(out, 'P', 0)).toEqual([['a', 's', 'b', 'm0']]);
    const snap = out[0]!.series.entries[0]!.anchor.snapshot;
    expect(snap.vertices.byId.get(vid('m0'))?.coordinate).toEqual(createCoordinate(-120, 60));
  });

  it('採番が無ければ割らない。進み方が無ければ、採番があっても割った点を配らない', () => {
    const noMint = insertVertexIntoAreaEdge(
      circlingHistories(),
      { startVertexId: vid('a'), endVertexId: vid('b'), way: { eastward: true, long: false } },
      v('s', 60, 60),
      timePointYear(0),
      CAL,
    );
    expect(ringsAt(noMint, 'P', 0)).toEqual([['a', 's', 'b']]);
    const noWay = insertVertexIntoAreaEdge(
      circlingHistories(),
      { startVertexId: vid('a'), endVertexId: vid('b') },
      v('s', 60, 60),
      timePointYear(0),
      CAL,
      undefined,
      mintFrom('m'),
    );
    expect(ringsAt(noWay, 'P', 0)).toEqual([['a', 's', 'b']]);
  });

  it('割った点は、同じ境を持つほかの面の辺にも入る', () => {
    const p = simpleLeaf('P', ['a', 'b'], true);
    const q = simpleLeaf('Q', ['d', 'e', 'e2', 'd2']);
    const histories = [
      history('P', [{ year: 0, vertices: [v('a', 0, 60), v('b', 120, 60)] }], p),
      history('Q', [{ year: 0, vertices: [v('d', -150, 60), v('e', -90, 60), v('e2', -90, 40), v('d2', -150, 40)] }], q),
    ];
    const out = insertVertexIntoAreaEdge(
      histories,
      { startVertexId: vid('a'), endVertexId: vid('b'), way: { eastward: true, long: false } },
      v('s', 60, 60),
      timePointYear(0),
      CAL,
      undefined,
      mintFrom('m'),
    );
    expect(ringsAt(out, 'P', 0)).toEqual([['a', 's', 'b', 'm0']]);
    expect(ringsAt(out, 'Q', 0)).toEqual([['d', 'm0', 'e', 'e2', 'd2']]);
  });

  it('前の年に新しい T 字ができる形では、押した年に錨を立てる書き方に戻る', () => {
    // K の東の辺 s1–s2 へ m を入れる。W は 1100 年に頂点を共有せずに接するので、形を変えない入れ
    // 方は拒否され、1500 年に歴史の錨を設けて入れることになる。
    const k = simpleLeaf('K', ['k0', 's1', 's2', 'k3']);
    const w = simpleLeaf('W', ['w0', 'w1', 'w2', 'w3']);
    const west = (south: number, north: number): Vertex[] => [v('w0', 10, south), v('w1', 20, south), v('w2', 20, north), v('w3', 10, north)];
    const histories = [
      history('K', [{ year: 1000, vertices: [v('k0', 0, 0), v('s1', 10, 0), v('s2', 10, 10), v('k3', 0, 10)] }], k),
      history('W', [{ year: 1000, vertices: west(6, 9) }, { year: 1100, vertices: west(0, 10) }], w),
    ];
    const out = insertVertexIntoAreaEdge(
      histories,
      { startVertexId: vid('s1'), endVertexId: vid('s2') },
      v('m', 10, 5),
      timePointYear(1500),
      CAL,
    );
    expect(ringsAt(out, 'K', 1000)).toEqual([['k0', 's1', 's2', 'k3']]);
    expect(ringsAt(out, 'K', 1500)).toEqual([['k0', 's1', 'm', 's2', 'k3']]);
    expect(out[0]!.series.entries).toHaveLength(2);
  });
});

describe('applyEdgeInsertToHistories: 押した地物が一周の輪のときの仕上げ', () => {
  const pressed = (pIds: readonly string[], pVerts: readonly Vertex[]): FeatureHistory[] => {
    const p = simpleLeaf('P', pIds, true);
    const q = simpleLeaf('Q', ['a', 'b', 'q1', 'q0']);
    return [
      history('P', [{ year: 0, vertices: pVerts }], p),
      history('Q', [{ year: 0, vertices: [v('a', 0, 60), v('b', 120, 60), v('q1', 120, 40), v('q0', 0, 40)] }], q),
    ];
  };
  const insertP = (histories: FeatureHistory[], mint?: () => VertexId): FeatureHistory[] =>
    applyEdgeInsertToHistories(
      histories,
      { startVertexId: vid('a'), endVertexId: vid('b'), vertexId: vid('p') },
      undefined,
      [v('p', 60, 60)],
      timePointYear(0),
      CAL,
      mint === undefined ? {} : { nextVertexId: mint },
    );

  it('押した輪に残った半周以上の辺を割り、隣にも頂点を入れる', () => {
    const out = insertP(pressed(['a', 'p', 'b'], [v('a', 0, 60), v('p', 60, 60), v('b', 120, 60)]), mintFrom('m'));
    expect(ringsAt(out, 'P', 0)).toEqual([['a', 'p', 'b', 'm0']]);
    expect(ringsAt(out, 'Q', 0)).toEqual([['a', 'p', 'b', 'q1', 'q0']]);
    const snap = out[0]!.series.entries[0]!.anchor.snapshot;
    expect(snap.vertices.byId.has(vid('m0'))).toBe(true);
  });

  it('採番が無ければ押した輪は割らず、隣への挿入だけ行う', () => {
    const out = insertP(pressed(['a', 'p', 'b'], [v('a', 0, 60), v('p', 60, 60), v('b', 120, 60)]));
    expect(ringsAt(out, 'P', 0)).toEqual([['a', 'p', 'b']]);
    expect(ringsAt(out, 'Q', 0)).toEqual([['a', 'p', 'b', 'q1', 'q0']]);
  });

  it('割る所が無ければ、押した地物の記録はそのまま返す', () => {
    const histories = pressed(
      ['a', 'p', 'b', 'm0'],
      [v('a', 0, 60), v('p', 60, 60), v('b', 120, 60), v('m0', -120, 60)],
    );
    const out = insertP(histories, mintFrom('n'));
    expect(out[0]).toBe(histories[0]);
    expect(ringsAt(out, 'Q', 0)).toEqual([['a', 'p', 'b', 'q1', 'q0']]);
  });

  it('同じ写しに一周の輪が2つあれば、どちらも割る', () => {
    const p = simpleLeaf('P', ['a', 'p', 'b'], true);
    const r = simpleLeaf('R', ['a', 'p', 'b'], true);
    const histories = [
      history('P', [{ year: 0, vertices: [v('a', 0, 60), v('p', 60, 60), v('b', 120, 60)], features: [p, r] }], p),
    ];
    const out = insertP(histories, mintFrom('m'));
    expect(ringsAt(out, 'P', 0)).toEqual([
      ['a', 'p', 'b', 'm0'],
      ['a', 'p', 'b', 'm0'],
    ]);
  });

  it('隣も一周の輪のときは、押した輪の進み方で短い側の辺へ入れる', () => {
    const p = simpleLeaf('P', ['a', 'p', 'b'], true);
    const r = simpleLeaf('R', ['a', 'b'], true);
    const histories = [
      history('P', [{ year: 0, vertices: [v('a', 0, 60), v('p', 60, 60), v('b', 120, 60)] }], p),
      history('R', [{ year: 0, vertices: [v('a', 0, 60), v('b', 120, 60)] }], r),
    ];
    const out = insertP(histories, mintFrom('m'));
    expect(ringsAt(out, 'R', 0)).toEqual([['a', 'p', 'b', 'm0']]);
    // 押した輪の並びが逆でも、辺 a–b の進み方は同じに読む。
    const pRev = simpleLeaf('P', ['b', 'p', 'a'], true);
    const reversed = [
      history('P', [{ year: 0, vertices: [v('a', 0, 60), v('p', 60, 60), v('b', 120, 60)] }], pRev),
      history('R', [{ year: 0, vertices: [v('a', 0, 60), v('b', 120, 60)] }], r),
    ];
    const outRev = insertP(reversed, mintFrom('m'));
    expect(ringsAt(outRev, 'R', 0)).toEqual([['a', 'p', 'b', 'm0']]);
  });

  it('足した点が長い側の辺に乗るときは、隣の一周の輪にも長い側へ入れる', () => {
    const r = simpleLeaf('R', ['a', 'b'], true);
    const neighbourR = history('R', [{ year: 0, vertices: [v('a', 0, 60), v('b', 120, 60)] }], r);
    // 押した輪では p が b から a へ回る長い側に居る。並びの先頭に p が来る形でも同じ。
    for (const pIds of [['a', 'b', 'p'], ['p', 'a', 'b']] as const) {
      const p = simpleLeaf('P', pIds, true);
      const histories = [
        history('P', [{ year: 0, vertices: [v('a', 0, 60), v('b', 120, 60), v('p', -120, 60)] }], p),
        neighbourR,
      ];
      const out = applyEdgeInsertToHistories(
        histories,
        { startVertexId: vid('a'), endVertexId: vid('b'), vertexId: vid('p') },
        undefined,
        [v('p', -120, 60)],
        timePointYear(0),
        CAL,
        { nextVertexId: mintFrom('m') },
      );
      expect(ringsAt(out, 'R', 0)).toEqual([['a', 'b', 'p']]);
    }
  });

  it('隣の一周の輪だけが辺を持つときも、入れた後の長い辺を割る', () => {
    const q = simpleLeaf('Q', ['a', 'b', 'q1', 'q0']);
    const r = simpleLeaf('R', ['a', 'b'], true);
    const histories = [
      history('R', [{ year: 0, vertices: [v('a', 0, 60), v('b', 120, 60)] }], r),
      history('Q', [{ year: 0, vertices: [v('a', 0, 60), v('b', 120, 60), v('q1', 120, 40), v('q0', 0, 40)] }], q),
    ];
    const out = applyEdgeInsertToHistories(
      histories,
      { startVertexId: vid('a'), endVertexId: vid('b'), vertexId: vid('p') },
      undefined,
      [v('p', -60, 60)],
      timePointYear(0),
      CAL,
      { nextVertexId: mintFrom('m'), way: { eastward: false, long: true } },
    );
    const rRing = ringsAt(out, 'R', 0)[0]!;
    expect(rRing.slice(0, 2)).toEqual(['a', 'b']);
    expect(rRing).toContain('p');
    expect(rRing.length).toBeGreaterThan(3);
  });

  it('同じ写しの普通の輪はそのままに、一周の輪だけ割る。普通の隣の長い辺も割る', () => {
    const p = simpleLeaf('P', ['a', 'p', 'b'], true);
    const r = simpleLeaf('R', ['r0', 'r1', 'r2']);
    const histories = [
      history(
        'P',
        [{ year: 0, vertices: [v('a', 0, 60), v('p', 60, 60), v('b', 120, 60), v('r0', 0, 0), v('r1', 10, 0), v('r2', 10, 10)], features: [p, r] }],
        p,
      ),
    ];
    const out = insertP(histories, mintFrom('m'));
    expect(ringsAt(out, 'P', 0)).toEqual([
      ['a', 'p', 'b', 'm0'],
      ['r0', 'r1', 'r2'],
    ]);
    // 辺 a–b が半周より長く、足した点の片側がちょうど半周残る普通の隣。
    const pLong = simpleLeaf('P', ['a', 'p', 'b'], true);
    const q = simpleLeaf('Q', ['a', 'b', 'q1', 'q0']);
    const longHistories = [
      history('P', [{ year: 0, vertices: [v('a', 0, 60), v('p', 10, 60), v('b', -170, 60)] }], pLong),
      history('Q', [{ year: 0, vertices: [v('a', 0, 60), v('b', -170, 60), v('q1', -170, 40), v('q0', 0, 40)] }], q),
    ];
    const longOut = applyEdgeInsertToHistories(
      longHistories,
      { startVertexId: vid('a'), endVertexId: vid('b'), vertexId: vid('p') },
      undefined,
      [v('p', 10, 60)],
      timePointYear(0),
      CAL,
      { nextVertexId: mintFrom('m') },
    );
    const qRing = ringsAt(longOut, 'Q', 0)[0]!;
    expect(qRing.slice(0, 2)).toEqual(['a', 'p']);
    expect(qRing).toContain('b');
    expect(qRing.length).toBeGreaterThan(5);
  });

  it('一周の輪が辺を持たなければ、採番があっても普通の輪の長い辺は割らない', () => {
    const q = simpleLeaf('Q', ['a', 'b', 'q1', 'q0']);
    const line = createLineFeature(asFeatureId('L'), createBasicAttributes('L', 0, 100), COLOR, [vid('a'), vid('b')]);
    const s = simpleLeaf('S', ['b', 'a'], true);
    const histories = [
      history('Q', [{ year: 0, vertices: [v('a', 0, 60), v('b', -170, 60), v('q1', -170, 40), v('q0', 0, 40)] }], q),
      history('L', [{ year: 0, vertices: [v('a', 0, 60), v('b', -170, 60)] }], line),
      // 辺の両端を引くが、片方の体が写しに無い一周の輪。
      history('S', [{ year: 0, vertices: [v('b', -170, 60)] }], s),
      // 辺と関係の無い一周の輪。
      history('T', [{ year: 0, vertices: [v('x', -40, 0), v('y', 40, 0)] }], simpleLeaf('T', ['x', 'y'], true)),
    ];
    const out = applyEdgeInsertToHistories(
      histories,
      { startVertexId: vid('a'), endVertexId: vid('b'), vertexId: vid('p') },
      undefined,
      [v('p', 10, 60)],
      timePointYear(0),
      CAL,
      { nextVertexId: mintFrom('m') },
    );
    expect(ringsAt(out, 'Q', 0)).toEqual([['a', 'p', 'b', 'q1', 'q0']]);
  });

  it('後の年の錨に既に入っている頂点の輪は、仕上げで割らない', () => {
    const p = simpleLeaf('P', ['a', 'p', 'b'], true);
    const r = simpleLeaf('R', ['a', 'p', 'b'], true);
    const histories = [
      history('P', [{ year: 0, vertices: [v('a', 0, 60), v('p', 60, 60), v('b', 120, 60)] }], p),
      history('R', [{ year: 2000, vertices: [v('a', 0, 60), v('p', 60, 60), v('b', 120, 60)] }], r),
    ];
    const out = insertP(histories, mintFrom('m'));
    expect(ringsAt(out, 'R', 2000)).toEqual([['a', 'p', 'b']]);
  });

  it('操作の年より古い錨だけが効いているときは、その錨を仕上げない', () => {
    const p = simpleLeaf('P', ['a', 'p', 'b'], true);
    const histories = [history('P', [{ year: 0, vertices: [v('a', 0, 60), v('p', 60, 60), v('b', 120, 60)] }], p)];
    const out = applyEdgeInsertToHistories(
      histories,
      { startVertexId: vid('a'), endVertexId: vid('b'), vertexId: vid('p') },
      undefined,
      [v('p', 60, 60)],
      timePointYear(1000),
      CAL,
      { nextVertexId: mintFrom('m') },
    );
    expect(out[0]).toBe(histories[0]);
  });
});

describe('applyEdgeInsertToHistories: 入れる先の決め方', () => {
  it('吸着の組の押した頂点が足した頂点でなければ、共有先の番号では入れない', () => {
    const p = simpleLeaf('P', ['p0', 'p1', 'p2', 'p3']);
    const histories = [history('P', [{ year: 0, vertices: [v('p0', 0, 0), v('p1', 10, 0), v('p2', 10, 10), v('p3', 0, 10)] }], p)];
    const out = applyEdgeInsertToHistories(
      histories,
      { startVertexId: vid('p1'), endVertexId: vid('p2'), vertexId: vid('x') },
      { dragged: vid('z'), target: vid('t') },
      [v('x', 10, 5)],
      timePointYear(0),
      CAL,
    );
    expect(ringsAt(out, 'P', 0)).toEqual([['p0', 'p1', 'x', 'p2', 'p3']]);
  });

  it('どこにも入らなければ、表記の揃えだけを残さず元の記録を返す', () => {
    const q = simpleLeaf('Q', ['q0', 'q1', 'q2', 'q3']);
    const rest = [v('q1', -170, 2), v('q2', -170, 8), v('q3', 180, 8)];
    const histories = [
      history('Q', [{ year: 0, vertices: [v('q0', 180, 2), ...rest] }, { year: 3000, vertices: [v('q0', -180, 2), ...rest] }], q),
    ];
    const out = applyEdgeInsertToHistories(
      histories,
      { startVertexId: vid('x'), endVertexId: vid('y'), vertexId: vid('q0') },
      undefined,
      [v('q0', 180, 2)],
      timePointYear(0),
      CAL,
    );
    expect(out[0]).toBe(histories[0]);
    const carried = applyEdgeInsertToHistories(
      histories,
      { startVertexId: vid('x'), endVertexId: vid('y'), vertexId: vid('q0') },
      undefined,
      [v('q0', 180, 2), v('x', 180, 0), v('y', 180, 10)],
      timePointYear(0),
      CAL,
      { extendAlongMovedEdges: true },
    );
    expect(carried[0]).toBe(histories[0]);
  });

  it('一直線に乗る頂点は、指定が無ければ動いた後の年の辺へは配らない', () => {
    const p = simpleLeaf('P', ['a', 'b', 'c', 'd']);
    const histories = [
      history(
        'P',
        [
          { year: 0, vertices: [v('a', 0, 0), v('b', 10, 0), v('c', 10, 10), v('d', 0, 10)] },
          { year: 2000, vertices: [v('a', 0, 0), v('b', 20, 0), v('c', 20, 10), v('d', 0, 10)] },
        ],
        p,
      ),
    ];
    const insert = { startVertexId: vid('a'), endVertexId: vid('b'), vertexId: vid('x') };
    const plain = applyEdgeInsertToHistories(histories, insert, undefined, [v('x', 5, 0)], timePointYear(0), CAL);
    expect(ringsAt(plain, 'P', 0)).toEqual([['a', 'x', 'b', 'c', 'd']]);
    expect(ringsAt(plain, 'P', 2000)).toEqual([['a', 'b', 'c', 'd']]);
    const extended = applyEdgeInsertToHistories(histories, insert, undefined, [v('x', 5, 0)], timePointYear(0), CAL, {
      extendAlongMovedEdges: true,
    });
    expect(ringsAt(extended, 'P', 2000)).toEqual([['a', 'x', 'b', 'c', 'd']]);
  });

  it('辺の両端の座標が提案から引けるときだけ、後の年の錨へ配る', () => {
    const q = simpleLeaf('Q', ['a', 'b', 'q1', 'q0']);
    const histories = [
      history('Q', [{ year: 2000, vertices: [v('a', 0, 60), v('b', 120, 60), v('q1', 120, 40), v('q0', 0, 40)] }], q),
    ];
    const insert = { startVertexId: vid('a'), endVertexId: vid('b'), vertexId: vid('p') };
    const withEnds = applyEdgeInsertToHistories(
      histories,
      insert,
      undefined,
      [v('p', 60, 60), v('a', 0, 60), v('b', 120, 60)],
      timePointYear(0),
      CAL,
    );
    expect(ringsAt(withEnds, 'Q', 2000)).toEqual([['a', 'p', 'b', 'q1', 'q0']]);
    const withoutEnds = applyEdgeInsertToHistories(histories, insert, undefined, [v('p', 60, 60)], timePointYear(0), CAL);
    expect(ringsAt(withoutEnds, 'Q', 2000)).toEqual([['a', 'b', 'q1', 'q0']]);
    expect(withoutEnds[0]).toBe(histories[0]);
    const oneEnd = applyEdgeInsertToHistories(histories, insert, undefined, [v('p', 60, 60), v('a', 0, 60)], timePointYear(0), CAL);
    expect(ringsAt(oneEnd, 'Q', 2000)).toEqual([['a', 'b', 'q1', 'q0']]);
  });

  it('領土リングを壊す後の年の錨には入れず、操作の年の錨には入れる（B383）', () => {
    const s1 = v('s1', 0, 0);
    const s2 = v('s2', 3, 1);
    const m = v('m', 2, 0.6666667);
    const a1000 = simpleLeaf('A', ['s1', 's2', 'a2', 'a3']);
    const a1500 = leaf('A', [
      ringOf('A', ['p', 'q', 'a4', 'a5']),
      createHoleRing(asRingId('A-hole'), [vid('s1'), vid('s2'), vid('h')], asRingId('A-r')),
    ]);
    const aVerts1000 = [s1, s2, v('a2', 3, -4), v('a3', 0, -4)];
    const aVerts1500 = [v('p', -3, -1), v('q', 6, 2), v('a4', 6, -4), v('a5', -3, -4), s1, s2, v('h', 1.5, -2)];
    const histories = [
      {
        featureId: asFeatureId('A'),
        series: normalizeSeries(
          [
            createAnchorEntry(createAnchor(asAnchorId('A-1000'), createAnchorSnapshot([a1000], createVertexStore(aVerts1000))), timePointYear(1000), null),
            createAnchorEntry(createAnchor(asAnchorId('A-1500'), createAnchorSnapshot([a1500], createVertexStore(aVerts1500))), timePointYear(1500), null),
          ],
          CAL,
        ),
      },
    ];
    const insert = { startVertexId: vid('s1'), endVertexId: vid('s2'), vertexId: vid('m') };
    const at1300 = applyEdgeInsertToHistories(histories, insert, undefined, [m], timePointYear(1300), CAL);
    expect(ringsAt(at1300, 'A', 1300)).toEqual([['s1', 'm', 's2', 'a2', 'a3']]);
    expect(ringsAt(at1300, 'A', 1500)).toEqual([
      ['p', 'q', 'a4', 'a5'],
      ['s1', 's2', 'h'],
    ]);
    const at1500 = applyEdgeInsertToHistories(histories, insert, undefined, [m], timePointYear(1500), CAL);
    expect(ringsAt(at1500, 'A', 1500)).toEqual([
      ['p', 'q', 'a4', 'a5'],
      ['s1', 'm', 's2', 'h'],
    ]);
  });
});

describe('shareAlongBorders: 割った点の両隣と、入れる辺の選び方', () => {
  const neighbour = (ids: readonly string[], verts: readonly Vertex[]): FeatureHistory[] => {
    const b = simpleLeaf('B', ids);
    return [history('B', [{ year: 1000, vertices: verts }], b)];
  };
  const bVerts = [v('w', -5, 5), v('sw', -5, -5), v('se', 5, -5), v('e', 5, 5)];
  const face = (ids: readonly string[], verts: readonly Vertex[]): StoredFace[] => [
    { feature: simpleLeaf('P', ids) as Extract<Feature, { kind: 'leaf' }>, store: createVertexStore(verts) },
  ];
  const share = (
    histories: FeatureHistory[],
    faces: StoredFace[],
    known: readonly string[],
    takes?: (start: VertexId, end: VertexId) => boolean,
  ): readonly FeatureHistory[] =>
    shareAlongBorders(histories, faces, new Set(known.map(vid)), timePointYear(1000), CAL, undefined, mintFrom('new'), takes);

  it('割った点の前の頂点だけが境に沿うときも、後の頂点だけが沿うときも入る', () => {
    const s = v('s', 0, 5);
    // 前が w（境の端）、後ろは遠い x。
    const prevOnly = share(
      neighbour(['w', 'sw', 'se', 'e'], bVerts),
      face(['x', 'w', 's', 'y', 'z'], [v('x', -40, 40), v('w', -5, 5), s, v('y', 40, 40), v('z', 0, 50)]),
      ['x', 'w', 'y', 'z'],
    );
    expect(ringsAt(prevOnly, 'B', 1000)).toEqual([['w', 'sw', 'se', 'e', 's']]);
    // 前は遠い y、後ろが e（境の端）。
    const nextOnly = share(
      neighbour(['w', 'sw', 'se', 'e'], bVerts),
      face(['x', 'y', 's', 'e', 'z'], [v('x', -40, 40), v('y', 40, 40), s, v('e', 5, 5), v('z', 0, 50)]),
      ['x', 'y', 'e', 'z'],
    );
    expect(ringsAt(nextOnly, 'B', 1000)).toEqual([['w', 'sw', 'se', 'e', 's']]);
  });

  it('既に知っている頂点は配らない', () => {
    const out = share(
      neighbour(['w', 'sw', 'se', 'e'], bVerts),
      face(['w', 's', 'e', 'ne', 'nw'], [v('w', -5, 5), v('s', 0, 5), v('e', 5, 5), v('ne', 5, 15), v('nw', -5, 15)]),
      ['w', 's', 'e', 'ne', 'nw'],
    );
    expect(ringsAt(out, 'B', 1000)).toEqual([['w', 'sw', 'se', 'e']]);
  });

  it('入れる辺は両端の番号で問い合わせ、断られた辺には入れない', () => {
    const faces = face(['w', 's', 'e', 'ne', 'nw'], [v('w', -5, 5), v('s', 0, 5), v('e', 5, 5), v('ne', 5, 15), v('nw', -5, 15)]);
    const known = ['w', 'e', 'ne', 'nw'];
    const asked: (readonly [string, string])[] = [];
    const accepted = share(neighbour(['w', 'e', 'se', 'sw'], bVerts), faces, known, (start, end) => {
      asked.push([String(start), String(end)]);
      return true;
    });
    expect(asked).toEqual([['w', 'e']]);
    expect(ringsAt(accepted, 'B', 1000)).toEqual([['w', 's', 'e', 'se', 'sw']]);
    const refused = share(neighbour(['w', 'e', 'se', 'sw'], bVerts), faces, known, () => false);
    expect(ringsAt(refused, 'B', 1000)).toEqual([['w', 'e', 'se', 'sw']]);
    // 辺が輪の最後から最初へ回る形でも、両端をその順で聞く。
    const askedWrap: (readonly [string, string])[] = [];
    share(neighbour(['w', 'sw', 'se', 'e'], bVerts), faces, known, (start, end) => {
      askedWrap.push([String(start), String(end)]);
      return true;
    });
    expect(askedWrap).toEqual([['e', 'w']]);
  });

  it('辺の途中に乗らない点では、入れる辺を聞かない', () => {
    const asked: (readonly [string, string])[] = [];
    const out = share(
      neighbour(['w', 'sw', 'se', 'e'], bVerts),
      face(['w', 's', 'e', 'ne', 'nw'], [v('w', -5, 5), v('s', 0, 30), v('e', 5, 5), v('ne', 5, 15), v('nw', -5, 15)]),
      ['w', 'e', 'ne', 'nw'],
      (start, end) => {
        asked.push([String(start), String(end)]);
        return true;
      },
    );
    expect(asked).toEqual([]);
    expect(ringsAt(out, 'B', 1000)).toEqual([['w', 'sw', 'se', 'e']]);
  });
});

describe('shareSplitVertices: 変わった面の割った点だけを配る', () => {
  it('変わる前からあった頂点は配らず、割った点は隣へ入る。線情報が引く頂点は数えない', () => {
    const p0 = simpleLeaf('P', ['w', 't', 'e', 'ne', 'nw']);
    const p1 = simpleLeaf('P', ['w', 't', 's', 'e', 'ne', 'nw']);
    const b = simpleLeaf('B', ['w', 'sw', 'se', 'e']);
    const line = createLineFeature(asFeatureId('L'), createBasicAttributes('L', 0, 100), COLOR, [vid('s'), vid('u')]);
    const pv = [v('w', -5, 5), v('t', -2.5, 5), v('e', 5, 5), v('ne', 5, 15), v('nw', -5, 15)];
    const before = [
      history('P', [{ year: 1000, vertices: pv }], p0),
      history('B', [{ year: 1000, vertices: [v('w', -5, 5), v('sw', -5, -5), v('se', 5, -5), v('e', 5, 5)] }], b),
    ];
    const after = [
      history('P', [{ year: 1000, vertices: [...pv, v('s', 0, 5), v('u', 0, 30)], features: [p1, line] }], p1),
      before[1]!,
    ];
    const out = shareSplitVertices(before, after, new Set(), timePointYear(1000), CAL, undefined, mintFrom('new'));
    expect(ringsAt(out, 'B', 1000)).toEqual([['w', 'sw', 'se', 'e', 's']]);
  });
});

describe('tryInsertAreaVerticesTogether', () => {
  it('辺の上に無い頂点では何も返さず、辺の上の頂点では入れた記録を返す', () => {
    const p = simpleLeaf('P', ['p0', 'p1', 'p2', 'p3']);
    const histories = [history('P', [{ year: 0, vertices: [v('p0', 0, 0), v('p1', 10, 0), v('p2', 10, 10), v('p3', 0, 10)] }], p)];
    const edge = { startVertexId: vid('p1'), endVertexId: vid('p2') };
    expect(tryInsertAreaVerticesTogether(histories, edge, [v('x', 5, 5)], timePointYear(0), CAL)).toBeUndefined();
    const on = tryInsertAreaVerticesTogether(histories, edge, [v('x', 10, 5)], timePointYear(0), CAL);
    expect(on).toBeDefined();
    expect(ringsAt(on!, 'P', 0)).toEqual([['p0', 'p1', 'x', 'p2', 'p3']]);
  });
});
