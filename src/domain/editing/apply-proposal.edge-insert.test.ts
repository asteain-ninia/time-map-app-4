// 増分 8A の手直し（反証 重 2）: 辺に頂点を足した編集は、その辺を共有するすべての地物に
// 同じ頂点を入れる（`applyEditProposal` の `edgeInsert`）。押した地物にだけ入ると T 字になり、
// あとでその頂点を動かすと隣との間に隙間ができる。
//
// 並べ方は分割の「共有辺の途中を切る」（FR-95）と同じ 1 本（`shape-neutral-vertex.ts` の `spliceSeamsAfter`）。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createEditProposal } from '../consistency/types';
import { createCoordinate } from '../coordinate';
import {
  FEATURE_KIND,
  createLeafFeature,
  createLineFeature,
  type Feature,
} from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type VertexId } from '../ids';
import {
  CAL,
  DEFAULT_BASEMAP,
  DEFAULT_SETTINGS,
  DEFAULT_UI_SETTINGS,
  singleAnchorHistory,
} from '../persistence/fixtures';
import { checkConsistency, INCONSISTENCY } from '../persistence/consistency';
import type { DomainProject, FeatureHistory } from '../persistence/index';
import { createHoleRing, createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { applyEditProposal } from './apply-proposal';
import type { FeatureSnapshot } from './edit-flow';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 1, 1);
const T0 = timePointYear(0);
const vid = (s: string): VertexId => asVertexId(s);
const v = (id: string, lon: number, lat: number): Vertex =>
  createVertex(vid(id), createCoordinate(lon, lat));

const leaf = (id: string, ringIds: readonly string[], holes: readonly string[][] = []): Feature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`${id}国`, 0, 100),
    COLOR,
    createShape([
      createTerritoryRing(asRingId(`${id}-r`), ringIds.map(vid)),
      ...holes.map((h, i) => createHoleRing(asRingId(`${id}-h${String(i)}`), h.map(vid), asRingId(`${id}-r`))),
    ]),
  );

// A=(0,0)-(10,10)、B=(10,0)-(20,10)。共有辺は s1(10,0)–s2(10,10)。B の輪では s2→s1 が
// 閉じる辺（最後 → 最初）になるので、閉じる辺の一致も一緒に見る。
const S1 = v('s1', 10, 0);
const S2 = v('s2', 10, 10);
const A_V = [v('a0', 0, 0), S1, S2, v('a3', 0, 10)];
const B_V = [S1, v('b1', 20, 0), v('b2', 20, 10), S2];
const A = leaf('A', ['a0', 's1', 's2', 'a3']);
const B = leaf('B', ['s1', 'b1', 'b2', 's2']);
const NEW = v('new-1', 10, 5);
const A_AFTER = leaf('A', ['a0', 's1', 'new-1', 's2', 'a3']);

const project = (histories: FeatureHistory[]): DomainProject => ({
  histories,
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
  uiSettings: DEFAULT_UI_SETTINGS,
});

const twoHistories = (): DomainProject =>
  project([
    singleAnchorHistory('A', [A], createVertexStore(A_V), 0),
    singleAnchorHistory('B', [B], createVertexStore(B_V), 0),
  ]);

/** 吸着先 t を持つ履歴。t は 0 年に (10,5)、2500 年から (12,5)。 */
function movingTargetHistory(): FeatureHistory {
  const mk = (anchorId: string, vs: readonly Vertex[]) =>
    createAnchor(asAnchorId(anchorId), createAnchorSnapshot([], createVertexStore(vs)));
  return {
    featureId: asFeatureId('T'),
    series: normalizeSeries(
      [
        createAnchorEntry(mk('T-0', [v('t', 10, 5)]), T0, null),
        createAnchorEntry(mk('T-2500', [v('t', 12, 5)]), timePointYear(2500), null),
      ],
      CAL,
    ),
  };
}

const edgeAddSnapshot = (extra: Partial<FeatureSnapshot> = {}): FeatureSnapshot => ({
  feature: A_AFTER,
  vertices: [NEW],
  edgeInsert: { startVertexId: vid('s1'), endVertexId: vid('s2'), vertexId: vid('new-1') },
  ...extra,
});

/** その時刻の写しから地物を引く（どの履歴に居てもよい）。 */
function featureAt(root: DomainProject, id: string, year = 0): Feature | undefined {
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === asFeatureId(id));
    if (f !== undefined) return f;
  }
  return undefined;
}

function idsOf(f: Feature | undefined): string[][] {
  if (f === undefined) return [];
  if (f.kind === FEATURE_KIND.Leaf) return f.shape.rings.map((r) => r.vertexIds.map(String));
  if (f.kind === FEATURE_KIND.Line) return [f.vertexIds.map(String)];
  return [];
}

function storeOf(root: DomainProject, historyId: string, year = 0) {
  const h = root.histories.find((x) => x.featureId === asFeatureId(historyId))!;
  const r = resolveAt(h.series, timePointYear(year), CAL);
  if (r.kind !== 'present') throw new Error('no snapshot');
  return r.entry.anchor.snapshot.vertices;
}

describe('applyEditProposal — 辺に足した頂点を、その辺を共有する地物にも入れる', () => {
  it('別の履歴に居る隣（閉じる辺で共有）にも同じ id が入り、体も届く', () => {
    const after = applyEditProposal(
      twoHistories(),
      createEditProposal(asFeatureId('A'), T0, edgeAddSnapshot()),
      CAL,
    );
    expect(idsOf(featureAt(after, 'A'))).toEqual([['a0', 's1', 'new-1', 's2', 'a3']]);
    // B の輪は s1, b1, b2, s2 で、s2 → s1 が閉じる辺。その間（最後）に入る。
    expect(idsOf(featureAt(after, 'B'))).toEqual([['s1', 'b1', 'b2', 's2', 'new-1']]);
    expect(getVertex(storeOf(after, 'B'), vid('new-1'))?.coordinate).toEqual(
      createCoordinate(10, 5),
    );
  });

  it('飛び地の輪の辺に足すと、親の穴の輪（逆向きに引いている）にも入る', () => {
    // 親 P は大きな四角に穴を持ち、穴は飛び地 E の輪を逆向きに引いている。
    const pV = [v('p0', -50, -50), v('p1', 50, -50), v('p2', 50, 50), v('p3', -50, 50)];
    const eV = [v('e0', 0, 0), v('e1', 10, 0), v('e2', 10, 10), v('e3', 0, 10)];
    const P = leaf('P', ['p0', 'p1', 'p2', 'p3'], [['e3', 'e2', 'e1', 'e0']]);
    const E = leaf('E', ['e0', 'e1', 'e2', 'e3']);
    const root = project([
      singleAnchorHistory('P', [P], createVertexStore([...pV, ...eV]), 0),
      singleAnchorHistory('E', [E], createVertexStore(eV), 0),
    ]);
    const n = v('n', 5, 0);
    const after = applyEditProposal(
      root,
      createEditProposal(asFeatureId('E'), T0, {
        feature: leaf('E', ['e0', 'n', 'e1', 'e2', 'e3']),
        vertices: [n],
        edgeInsert: { startVertexId: vid('e0'), endVertexId: vid('e1'), vertexId: vid('n') },
      }),
      CAL,
    );
    expect(idsOf(featureAt(after, 'P'))).toEqual([
      ['p0', 'p1', 'p2', 'p3'],
      ['e3', 'e2', 'e1', 'n', 'e0'],
    ]);
  });

  it('線の辺に足すと、その辺を引いている別の線にも入る（線どうしの共有。線は閉じる辺を持たない）', () => {
    const line = (id: string, ids: readonly string[]) =>
      createLineFeature(asFeatureId(id), createBasicAttributes(id, 0, 100), pointLineColorOf(COLOR), ids.map(vid));
    const x0 = v('x0', 10, -10);
    const root = project([
      singleAnchorHistory('L', [line('L', ['s1', 's2'])], createVertexStore([S1, S2]), 0),
      // M は x0 → s1 → s2。閉じる辺（s2 → x0）は無いので、入るのは s1–s2 の間だけ。
      singleAnchorHistory('M', [line('M', ['x0', 's1', 's2'])], createVertexStore([x0, S1, S2]), 0),
    ]);
    const after = applyEditProposal(
      root,
      createEditProposal(asFeatureId('L'), T0, {
        feature: line('L', ['s1', 'new-1', 's2']),
        vertices: [NEW],
        edgeInsert: { startVertexId: vid('s1'), endVertexId: vid('s2'), vertexId: vid('new-1') },
      }),
      CAL,
    );
    expect(idsOf(featureAt(after, 'L'))).toEqual([['s1', 'new-1', 's2']]);
    expect(idsOf(featureAt(after, 'M'))).toEqual([['x0', 's1', 'new-1', 's2']]);
    expect(getVertex(storeOf(after, 'M'), vid('new-1'))?.coordinate).toEqual(createCoordinate(10, 5));
  });

  it('辺を共有していない地物の履歴は同じ値のまま（触らない）', () => {
    const C = leaf('C', ['c0', 'c1', 'c2']);
    const cV = [v('c0', 50, 50), v('c1', 60, 50), v('c2', 60, 60)];
    const root = project([
      singleAnchorHistory('A', [A], createVertexStore(A_V), 0),
      singleAnchorHistory('C', [C], createVertexStore(cV), 0),
    ]);
    const after = applyEditProposal(
      root,
      createEditProposal(asFeatureId('A'), T0, edgeAddSnapshot()),
      CAL,
    );
    expect(after.histories[1]).toBe(root.histories[1]);
  });

  // 再検証 重 2-1: 隣どうしで錨の切れ目が違っても、後ろの年に T 字を残さない。
  /** `id` の履歴を、0 年と `laterYear` 年の 2 つの錨（中身は同じ）で作る。 */
  function twoAnchorHistory(
    id: string,
    features: readonly Feature[],
    vertices: readonly Vertex[],
    laterYear: number,
  ): FeatureHistory {
    const early = createAnchor(asAnchorId(`${id}-0`), createAnchorSnapshot(features, createVertexStore(vertices)));
    const later = createAnchor(
      asAnchorId(`${id}-${String(laterYear)}`),
      createAnchorSnapshot(features, createVertexStore(vertices)),
    );
    return {
      featureId: asFeatureId(id),
      series: normalizeSeries(
        [
          createAnchorEntry(early, T0, timePointYear(laterYear)),
          createAnchorEntry(later, timePointYear(laterYear), null),
        ],
        CAL,
      ),
    };
  }

  it('隣（B）だけが後ろの年に錨を持っていても、その錨にも同じ頂点が入る（後ろの年に T 字を残さない）', () => {
    const root = project([
      singleAnchorHistory('A', [A], createVertexStore(A_V), 0),
      twoAnchorHistory('B', [B], B_V, 50),
    ]);
    const after = applyEditProposal(
      root,
      createEditProposal(asFeatureId('A'), T0, edgeAddSnapshot()),
      CAL,
    );
    for (const year of [0, 60]) {
      expect(idsOf(featureAt(after, 'A', year))).toEqual([['a0', 's1', 'new-1', 's2', 'a3']]);
      expect(idsOf(featureAt(after, 'B', year))).toEqual([['s1', 'b1', 'b2', 's2', 'new-1']]);
    }
    expect(getVertex(storeOf(after, 'B', 60), vid('new-1'))?.coordinate).toEqual(
      createCoordinate(10, 5),
    );
  });

  it('押した地物（A）だけが後ろの年に錨を持っていても、A の後ろの錨にも入る（逆向きの T 字を残さない）', () => {
    const root = project([
      twoAnchorHistory('A', [A], A_V, 50),
      singleAnchorHistory('B', [B], createVertexStore(B_V), 0),
    ]);
    const after = applyEditProposal(
      root,
      createEditProposal(asFeatureId('A'), T0, edgeAddSnapshot()),
      CAL,
    );
    for (const year of [0, 60]) {
      expect(idsOf(featureAt(after, 'A', year))).toEqual([['a0', 's1', 'new-1', 's2', 'a3']]);
      expect(idsOf(featureAt(after, 'B', year))).toEqual([['s1', 'b1', 'b2', 's2', 'new-1']]);
    }
  });

  it('a と b が続かなくなった錨には入れず、また a–b が続く形に戻った錨には入れる（B150）', () => {
    // B は 50 年に共有辺の間へ自分の頂点 m を足し、80 年にはまた a–b が続く形に戻っている。
    // 以前は 50 年で打ち切り、80 年の B は new-1 を持たなかった（終わりの無い A とのあいだに T 字）。
    const m = v('m', 10, 7);
    const bMid = leaf('B', ['s1', 'b1', 'b2', 's2', 'm']);
    const mk = (anchorId: string, f: Feature, vs: readonly Vertex[]) =>
      createAnchor(asAnchorId(anchorId), createAnchorSnapshot([f], createVertexStore(vs)));
    const bHistory: FeatureHistory = {
      featureId: asFeatureId('B'),
      series: normalizeSeries(
        [
          createAnchorEntry(mk('B-0', B, B_V), T0, timePointYear(50)),
          createAnchorEntry(mk('B-50', bMid, [...B_V, m]), timePointYear(50), timePointYear(80)),
          createAnchorEntry(mk('B-80', B, B_V), timePointYear(80), null),
        ],
        CAL,
      ),
    };
    const root = project([singleAnchorHistory('A', [A], createVertexStore(A_V), 0), bHistory]);
    const after = applyEditProposal(
      root,
      createEditProposal(asFeatureId('A'), T0, edgeAddSnapshot()),
      CAL,
    );
    expect(idsOf(featureAt(after, 'B', 0))).toEqual([['s1', 'b1', 'b2', 's2', 'new-1']]);
    expect(idsOf(featureAt(after, 'B', 60))).toEqual([['s1', 'b1', 'b2', 's2', 'm']]);
    expect(idsOf(featureAt(after, 'B', 90))).toEqual([['s1', 'b1', 'b2', 's2', 'new-1']]);
  });

  it('足した頂点は、辺の上から動かしていなくても、辺の外へ引いていても、T より前の錨には入れない', () => {
    const early = createAnchor(asAnchorId('B-m10'), createAnchorSnapshot([B], createVertexStore(B_V)));
    const atZero = createAnchor(asAnchorId('B-0'), createAnchorSnapshot([B], createVertexStore(B_V)));
    const bHistory: FeatureHistory = {
      featureId: asFeatureId('B'),
      series: normalizeSeries(
        [
          createAnchorEntry(early, timePointYear(-10), T0),
          createAnchorEntry(atZero, T0, null),
        ],
        CAL,
      ),
    };
    const root = project([singleAnchorHistory('A', [A], createVertexStore(A_V), 0), bHistory]);
    for (const at of [v('new-1', 10, 5), v('new-1', 12, 5)]) {
      const after = applyEditProposal(
        root,
        createEditProposal(asFeatureId('A'), T0, edgeAddSnapshot({ vertices: [at] })),
        CAL,
      );
      expect(idsOf(featureAt(after, 'B', -5))).toEqual([['s1', 'b1', 'b2', 's2']]);
      expect(idsOf(featureAt(after, 'B', 0))).toEqual([['s1', 'b1', 'b2', 's2', 'new-1']]);
    }
  });

  // 再検証 重 2-2: 押した地物が同じ辺を 2 つの輪で引いている（隣り合う穴どうし）。
  it('押した地物の別の輪（隣り合う穴）が同じ辺を引いていれば、その輪にも入る', () => {
    // 親 P の 2 つの穴 h0・h1 が辺 q1–q2 を共有している。h0 の辺に足す。
    const pV = [v('p0', -50, -50), v('p1', 50, -50), v('p2', 50, 50), v('p3', -50, 50)];
    const qV = [
      v('q0', 0, 0),
      v('q1', 10, 0),
      v('q2', 10, 10),
      v('q3', 0, 10),
      v('r1', 20, 0),
      v('r2', 20, 10),
    ];
    const P = leaf('P', ['p0', 'p1', 'p2', 'p3'], [
      ['q0', 'q1', 'q2', 'q3'],
      ['q1', 'r1', 'r2', 'q2'],
    ]);
    const root = project([singleAnchorHistory('P', [P], createVertexStore([...pV, ...qV]), 0)]);
    const n = v('n', 10, 5);
    const pAfter = leaf('P', ['p0', 'p1', 'p2', 'p3'], [
      ['q0', 'q1', 'n', 'q2', 'q3'],
      ['q1', 'r1', 'r2', 'q2'],
    ]);
    const after = applyEditProposal(
      root,
      createEditProposal(asFeatureId('P'), T0, {
        feature: pAfter,
        vertices: [n],
        edgeInsert: { startVertexId: vid('q1'), endVertexId: vid('q2'), vertexId: vid('n') },
      }),
      CAL,
    );
    expect(idsOf(featureAt(after, 'P'))).toEqual([
      ['p0', 'p1', 'p2', 'p3'],
      ['q0', 'q1', 'n', 'q2', 'q3'],
      ['q1', 'r1', 'r2', 'q2', 'n'],
    ]);
  });

  it('確定で吸着が共有に変わったときは、隣にも共有先の id を入れる（同じ座標に別 id を作らない）', () => {
    // 足した頂点を、どの地物も引いていない独立の点 t に吸着させて離した、と見立てる。
    const t = v('t', 10, 5);
    const root = project([
      singleAnchorHistory('A', [A], createVertexStore(A_V), 0),
      singleAnchorHistory('B', [B], createVertexStore(B_V), 0),
      singleAnchorHistory('T', [], createVertexStore([t]), 0),
    ]);
    const after = applyEditProposal(
      root,
      createEditProposal(
        asFeatureId('A'),
        T0,
        edgeAddSnapshot({ sharePair: { dragged: vid('new-1'), target: vid('t') } }),
      ),
      CAL,
    );
    expect(idsOf(featureAt(after, 'A'))).toEqual([['a0', 's1', 't', 's2', 'a3']]);
    expect(idsOf(featureAt(after, 'B'))).toEqual([['s1', 'b1', 'b2', 's2', 't']]);
    expect(idsOf(featureAt(after, 'B')).flat()).not.toContain('new-1');
  });

  it('共有先の id を隣が既にどこかで引いているなら、隣には入れない（同じ頂点を 2 度引かせない）', () => {
    // B が t を別の所で既に引いている。
    const t = v('t', 10, 5);
    const root = project([
      singleAnchorHistory('A', [A], createVertexStore(A_V), 0),
      singleAnchorHistory('B', [leaf('B', ['s1', 'b1', 't', 'b2', 's2'])], createVertexStore([...B_V, t]), 0),
    ]);
    const after = applyEditProposal(
      root,
      createEditProposal(
        asFeatureId('A'),
        T0,
        edgeAddSnapshot({ sharePair: { dragged: vid('new-1'), target: vid('t') } }),
      ),
      CAL,
    );
    expect(idsOf(featureAt(after, 'B'))).toEqual([['s1', 'b1', 't', 'b2', 's2']]);
  });

  it('共有先の id を隣が既にどこかで引いているなら、隣の記録は同じ値のまま（押した年に錨を立てず、後ろの錨も書き換えない）', () => {
    // B は 0 年と 1000 年の歴史の錨のどちらでも t を別の箇所で参照し、辺 s1–s2 も持つ。500 年に A の辺へ追加して t
    // に吸着させる。並べる手順はすでに並びにある id を飛ばすため、輪の中身だけ見るとガードがなくても同じになる。
    // ガードがないと、何も追加されないのに B の 500 年に歴史の錨が増え、1000 年の錨が同じ内容の新しい値に置き換わる。
    const t = v('t', 20, 5);
    const bWithT = leaf('B', ['s1', 'b1', 't', 'b2', 's2']);
    const root = project([
      singleAnchorHistory('A', [A], createVertexStore(A_V), 0),
      twoAnchorHistory('B', [bWithT], [...B_V, t], 1000),
    ]);
    const after = applyEditProposal(
      root,
      createEditProposal(
        asFeatureId('A'),
        timePointYear(500),
        edgeAddSnapshot({ sharePair: { dragged: vid('new-1'), target: vid('t') } }),
      ),
      CAL,
    );
    expect(idsOf(featureAt(after, 'A', 500))).toEqual([['a0', 's1', 't', 's2', 'a3']]);
    expect(after.histories[1]).toBe(root.histories[1]);
  });

  it('共有先が後の年に動くなら、その年をまたぐ錨を割り、先は共有先の id を動いた座標で持つ（所有者の裁定 2026-11-08: 一緒に動く）', () => {
    // t は 2500 年に動く。A・B の錨は 1 本で 2500 年をまたぐ。
    const root = project([
      singleAnchorHistory('A', [A], createVertexStore(A_V), 0),
      singleAnchorHistory('B', [B], createVertexStore(B_V), 0),
      movingTargetHistory(),
    ]);
    const after = applyEditProposal(
      root,
      createEditProposal(
        asFeatureId('A'),
        T0,
        edgeAddSnapshot({ sharePair: { dragged: vid('new-1'), target: vid('t') } }),
      ),
      CAL,
    );
    // 2500 年の手前は共有先の id を吸着の座標で。
    expect(idsOf(featureAt(after, 'A', 0))).toEqual([['a0', 's1', 't', 's2', 'a3']]);
    expect(idsOf(featureAt(after, 'B', 0))).toEqual([['s1', 'b1', 'b2', 's2', 't']]);
    expect(getVertex(storeOf(after, 'A', 0), vid('t'))?.coordinate).toEqual(createCoordinate(10, 5));
    // 2500 年からも共有先の id のまま、動いた座標で持つ。共有先（T）の錨はそのまま。
    expect(idsOf(featureAt(after, 'A', 2500))).toEqual([['a0', 's1', 't', 's2', 'a3']]);
    expect(idsOf(featureAt(after, 'B', 2500))).toEqual([['s1', 'b1', 'b2', 's2', 't']]);
    expect(getVertex(storeOf(after, 'A', 2500), vid('t'))?.coordinate).toEqual(createCoordinate(12, 5));
    expect(getVertex(storeOf(after, 'B', 2500), vid('t'))?.coordinate).toEqual(createCoordinate(12, 5));
    expect(getVertex(storeOf(after, 'A', 2500), vid('new-1'))).toBeUndefined();
    expect(getVertex(storeOf(after, 'T', 2500), vid('t'))?.coordinate).toEqual(createCoordinate(12, 5));
    expect(after.histories.find((h) => h.featureId === asFeatureId('T'))).toBe(root.histories[2]);
    expect(after.histories.find((h) => h.featureId === asFeatureId('A'))!.series.entries).toHaveLength(2);
    expect(after.histories.find((h) => h.featureId === asFeatureId('B'))!.series.entries).toHaveLength(2);
    expect(
      checkConsistency(after, CAL).inconsistencies.map((i) => i.kind),
    ).not.toContain(INCONSISTENCY.VertexCoordinateDivergence);
  });

  it('共有先が動く年に始まる錨には共有先の id が動いた座標で入る。その年に錨が始まる履歴は増えない', () => {
    // B は 2500 年にも錨を持つ（形は同じ）。A は 1 本で 2500 年をまたぐ。
    const mk = (anchorId: string, f: Feature, vs: readonly Vertex[]) =>
      createAnchor(asAnchorId(anchorId), createAnchorSnapshot([f], createVertexStore(vs)));
    const bHistory: FeatureHistory = {
      featureId: asFeatureId('B'),
      series: normalizeSeries(
        [
          createAnchorEntry(mk('B-0', B, B_V), T0, null),
          createAnchorEntry(mk('B-2500', B, B_V), timePointYear(2500), null),
        ],
        CAL,
      ),
    };
    const root = project([
      singleAnchorHistory('A', [A], createVertexStore(A_V), 0),
      bHistory,
      movingTargetHistory(),
    ]);
    const after = applyEditProposal(
      root,
      createEditProposal(
        asFeatureId('A'),
        T0,
        edgeAddSnapshot({ sharePair: { dragged: vid('new-1'), target: vid('t') } }),
      ),
      CAL,
    );
    expect(idsOf(featureAt(after, 'B', 0))).toEqual([['s1', 'b1', 'b2', 's2', 't']]);
    expect(idsOf(featureAt(after, 'B', 2500))).toEqual([['s1', 'b1', 'b2', 's2', 't']]);
    expect(getVertex(storeOf(after, 'B', 2500), vid('t'))?.coordinate).toEqual(createCoordinate(12, 5));
    expect(after.histories.find((h) => h.featureId === asFeatureId('B'))!.series.entries).toHaveLength(2);
    expect(after.histories.find((h) => h.featureId === asFeatureId('A'))!.series.entries).toHaveLength(2);
    expect(
      checkConsistency(after, CAL).inconsistencies.map((i) => i.kind),
    ).not.toContain(INCONSISTENCY.VertexCoordinateDivergence);
  });

  it('edgeInsert が無い編集（頂点の移動など）では隣に何も足さない', () => {
    const root = twoHistories();
    const after = applyEditProposal(
      root,
      createEditProposal(asFeatureId('A'), T0, { feature: A, vertices: [v('a0', 1, 1)] }),
      CAL,
    );
    expect(idsOf(featureAt(after, 'B'))).toEqual([['s1', 'b1', 'b2', 's2']]);
  });
});

// --- B150: 後ろの錨への引き継ぎを、分けるの切り口（B144・B145）と同じ規則にする -----------------------

/** `[開始の年, 地物, 頂点]` を古い順に並べた履歴（終わりは次の錨の開始）。 */
function historyOverOf(
  id: string,
  anchors: readonly (readonly [number, Feature, readonly Vertex[]])[],
): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      anchors.map(([year, f, vs], i) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`${id}-${String(year)}`), createAnchorSnapshot([f], createVertexStore(vs))),
          timePointYear(year),
          i + 1 < anchors.length ? timePointYear(anchors[i + 1]![0]) : null,
        ),
      ),
      CAL,
    ),
  };
}

/** 地物 `id` が `year` 年に引く座標の並び（領土の輪）。 */
function coordsOf(root: DomainProject, id: string, year: number): [number, number][] {
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === asFeatureId(id));
    if (f?.kind !== FEATURE_KIND.Leaf) continue;
    return f.shape.rings[0]!.vertexIds.map((x) => {
      const b = getVertex(r.entry.anchor.snapshot.vertices, x)!;
      return [b.coordinate.lon, b.coordinate.lat];
    });
  }
  throw new Error(`${id} は ${String(year)} 年に居ない`);
}

const bWithS1 = (lon: number, lat: number) => [v('s1', lon, lat), v('b1', 20, 0), v('b2', 20, 10), S2];

/** 読み込みの検査が言う、面の重なり・末端の排他の食い違い。 */
function spatialKinds(root: DomainProject): string[] {
  return checkConsistency(root, CAL)
    .inconsistencies.map((i) => i.kind)
    .filter((k) => k === INCONSISTENCY.AnchorSpatialOverlap || k === INCONSISTENCY.TerminalExclusion);
}

/** 読み込みの検査が言う、同じ id の座標の食い違い。 */
function divergenceKinds(root: DomainProject): string[] {
  return checkConsistency(root, CAL)
    .inconsistencies.map((i) => i.kind)
    .filter((k) => k === INCONSISTENCY.VertexCoordinateDivergence);
}

describe('applyEditProposal — 辺に足した頂点の後ろの錨への引き継ぎ（B150）', () => {
  it('隣がその辺を引かない後ろの錨は飛ばし、その先で元の辺に戻った錨には入れる', () => {
    // B は 30 年に遠くへ移り（A と何も共有しない）、60 年に元の形へ戻る。
    const far = leaf('B', ['f0', 'f1', 'f2', 'f3']);
    const farV = [v('f0', 30, 0), v('f1', 40, 0), v('f2', 40, 10), v('f3', 30, 10)];
    const root = project([
      singleAnchorHistory('A', [A], createVertexStore(A_V), 0),
      historyOverOf('B', [
        [0, B, B_V],
        [30, far, farV],
        [60, B, B_V],
      ]),
    ]);
    const after = applyEditProposal(root, createEditProposal(asFeatureId('A'), T0, edgeAddSnapshot()), CAL);
    expect(idsOf(featureAt(after, 'B', 40))).toEqual([['f0', 'f1', 'f2', 'f3']]);
    // A は終わりの無い錨で new-1 を引き続けるので、B も 60 年に new-1 を引く（T 字を残さない）。
    expect(idsOf(featureAt(after, 'B', 70))).toEqual([['s1', 'b1', 'b2', 's2', 'new-1']]);
  });

  it('ドラッグで辺の外に置いた頂点も、隣の中身の同じ後ろの錨に入る（審査の指摘 1）', () => {
    // 足した頂点を (12,5) へドラッグして確定した（体は離した位置）。B は 50 年に名前だけ変えた錨を持つ。
    const dragged = v('new-1', 12, 5);
    const root = project([
      singleAnchorHistory('A', [A], createVertexStore(A_V), 0),
      historyOverOf('B', [
        [0, B, B_V],
        [50, B, B_V],
      ]),
    ]);
    const after = applyEditProposal(
      root,
      createEditProposal(asFeatureId('A'), T0, edgeAddSnapshot({ vertices: [dragged] })),
      CAL,
    );
    for (const year of [0, 60]) {
      expect(idsOf(featureAt(after, 'B', year)), `${String(year)} 年`).toEqual([['s1', 'b1', 'b2', 's2', 'new-1']]);
    }
    expect(spatialKinds(after)).toEqual([]);
  });

  it('吸着で辺の外の点に付けた頂点も、隣の中身の同じ後ろの錨に入る（審査の指摘 1）', () => {
    const t = v('t', 12, 5);
    const root = project([
      singleAnchorHistory('A', [A], createVertexStore(A_V), 0),
      historyOverOf('B', [
        [0, B, B_V],
        [50, B, B_V],
      ]),
      singleAnchorHistory('T', [], createVertexStore([t]), 0),
    ]);
    const after = applyEditProposal(
      root,
      createEditProposal(
        asFeatureId('A'),
        T0,
        edgeAddSnapshot({ vertices: [v('new-1', 12, 5)], sharePair: { dragged: vid('new-1'), target: vid('t') } }),
      ),
      CAL,
    );
    for (const year of [0, 60]) {
      expect(idsOf(featureAt(after, 'B', year)), `${String(year)} 年`).toEqual([['s1', 'b1', 'b2', 's2', 't']]);
    }
    expect(spatialKinds(after)).toEqual([]);
  });

  it('辺の端が後ろの錨で動いていれば、その錨には入れない（押した地物と隣が同じ移動を記録している形）', () => {
    // A と B が 50 年に s1 を (14,0) へ動かす（同じ id の座標は年の中で 1 つ）。
    const aMoved = [v('a0', 0, 0), v('s1', 14, 0), S2, v('a3', 0, 10)];
    const root = project([
      historyOverOf('A', [
        [0, A, A_V],
        [50, A, aMoved],
      ]),
      historyOverOf('B', [
        [0, B, B_V],
        [50, B, bWithS1(14, 0)],
      ]),
    ]);
    const after = applyEditProposal(root, createEditProposal(asFeatureId('A'), T0, edgeAddSnapshot()), CAL);
    expect(idsOf(featureAt(after, 'B', 0))).toEqual([['s1', 'b1', 'b2', 's2', 'new-1']]);
    expect(idsOf(featureAt(after, 'A', 60))).toEqual([['a0', 's1', 's2', 'a3']]);
    expect(coordsOf(after, 'B', 60)).toEqual([
      [14, 0],
      [20, 0],
      [20, 10],
      [10, 10],
    ]);
    expect(divergenceKinds(after)).toEqual([]);
  });

  it.each([
    { at: v('new-1', 10, 5), carried: true },
    { at: v('new-1', 12, 5), carried: false },
  ])('辺の端を延長上へ動かした錨に頂点を引き継ぐか: $carried', ({ at, carried }) => {
    // A と B が 50 年に s1 を (10,-4) へ動かす。足した位置が新しい辺の途中なら、その年の両側に同じ頂点が入る。
    const aMoved = [v('a0', 0, 0), v('s1', 10, -4), S2, v('a3', 0, 10)];
    const root = project([
      historyOverOf('A', [
        [0, A, A_V],
        [50, A, aMoved],
      ]),
      historyOverOf('B', [
        [0, B, B_V],
        [50, B, bWithS1(10, -4)],
      ]),
    ]);
    const after = applyEditProposal(
      root,
      createEditProposal(asFeatureId('A'), T0, edgeAddSnapshot({ vertices: [at] })),
      CAL,
    );
    const added = carried ? ['new-1'] : [];
    expect(idsOf(featureAt(after, 'A', 60))).toEqual([['a0', 's1', ...added, 's2', 'a3']]);
    expect(idsOf(featureAt(after, 'B', 60))).toEqual([['s1', 'b1', 'b2', 's2', ...added]]);
    expect(divergenceKinds(after)).toEqual([]);
  });

  it('辺の端が動いてから元の座標に戻った錨には、また入れる（審査の指摘 2 と同じ形）', () => {
    // A と B が 50 年に s1 を (14,0) へ動かし、80 年に (10,0) へ戻す。
    const aMoved = [v('a0', 0, 0), v('s1', 14, 0), S2, v('a3', 0, 10)];
    const root = project([
      historyOverOf('A', [
        [0, A, A_V],
        [50, A, aMoved],
        [80, A, A_V],
      ]),
      historyOverOf('B', [
        [0, B, B_V],
        [50, B, bWithS1(14, 0)],
        [80, B, B_V],
      ]),
    ]);
    const after = applyEditProposal(root, createEditProposal(asFeatureId('A'), T0, edgeAddSnapshot()), CAL);
    expect(idsOf(featureAt(after, 'A', 60))).toEqual([['a0', 's1', 's2', 'a3']]);
    expect(idsOf(featureAt(after, 'B', 60))).toEqual([['s1', 'b1', 'b2', 's2']]);
    expect(idsOf(featureAt(after, 'A', 90))).toEqual([['a0', 's1', 'new-1', 's2', 'a3']]);
    expect(idsOf(featureAt(after, 'B', 90))).toEqual([['s1', 'b1', 'b2', 's2', 'new-1']]);
    expect(divergenceKinds(after)).toEqual([]);
  });
});
