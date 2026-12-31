// 辺の途中へ頂点を入れる 1 本（`insertSeamsIntoFeature`）と「辺を持つか」の 1 本（`hasUncutEdge`）の、選択肢ごとの動き。
//
// この 2 本は、分割・穴あけの切り口（面情報だけ・`pick`）、辺に足した頂点（印を引く輪・線は相手にしない）、形を変えない
// 頂点の部品（どちらの選択肢も使わない）が共有する（写しを作らない。教訓 §5.44）。選択肢を落とすと答えが変わる入力を
// 1 つずつ固定する。

import { describe, expect, it } from 'vitest';

import { createAnchorSnapshot } from '../anchor';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createCoordinate } from '../coordinate';
import {
  createAggregateFeature,
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  type Feature,
} from '../feature';
import { asFeatureId, asRingId, asVertexId, type VertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import {
  hasUncutEdge,
  insertSeamsIntoFeature,
  insertSeamsIntoSnapshot,
  type CollinearEdge,
  type SeamInsertion,
} from './shape-neutral-vertex';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 1, 1);
const ATTRS = createBasicAttributes('国', 0, 100);
const vid = (s: string): VertexId => asVertexId(s);
const v = (id: string, lon: number, lat: number): Vertex => createVertex(vid(id), createCoordinate(lon, lat));
const idSet = (...ids: string[]): ReadonlySet<VertexId> => new Set(ids.map(vid));
const seamOf = (vertex: Vertex): SeamInsertion => ({ vertex, coordinate: vertex.coordinate });

const area = (id: string, ring: readonly string[], holes: readonly string[][] = []): Feature =>
  createLeafFeature(
    asFeatureId(id),
    ATTRS,
    COLOR,
    createShape([
      createTerritoryRing(asRingId(`${id}-r`), ring.map(vid)),
      ...holes.map((h, i) => createHoleRing(asRingId(`${id}-h${String(i)}`), h.map(vid), asRingId(`${id}-r`))),
    ]),
  );
const line = (id: string, ids: readonly string[]): Feature =>
  createLineFeature(asFeatureId(id), ATTRS, pointLineColorOf(COLOR), ids.map(vid));

function idsOf(f: Feature): string[][] {
  if (f.kind === 'leaf') return f.shape.rings.map((r) => r.vertexIds.map(String));
  if (f.kind === 'line') return [f.vertexIds.map(String)];
  return [];
}

// 辺 a(0,0)–b(10,0)。m1(3,0)・m2(7,0) はその途中、c・d は辺の外の角。
const A = v('a', 0, 0);
const B = v('b', 10, 0);
const C = v('c', 10, 10);
const D = v('d', 0, 10);
const M1 = v('m1', 3, 0);
const M2 = v('m2', 7, 0);
const STORE = createVertexStore([A, B, C, D]);
const EDGE: CollinearEdge = { a: idSet('a'), b: idSet('b') };

describe('hasUncutEdge — 頂点を入れる先になる辺を持つか', () => {
  it('面情報の輪と線情報の両方で、向きを問わず辺を見つける。輪は最後→最初も辺で、線にはその辺が無い', () => {
    expect(hasUncutEdge(area('F', ['a', 'b', 'c', 'd']), EDGE, idSet('m1'))).toBe(true);
    expect(hasUncutEdge(area('F', ['b', 'c', 'd', 'a']), EDGE, idSet('m1'))).toBe(true);
    expect(hasUncutEdge(area('F', ['a', 'c', 'b', 'd']), EDGE, idSet('m1'))).toBe(false);
    expect(hasUncutEdge(line('L', ['d', 'b', 'a']), EDGE, idSet('m1'))).toBe(true);
    expect(hasUncutEdge(line('L', ['b', 'c', 'a']), EDGE, idSet('m1'))).toBe(false);
  });

  it('印の頂点が既に入った辺は、もう辺 a–b ではない（当て直しても同じ）', () => {
    expect(hasUncutEdge(area('F', ['a', 'm1', 'b', 'c', 'd']), EDGE, idSet('m1'))).toBe(false);
  });

  it('点情報と集約地物は辺を持たない', () => {
    expect(hasUncutEdge(createPointFeature(asFeatureId('P'), ATTRS, pointLineColorOf(COLOR), vid('a')), EDGE, idSet('m1'))).toBe(false);
    expect(hasUncutEdge(createAggregateFeature(asFeatureId('G'), ATTRS, COLOR), EDGE, idSet('m1'))).toBe(false);
  });

  it('areasOnly なら線情報は相手にしない（分割の切り口。FR-30）', () => {
    const road = line('L', ['a', 'b']);
    expect(hasUncutEdge(road, EDGE, idSet('m1'))).toBe(true);
    expect(hasUncutEdge(road, EDGE, idSet('m1'), { areasOnly: true })).toBe(false);
    expect(hasUncutEdge(area('F', ['a', 'b', 'c', 'd']), EDGE, idSet('m1'), { areasOnly: true })).toBe(true);
  });

  it('skipListsCitingMarks なら、印を別の所で既に引く輪・線は、辺を持っていても相手にしない（輪ごとに決める）', () => {
    const cites = area('F', ['a', 'b', 'c', 'm1', 'd']);
    expect(hasUncutEdge(cites, EDGE, idSet('m1'))).toBe(true);
    expect(hasUncutEdge(cites, EDGE, idSet('m1'), { skipListsCitingMarks: true })).toBe(false);
    // 外周は印を引くが、穴は引かずに辺を持つ → その穴が入れる先になる。
    const twoRings = area('F', ['a', 'b', 'c', 'm1', 'd'], [['b', 'a', 'h']]);
    expect(hasUncutEdge(twoRings, EDGE, idSet('m1'), { skipListsCitingMarks: true })).toBe(true);
  });
});

describe('insertSeamsIntoFeature — 辺の途中へ頂点を入れる', () => {
  it('辺の始まりからの距離の順に入れる。輪がどちら向きに辺を引いていても、最後→最初の辺でも', () => {
    const seams = [seamOf(M2), seamOf(M1)];
    const marks = idSet('m1', 'm2');
    expect(idsOf(insertSeamsIntoFeature(area('F', ['a', 'b', 'c', 'd']), EDGE, marks, seams, STORE))).toEqual([
      ['a', 'm1', 'm2', 'b', 'c', 'd'],
    ]);
    expect(idsOf(insertSeamsIntoFeature(area('F', ['b', 'a', 'd', 'c']), EDGE, marks, seams, STORE))).toEqual([
      ['b', 'm2', 'm1', 'a', 'd', 'c'],
    ]);
    expect(idsOf(insertSeamsIntoFeature(area('F', ['b', 'c', 'd', 'a']), EDGE, marks, seams, STORE))).toEqual([
      ['b', 'c', 'd', 'a', 'm1', 'm2'],
    ]);
    expect(idsOf(insertSeamsIntoFeature(line('L', ['d', 'a', 'b']), EDGE, marks, seams, STORE))).toEqual([
      ['d', 'a', 'm1', 'm2', 'b'],
    ]);
  });

  it('辺を持つ輪の全部に入れ、辺を持たない輪はそのまま', () => {
    const f = area('F', ['a', 'b', 'c', 'd'], [['b', 'a', 'h'], ['c', 'd', 'k']]);
    expect(idsOf(insertSeamsIntoFeature(f, EDGE, idSet('m1'), [seamOf(M1)], STORE))).toEqual([
      ['a', 'm1', 'b', 'c', 'd'],
      ['b', 'm1', 'a', 'h'],
      ['c', 'd', 'k'],
    ]);
  });

  it('辺が無い・点情報・集約地物なら、同じ値を返す', () => {
    const seams = [seamOf(M1)];
    for (const f of [
      area('F', ['a', 'c', 'b', 'd']),
      line('L', ['b', 'c', 'a']),
      createPointFeature(asFeatureId('P'), ATTRS, pointLineColorOf(COLOR), vid('a')),
      createAggregateFeature(asFeatureId('G'), ATTRS, COLOR),
    ]) {
      expect(insertSeamsIntoFeature(f, EDGE, idSet('m1'), seams, STORE)).toBe(f);
    }
  });

  it('入れる頂点を輪が既に全部引いているなら、辺を持っていても同じ値を返す（何も足さないのに新しい値を作らない）', () => {
    const f = area('F', ['a', 'b', 'c', 'm1', 'd']);
    expect(insertSeamsIntoFeature(f, EDGE, idSet('m1'), [seamOf(M1)], STORE)).toBe(f);
  });

  it('印が別々の頂点のとき（選択肢なし）は頂点ごとに決まる: 輪が既に引く頂点だけを飛ばし、残りを入れる', () => {
    const f = area('F', ['a', 'b', 'c', 'm2', 'd']);
    const out = insertSeamsIntoFeature(f, EDGE, idSet('m1', 'm2'), [seamOf(M1), seamOf(M2)], STORE);
    expect(idsOf(out)).toEqual([['a', 'm1', 'b', 'c', 'm2', 'd']]);
  });

  it('印が入れる頂点より多くてもよい: 入れるのは seams だけで、印は「切ってある辺」を読むのに使う', () => {
    // 部品は渡された頂点の全部を印にし、その錨で受け入れた頂点だけを入れる。
    const out = insertSeamsIntoFeature(area('F', ['a', 'b', 'c', 'd']), EDGE, idSet('m1', 'm2'), [seamOf(M1)], STORE);
    expect(idsOf(out)).toEqual([['a', 'm1', 'b', 'c', 'd']]);
    // m2 が既に入った辺（a–m2・m2–b）は辺 a–b ではないので、m1 は入らない。
    const cut = area('F', ['a', 'm2', 'b', 'c', 'd']);
    expect(insertSeamsIntoFeature(cut, EDGE, idSet('m1', 'm2'), [seamOf(M1)], STORE)).toBe(cut);
  });

  it('skipListsCitingMarks: 印が入れる頂点 1 つの別名のとき、どちらかの id を既に引く輪・線には入れない', () => {
    // 辺に足した頂点 n が吸着で共有先 t に変わった形。印は {t, n}、入れるのは t。
    const t = seamOf(v('t', 5, 0));
    const marks = idSet('t', 'n');
    const guarded = { skipListsCitingMarks: true } as const;
    // 別名 n を別の所で引き、辺 a–b も持つ輪。守りがあれば入れず、同じ値を返す。
    const citesAlias = area('F', ['a', 'b', 'c', 'n', 'd']);
    expect(insertSeamsIntoFeature(citesAlias, EDGE, marks, [t], STORE, guarded)).toBe(citesAlias);
    // ガードが無ければ t が入る（写しの間で結果が分かれていた入力。辺に足した頂点はこのガードを
    // 使う）。
    expect(idsOf(insertSeamsIntoFeature(citesAlias, EDGE, marks, [t], STORE))).toEqual([['a', 't', 'b', 'c', 'n', 'd']]);
    // 入れる id そのものを別の所で引く輪も、守りがあれば同じ値のまま。
    const citesTarget = area('F', ['a', 'b', 'c', 't', 'd']);
    expect(insertSeamsIntoFeature(citesTarget, EDGE, marks, [t], STORE, guarded)).toBe(citesTarget);
    // 決めるのは輪・線ごと: 外周が別名を引いていても、引いていない穴には入る。
    const twoRings = area('F', ['a', 'b', 'c', 'n', 'd'], [['b', 'a', 'h']]);
    expect(idsOf(insertSeamsIntoFeature(twoRings, EDGE, marks, [t], STORE, guarded))).toEqual([
      ['a', 'b', 'c', 'n', 'd'],
      ['b', 't', 'a', 'h'],
    ]);
    // 線も同じ。
    const road = line('L', ['n', 'a', 'b']);
    expect(insertSeamsIntoFeature(road, EDGE, marks, [t], STORE, guarded)).toBe(road);
  });

  it('areasOnly なら線情報は同じ値のまま、面情報には入れる', () => {
    const road = line('L', ['a', 'b']);
    const seams = [seamOf(M1)];
    expect(insertSeamsIntoFeature(road, EDGE, idSet('m1'), seams, STORE, { areasOnly: true })).toBe(road);
    expect(idsOf(insertSeamsIntoFeature(road, EDGE, idSet('m1'), seams, STORE))).toEqual([['a', 'm1', 'b']]);
    expect(
      idsOf(insertSeamsIntoFeature(area('F', ['a', 'b', 'c', 'd']), EDGE, idSet('m1'), seams, STORE, { areasOnly: true })),
    ).toEqual([['a', 'm1', 'b', 'c', 'd']]);
  });

  it('pick は、見つけた辺の両端（その輪が引く id）を受け取り、返した頂点だけを入れる。空を返した輪には入れない（B145）', () => {
    // 端は id の組で渡せる（付け替えの前後の id）。外周は a2–b、穴は b–a で辺を引く。
    const edge: CollinearEdge = { a: idSet('a', 'a2'), b: idSet('b') };
    const store = createVertexStore([A, B, C, D, v('a2', 0, 0)]);
    const f = area('F', ['a2', 'b', 'c', 'd'], [['b', 'a', 'h']]);
    const seen: string[] = [];
    const out = insertSeamsIntoFeature(f, edge, idSet('m1', 'm2'), [seamOf(M1), seamOf(M2)], store, {
      pick: (start, end) => {
        seen.push(`${String(start)}>${String(end)}`);
        return start === vid('a2') ? [seamOf(M2)] : [];
      },
    });
    expect(seen).toEqual(['a2>b', 'b>a']);
    expect(idsOf(out)).toEqual([
      ['a2', 'm2', 'b', 'c', 'd'],
      ['b', 'a', 'h'],
    ]);
    // どの輪にも空を返せば、同じ値。
    expect(
      insertSeamsIntoFeature(f, edge, idSet('m1', 'm2'), [seamOf(M1), seamOf(M2)], store, { pick: () => [] }),
    ).toBe(f);
  });
});

describe('insertSeamsIntoSnapshot — 錨の写し 1 つへ入れる', () => {
  const F = area('F', ['a', 'b', 'c', 'd']);
  const G = area('G', ['b', 'a', 'g']);
  const ROAD = line('L', ['a', 'b']);
  const base = createVertexStore([A, B, C, D, v('g', 5, -5)]);

  it('takes の地物だけに入れ、入れる頂点の体は頂点表に無いときだけ足す', () => {
    const snap = createAnchorSnapshot([F, G, ROAD], base);
    const out = insertSeamsIntoSnapshot(snap, EDGE, idSet('m1'), [seamOf(M1)], (f) => f.kind === 'leaf');
    expect(out.features.map(idsOf)).toEqual([[['a', 'm1', 'b', 'c', 'd']], [['b', 'm1', 'a', 'g']], [['a', 'b']]]);
    expect(out.features[2]).toBe(ROAD);
    expect(getVertex(out.vertices, vid('m1'))).toBe(M1);
    expect(getVertex(snap.vertices, vid('m1'))).toBeUndefined();
  });

  it('頂点表に同じ id の体が既にあれば、その錨の記録のまま（渡した体で上書きしない）', () => {
    const recorded = v('m1', 3, 0);
    const snap = createAnchorSnapshot([F], createVertexStore([...base.byId.values(), recorded]));
    const out = insertSeamsIntoSnapshot(snap, EDGE, idSet('m1'), [seamOf(v('m1', 3, 0))], () => true);
    expect(getVertex(out.vertices, vid('m1'))).toBe(recorded);
    expect(out.vertices).toBe(snap.vertices);
  });

  it('頂点が 1 つも入らなければ同じ値を返す（体も足さない）', () => {
    const snap = createAnchorSnapshot([F, G], base);
    expect(insertSeamsIntoSnapshot(snap, EDGE, idSet('m1'), [seamOf(M1)], () => false)).toBe(snap);
    const noEdge = createAnchorSnapshot([area('F', ['a', 'c', 'b', 'd'])], base);
    expect(insertSeamsIntoSnapshot(noEdge, EDGE, idSet('m1'), [seamOf(M1)], () => true)).toBe(noEdge);
  });

  it('選択肢は地物ごとの差し込みへそのまま渡る（印を引く輪・線は相手にしない）', () => {
    const cites = area('F', ['a', 'b', 'c', 'm1', 'd']);
    const snap = createAnchorSnapshot([cites, G], createVertexStore([...base.byId.values(), v('m1', 10, 5)]));
    const out = insertSeamsIntoSnapshot(snap, EDGE, idSet('m1'), [seamOf(M1)], () => true, { skipListsCitingMarks: true });
    expect(out.features[0]).toBe(cites);
    expect(idsOf(out.features[1]!)).toEqual([['b', 'm1', 'a', 'g']]);
  });
});
