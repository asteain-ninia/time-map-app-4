// `vertexMovesFrom` の比べ（開発ガイド §5.107）と、辺の途中に頂点を入れる処理（`insertVertexIntoAreaEdge`）の
// 「同じ年に同じ id の体の記録が割れるなら入れない」の比べ。
//
// 入れる処理は、体を持たない錨にその年の体をそのまま足す。後の錨が同じ点を別の表記（経度 180 と -180）で持つ
// 頂点をそのまま入れると、相手の面の系列には今の表記が入り、自分の系列の後の錨には別の表記が残って、
// データ整合性チェックが食い違いと言う。そこで入れる処理は、同じ点の体の表記を入れる体の表記へ全部揃えてから
// 入れる（B357 の残り）。判定は表記だけの違いを「動く」と読まない。末尾の桁だけの違いも同じ座標と読む。
//
// 入れる処理は、`vertexMovesFrom` を前置きにせず、同じ id を別の座標で持つ錨と年が重なる錨だけを錨ごとに外す
// （形を変えない頂点の部品。B368）。`vertexMovesFrom` は競合解決の削りが戻した頂点の判定（B310）に残る。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type VertexId } from '../ids';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import { checkConsistency, INCONSISTENCY } from '../persistence/consistency';
import type { DomainProject, FeatureHistory } from '../persistence/index';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { applyEdgeInsertToHistories, insertVertexIntoAreaEdge } from './shared-edge-insert';
import { vertexMovesFrom } from './edge-insert-guards';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const T0 = timePointYear(0);
const vid = (s: string): VertexId => asVertexId(s);
const v = (id: string, lon: number, lat: number): Vertex => createVertex(vid(id), createCoordinate(lon, lat));

const leaf = (id: string, ringIds: readonly string[]): Feature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`${id}国`, 0, 100),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), ringIds.map(vid))]),
  );

function history(id: string, anchors: readonly { readonly year: number; readonly vertices: readonly Vertex[] }[], feature: Feature): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      anchors.map(({ year, vertices }) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`${id}-${String(year)}`), createAnchorSnapshot([feature], createVertexStore(vertices))),
          timePointYear(year),
          null,
        ),
      ),
      CAL,
    ),
  };
}

const project = (histories: readonly FeatureHistory[]): DomainProject => ({
  histories: [...histories],
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
  uiSettings: DEFAULT_UI_SETTINGS,
});

const divergencesOf = (histories: readonly FeatureHistory[]): readonly string[] =>
  checkConsistency(project(histories), CAL)
    .inconsistencies.map((i) => i.kind)
    .filter((k) => k === INCONSISTENCY.VertexCoordinateDivergence);

function idsAt(histories: readonly FeatureHistory[], id: string, year: number): readonly string[] {
  const h = histories.find((x) => x.featureId === asFeatureId(id))!;
  const r = resolveAt(h.series, timePointYear(year), CAL);
  if (r.kind !== 'present') throw new Error('no snapshot');
  const f = r.entry.anchor.snapshot.features.find((x) => x.id === asFeatureId(id));
  return f?.kind === 'leaf' ? f.shape.rings[0]!.vertexIds.map(String) : [];
}

describe('vertexMovesFrom: 後の錨が同じ点を別の表記で持つ頂点（経度 180 と -180）', () => {
  // P は経度 170〜180、Q は継ぎ目の向こうの -180〜-170。Q の角 q0 は P の辺 p1–p2（経度 180）の途中に乗る。
  // 読み込んだ記録は経度 180 をそのまま持ち、Q の 3000 年の歴史の錨だけが同じ点を -180 と書いている（より
  // 新しい年に角を動かして元の位置へ戻した形）。
  const P = leaf('P', ['p0', 'p1', 'p2', 'p3']);
  const Q = leaf('Q', ['q0', 'q1', 'q2', 'q3']);
  const P_V = [v('p0', 170, 0), v('p1', 180, 0), v('p2', 180, 10), v('p3', 170, 10)];
  const Q0 = v('q0', 180, 2);
  const Q_REST = [v('q1', -170, 2), v('q2', -170, 8), v('q3', 180, 8)];
  const histories = [
    history('P', [{ year: 0, vertices: P_V }], P),
    history(
      'Q',
      [
        { year: 0, vertices: [Q0, ...Q_REST] },
        { year: 3000, vertices: [v('q0', -180, 2), ...Q_REST] },
      ],
      Q,
    ),
  ];

  it('材料の記録に食い違いは無い', () => {
    expect(divergencesOf(histories)).toEqual([]);
  });

  it('表記だけの違いは「後の年に動く」と読まない', () => {
    expect(vertexMovesFrom(histories, Q0, T0, CAL)).toBe(false);
  });

  it('入れる処理は、Q の 3000 年の体の表記を入れる体（180）へ揃えて P に入れる（食い違いは出ない）', () => {
    const inserted = insertVertexIntoAreaEdge(histories, { startVertexId: vid('p1'), endVertexId: vid('p2') }, Q0, T0, CAL);
    expect(idsAt(inserted, 'P', 0)).toEqual(['p0', 'p1', 'q0', 'p2', 'p3']);
    expect(idsAt(inserted, 'P', 3000)).toEqual(['p0', 'p1', 'q0', 'p2', 'p3']);
    const q3000 = resolveAt(inserted.find((h) => h.featureId === asFeatureId('Q'))!.series, timePointYear(3000), CAL);
    expect(q3000.kind === 'present' ? q3000.entry.anchor.snapshot.vertices.byId.get(vid('q0'))?.coordinate.lon : undefined).toBe(180);
    expect(divergencesOf(inserted)).toEqual([]);
  });

  it('辺に足した頂点を配る処理も、表記を揃えてから配る（食い違いは出ない）', () => {
    const inserted = applyEdgeInsertToHistories(
      histories,
      { startVertexId: vid('p1'), endVertexId: vid('p2'), vertexId: vid('q0') },
      undefined,
      [Q0],
      T0,
      CAL,
    );
    expect(idsAt(inserted, 'P', 3000)).toEqual(['p0', 'p1', 'q0', 'p2', 'p3']);
    expect(divergencesOf(inserted)).toEqual([]);
  });
});

describe('vertexMovesFrom: 後の錨が同じ点を末尾の桁だけ違う体で持つ頂点', () => {
  // 目盛りの外の体（10 + 1.13 = 11.129999999999999）と目盛りの上の体（11.13）。データ整合性チェックは同じ座標と読む。
  const OFF_GRID = 10 + 1.13;
  const P = leaf('P', ['p0', 'p1', 'p2', 'p3']);
  const Q = leaf('Q', ['q0', 'q1', 'q2', 'q3']);
  const P_V = [v('p0', 0, 0), v('p1', 10, 0), v('p2', 10, 20), v('p3', 0, 20)];
  const Q0 = v('q0', 10, 11.13);
  const Q_REST = [v('q1', 20, 11.13), v('q2', 20, 18), v('q3', 10, 18)];
  const histories = [
    history('P', [{ year: 0, vertices: P_V }], P),
    history(
      'Q',
      [
        { year: 0, vertices: [Q0, ...Q_REST] },
        { year: 3000, vertices: [v('q0', 10, OFF_GRID), ...Q_REST] },
      ],
      Q,
    ),
  ];

  it('体は末尾の桁だけ違う', () => {
    expect(OFF_GRID).not.toBe(11.13);
  });

  it('「後の年に動かない」と答え、入れても食い違いは出ない', () => {
    expect(vertexMovesFrom(histories, Q0, T0, CAL)).toBe(false);
    const inserted = insertVertexIntoAreaEdge(histories, { startVertexId: vid('p1'), endVertexId: vid('p2') }, Q0, T0, CAL);
    expect(idsAt(inserted, 'P', 3000)).toEqual(['p0', 'p1', 'q0', 'p2', 'p3']);
    expect(divergencesOf(inserted)).toEqual([]);
  });
});

describe('過去に動かした頂点（B357 の前者）: 動いた後の年の錨にだけ入る', () => {
  // Q の角 q0 は 0 年に (10,2)、2000 年の錨で (10,4) へ動いた。P は辺 p1–p2（経度 10）を持ち、2000 年に名前だけ変えた錨を持つ。
  // 2500 年に q0 (10,4) を P の辺へ入れる。
  const P = leaf('P', ['p0', 'p1', 'p2', 'p3']);
  const Q = leaf('Q', ['q0', 'q1', 'q2', 'q3']);
  const P_V = [v('p0', 0, 0), v('p1', 10, 0), v('p2', 10, 10), v('p3', 0, 10)];
  const Q_REST = [v('q1', 20, 2), v('q2', 20, 8), v('q3', 10, 8)];
  const Q_MOVED = v('q0', 10, 4);
  const histories = [
    history('P', [{ year: 0, vertices: P_V }, { year: 2000, vertices: P_V }], P),
    history('Q', [{ year: 0, vertices: [v('q0', 10, 2), ...Q_REST] }, { year: 2000, vertices: [Q_MOVED, ...Q_REST] }], Q),
  ];

  it('前の守り（後の年に別の体を持つか）は、取って代わられた前の錨の体を読まず「動かない」と答える', () => {
    expect(vertexMovesFrom(histories, Q_MOVED, timePointYear(2500), CAL)).toBe(false);
  });

  it('動く前の年から問えば、後の錨の別の体を見て「動く」と答える', () => {
    expect(vertexMovesFrom(histories, v('q0', 10, 2), timePointYear(1000), CAL)).toBe(true);
  });

  it('ほかの系列で取って代わられた錨にだけ別の体があっても「動かない」と答える', () => {
    const R = leaf('R', ['r0', 'r1', 'r2', 'r3']);
    const R_REST = [v('r0', 30, 2), v('r1', 40, 2), v('r2', 40, 8), v('r3', 30, 8)];
    const withR = [
      ...histories,
      history('R', [{ year: 0, vertices: [v('q0', 10, 2), ...R_REST] }, { year: 2000, vertices: [Q_MOVED, ...R_REST] }], R),
    ];
    expect(vertexMovesFrom(withR, Q_MOVED, timePointYear(2500), CAL)).toBe(false);
  });

  it('ほかの系列の、その年に効いている錨に別の体があれば「動く」と答える', () => {
    const R = leaf('R', ['r0', 'r1', 'r2', 'r3']);
    const R_REST = [v('r0', 30, 2), v('r1', 40, 2), v('r2', 40, 8), v('r3', 30, 8)];
    const withR = [
      ...histories,
      history('R', [{ year: 0, vertices: [Q_MOVED, ...R_REST] }, { year: 2000, vertices: [v('q0', 10, 2), ...R_REST] }], R),
    ];
    expect(vertexMovesFrom(withR, Q_MOVED, timePointYear(2500), CAL)).toBe(true);
  });

  it('入れる処理は、q0 を (10,2) で持つ Q の 0 年の錨と年が重なる P の 0 年の錨には入れず、2000 年の錨に入れる。食い違いは出ない', () => {
    const inserted = insertVertexIntoAreaEdge(histories, { startVertexId: vid('p1'), endVertexId: vid('p2') }, Q_MOVED, timePointYear(2500), CAL);
    expect(idsAt(inserted, 'P', 1000)).toEqual(['p0', 'p1', 'p2', 'p3']);
    expect(idsAt(inserted, 'P', 2000)).toEqual(['p0', 'p1', 'q0', 'p2', 'p3']);
    expect(inserted.find((h) => h.featureId === asFeatureId('P'))!.series.entries).toHaveLength(2);
    expect(divergencesOf(inserted)).toEqual([]);
  });
});

describe('applyEdgeInsertToHistories: 分割の後に、元の地物の側だけが元の番号へ戻って動いた切り口', () => {
  // 1500 年の分割が a・b を n・m に替え、3000 年に元の地物 O の側だけが a・b へ戻って d・e へ動く。片 F は n・m のまま。
  const mark = (year: number, from: string, to: string, before: number | null) => ({
    at: timePointYear(year), from: vid(from), to: vid(to), trackedBefore: before === null ? null : timePointYear(before),
  });
  const marks = [
    mark(1500, 'a', 'n', null), mark(1500, 'b', 'm', null),
    mark(3000, 'n', 'a', 1500), mark(3000, 'm', 'b', 1500),
    mark(3000, 'a', 'd', null), mark(3000, 'b', 'e', null),
  ];
  const run = (d: Vertex, e: Vertex): readonly FeatureHistory[] => {
    const right = [v('o1', 10, 10), v('o0', 10, 0)];
    const before = history('O', [{ year: 1500, vertices: [v('n', 0, 0), v('m', 0, 10), ...right] }], leaf('O', ['n', 'm', 'o1', 'o0']));
    const after = history('O', [{ year: 3000, vertices: [d, e, ...right] }], leaf('O', ['d', 'e', 'o1', 'o0']));
    const histories = [
      history('F', [{ year: 1500, vertices: [v('n', 0, 0), v('m', 0, 10), v('f1', -10, 10), v('f0', -10, 0)] }], leaf('F', ['n', 'm', 'f1', 'f0'])),
      { ...before, series: normalizeSeries([...before.series.entries, ...after.series.entries], CAL) },
    ];
    return applyEdgeInsertToHistories(
      histories, { startVertexId: vid('n'), endVertexId: vid('m'), vertexId: vid('p') }, undefined,
      [v('p', 0, 5)], timePointYear(2000), CAL, { extendAlongMovedEdges: true, marks },
    );
  };

  it('2000年に切り口へ足した頂点は、3000年の動いた辺の途中に乗るなら、元の地物のその錨にも入る', () => {
    const inserted = run(v('d', 0, -2), v('e', 0, 12));
    expect(idsAt(inserted, 'F', 3000)).toEqual(['n', 'p', 'm', 'f1', 'f0']);
    expect(idsAt(inserted, 'O', 2000)).toEqual(['n', 'p', 'm', 'o1', 'o0']);
    expect(idsAt(inserted, 'O', 3000)).toEqual(['d', 'p', 'e', 'o1', 'o0']);
  });

  it('3000年の辺が離れていれば、元の地物のその錨は変わらない', () => {
    expect(idsAt(run(v('d', 2, 0), v('e', 2, 10)), 'O', 3000)).toEqual(['d', 'e', 'o1', 'o0']);
  });
});
