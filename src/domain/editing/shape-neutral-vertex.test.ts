// B368 の S1: 形を変えない頂点を入れる部品（`shape-neutral-vertex.ts` の `insertCollinearVertex` と `closeOverTime`）。
// まだどの確定の経路からも
// 呼ばない（S2 以降）ので、部品だけを材料に当てる。
//
// 見るもの:
//   - 錨を挿さない（どの履歴の錨の始まりも変わらない）。
//   - 同じ辺を同じ座標で持つ全部の面情報の全部の錨に入る（隣にだけ前の錨へ入れると逆向きの T 字。§2.1）。
//   - 例外の形（頂点が後の年・前の年に別の座標）と、年の重なりで閉じる決め方（§2.2）。
//   - 順を入れ替えても同じ記録（原則 3）。
//   - 経度 ±180 と目盛りの外の体（教訓 §5.107）。
//   - 斜めの辺で、前の年へ入れても重なりの検出が新しい組を出さないか（§3.4）。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { applyPastEdit, createAnchorEntry, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature, createLineFeature, FEATURE_KIND, type Feature } from '../feature';
import { quantizeCoordinate } from '../geometry/quantize';
import { buildForest } from '../hierarchy/forest';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { checkConsistency, detectUnsharedSeamInconsistencies, INCONSISTENCY } from '../persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { detectTerminalOverlaps } from '../spatial/overlap';
import { extractTerminalShapes } from '../spatial/terminals';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { closeOverTime, dropCollinearVertex, insertCollinearVertex, LEFTOVER, NOT_APPLIED, type CollinearEdge } from './shape-neutral-vertex';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const Y = timePointYear;
const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), createCoordinate(lon, lat));

/** 面情報 `id`（名前 `name`）。`corners` の頂点を順に引く 1 本の領土リング。 */
function leaf(id: string, corners: readonly Vertex[], name = id): Feature {
  return createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), corners.map((c) => c.id))]),
  );
}

interface Rec {
  readonly start: number;
  readonly end?: number;
  readonly feature: Feature;
  readonly vertices: readonly Vertex[];
}

/** 地物 `id` の履歴。記録は始まりの順に渡す。 */
function hist(id: string, records: readonly Rec[]): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: {
      entries: records.map((r) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`${id}-${String(r.start)}`), createAnchorSnapshot([r.feature], createVertexStore(r.vertices))),
          Y(r.start),
          r.end === undefined ? null : Y(r.end),
        ),
      ),
    },
  };
}

const edgeOf = (a: string, b: string): CollinearEdge => ({
  a: new Set([asVertexId(a)]),
  b: new Set([asVertexId(b)]),
});

const historyOf = (hs: readonly FeatureHistory[], id: string): FeatureHistory =>
  hs.find((h) => h.featureId === asFeatureId(id))!;

const starts = (hs: readonly FeatureHistory[], id: string): number[] =>
  historyOf(hs, id).series.entries.map((e) => (e.start as { year: number }).year);

/** 地物 `id` の、i 番目の錨の領土リングの頂点 id。 */
const ringOf = (hs: readonly FeatureHistory[], id: string, i: number): string[] => {
  const f = historyOf(hs, id).series.entries[i]!.anchor.snapshot.features.find((x) => x.id === asFeatureId(id))!;
  if (f.kind === FEATURE_KIND.Line) return f.vertexIds.map(String);
  if (f.kind !== FEATURE_KIND.Leaf) return [];
  return f.shape.rings[0]!.vertexIds.map(String);
};

/** 共有頂点でつながっていない境の行（全部の年。`detail:地物,地物@年`）。 */
const seamRows = (hs: readonly FeatureHistory[]): string[] =>
  detectUnsharedSeamInconsistencies(hs, CAL).map(
    (i) => `${i.detail ?? ''}:${i.featureIds.map(String).sort().join(',')}@${String((i.atTime as { year?: number } | undefined)?.year)}`,
  );

// 材料: E（0..10 × 0..10）と B（10..20 × 0..10）が辺 s1(10,0)–s2(10,10) を共有する。入れる頂点 m は辺の途中 (10,5)。
const E_V = [v('e0', 0, 0), v('s1', 10, 0), v('s2', 10, 10), v('e3', 0, 10)];
const B_V = [v('s1', 10, 0), v('b1', 20, 0), v('b2', 20, 10), v('s2', 10, 10)];
const E = leaf('E', E_V);
const B = leaf('B', B_V);
const M = v('m', 10, 5);
const SHARED = edgeOf('s1', 's2');
/** s2 を (12,12) へ動かした形（端が動いた錨）。 */
const E_MOVED_V = [v('e0', 0, 0), v('s1', 10, 0), v('s2', 12, 12), v('e3', 0, 10)];
const B_MOVED_V = [v('s1', 10, 0), v('b1', 20, 0), v('b2', 20, 10), v('s2', 12, 12)];
/** 頂点 m を (30,30) に持つ面情報 G（m の id が別の座標で記録にある形）。 */
const G_V = [v('m', 30, 30), v('g1', 40, 30), v('g2', 40, 40)];
const G = leaf('G', G_V);

describe('B368 S4 — 一直線の頂点を錨を割らずに落とす', () => {
  const ev = [...E_V.slice(0, 2), M, ...E_V.slice(2)];
  const bv = [...B_V, M];
  const east = leaf('E', ev);
  const west = leaf('B', bv);

  it('1000 年の改名と 2000 年の頂点の片付けの順を入れ替えても、0 年・1000 年・3000 年の錨が同じになる', () => {
    const renamed = leaf('E', ev, '改名後の E');
    const hs = [
      hist('E', [{ start: 0, feature: east, vertices: ev }]),
      hist('B', [{ start: 0, feature: west, vertices: bv }, { start: 3000, feature: west, vertices: bv }]),
    ];
    const rename = (histories: readonly FeatureHistory[]) => histories.map((h) => {
      if (h.featureId !== east.id) return h;
      const snapshot = h.series.entries[0]!.anchor.snapshot;
      const f = snapshot.features[0]!;
      if (f.kind !== FEATURE_KIND.Leaf || renamed.kind !== FEATURE_KIND.Leaf) throw new Error('面情報が必要');
      const next = { ...f, attributes: renamed.attributes };
      return { ...h, series: { entries: [
        createAnchorEntry(h.series.entries[0]!.anchor, Y(0), Y(1000)),
        createAnchorEntry(createAnchor(asAnchorId('E-1000'), createAnchorSnapshot([next], snapshot.vertices)), Y(1000), null),
      ] } };
    });
    const drop = (histories: readonly FeatureHistory[]) => dropCollinearVertex(histories, M.id, Y(2000), CAL);
    const first = drop(rename(hs));
    expect(rename(drop(hs))).toEqual(first);
    expect([...drop([...rename(hs)].reverse())].reverse()).toEqual(first);
    expect(starts(first, 'E')).toEqual([0, 1000]);
    expect(starts(first, 'B')).toEqual([0, 3000]);
    for (const h of first) for (const e of h.series.entries) expect(getVertex(e.anchor.snapshot.vertices, M.id)).toBeUndefined();
    expect(seamRows(first)).toEqual([]);
    expect(drop(first)).toBe(first);
  });

  it('2000 年から角として使う面があると、そこから年が重なる錨を順につないで残す', () => {
    const triangle = [M, v('c1', 8, 4), v('c2', 8, 6)];
    const hs = [
      hist('E', [{ start: 0, end: 1500, feature: east, vertices: ev }]),
      hist('B', [{ start: 1000, feature: west, vertices: bv }]),
      hist('C', [{ start: 2000, feature: leaf('C', triangle), vertices: triangle }]),
    ];
    expect(dropCollinearVertex(hs, M.id, Y(1200), CAL)).toBe(hs);
  });

  it('対象外の面が 1500 年から一直線の頂点を使う場合も、その年まで続く直轄領の錨を残す', () => {
    const hs = [hist('E', [{ start: 0, feature: east, vertices: ev }]), hist('B', [{ start: 1500, feature: west, vertices: bv }])];
    expect(dropCollinearVertex(hs, M.id, Y(1000), CAL, (f) => f.id === east.id)).toBe(hs);
  });

  it('3000 年に頂点が辺に沿って動く: 3000 年の錨には残し、3000 年より前の錨からは落とす', () => {
    const moved = v('m', 10, 6);
    const hs = [
      hist('E', [{ start: 0, feature: east, vertices: ev }, { start: 3000, feature: east, vertices: ev.map((p) => p.id === M.id ? moved : p) }]),
      hist('B', [{ start: 0, feature: west, vertices: bv }, { start: 3000, feature: west, vertices: bv.map((p) => p.id === M.id ? moved : p) }]),
    ];
    const after = dropCollinearVertex(hs, M.id, Y(2000), CAL);
    for (const h of after) {
      expect(ringOf(after, String(h.featureId), 0)).not.toContain('m');
      expect(h.series.entries[1]).toBe(historyOf(hs, String(h.featureId)).series.entries[1]);
    }
    expect(seamRows(after)).toEqual([]);
  });

  it.each([180, -180])('経度 %s: 継ぎ目をまたぐ辺の途中から落とす', (lon) => {
    const m = v('seam', lon, 0);
    const a = v('a', 170, 0);
    const b = v('b', -170, 0);
    const vv = [a, m, b, v('c', -170, 10), v('d', 170, 10)];
    const hs = [hist('A', [{ start: 0, feature: leaf('A', vv), vertices: vv }])];
    const after = dropCollinearVertex(hs, m.id, Y(1000), CAL);
    expect(ringOf(after, 'A', 0)).toEqual(['a', 'b', 'c', 'd']);
    expect(starts(after, 'A')).toEqual([0]);
  });

  it('後の錨で同じ点の別の表記（-180）: 表記を今の体（180）へ揃えて全部の錨から落とす（B357）', () => {
    const m = v('m', 180, 5);
    const a = v('a', 180, 0);
    const b = v('b', 180, 10);
    const west = [v('w0', 170, 0), a, m, b, v('w3', 170, 10)];
    const east = [a, v('x1', -170, 0), v('x2', -170, 10), b, m];
    const later = (vv: readonly Vertex[]) => vv.map((p) => (p.id === m.id ? v('m', -180, 5) : p));
    const hs = [
      hist('W', [{ start: 0, feature: leaf('W', west), vertices: west }, { start: 3000, feature: leaf('W', later(west), '改名'), vertices: later(west) }]),
      hist('X', [{ start: 0, feature: leaf('X', east), vertices: east }, { start: 3000, feature: leaf('X', later(east), '改名'), vertices: later(east) }]),
    ];
    const after = dropCollinearVertex(hs, m.id, Y(2000), CAL);
    for (const id of ['W', 'X']) for (const i of [0, 1]) expect(ringOf(after, id, i)).not.toContain('m');
    expect(seamRows(after)).toEqual([]);
  });

  it('目盛りに丸めた斜めの共有辺では、両方から落として境を揃える', () => {
    const a = v('a', 10, 0);
    const b = v('b', 13, 7);
    const m = createVertex(asVertexId('m'), quantizeCoordinate(createCoordinate(10 + 6 / 7, 2)));
    const av = [v('a0', 0, 0), a, m, b, v('a3', 0, 7)];
    const zv = [a, v('z1', 20, 0), v('z2', 20, 7), b, m];
    const hs = [hist('A', [{ start: 0, feature: leaf('A', av), vertices: av }]), hist('Z', [{ start: 0, feature: leaf('Z', zv), vertices: zv }])];
    const after = dropCollinearVertex(hs, m.id, Y(1000), CAL);
    expect(ringOf(after, 'A', 0)).not.toContain('m');
    expect(ringOf(after, 'Z', 0)).not.toContain('m');
    expect(seamRows(after)).toEqual([]);
  });

  it('斜めの辺を真っすぐにすると前の年に別の面と重なる場合は、書き換えない', () => {
    const a = v('a', 10, 0);
    const b = v('b', 13, 7);
    const m = createVertex(asVertexId('m'), quantizeCoordinate(createCoordinate(10 + 6 / 7, 2)));
    const av = [v('a0', 0, 0), a, v('other-m', m.coordinate.lon, m.coordinate.lat), b, v('a3', 0, 7)];
    const zv = [a, v('z1', 20, 0), v('z2', 20, 7), b, m];
    const hs = [hist('A', [{ start: 0, end: 500, feature: leaf('A', av), vertices: av }]), hist('Z', [{ start: 0, feature: leaf('Z', zv), vertices: zv }])];
    expect(dropCollinearVertex(hs, m.id, Y(1000), CAL)).toBe(hs);
  });
});

describe('B368 S1 — 入れる: 錨を挿さず、同じ辺を持つ全部の錨に入れる（計画 §2.2）', () => {
  it('2500 年に入れる: B は 0 年の錨 1 本のまま、E は 0 年と 2500 年の両方の錨に入り、どの年も T 字が無い', () => {
    const hs = [
      hist('E', [{ start: 0, feature: E, vertices: E_V }, { start: 2500, feature: leaf('E', E_V, '改名後の E'), vertices: E_V }]),
      hist('B', [{ start: 0, feature: B, vertices: B_V }]),
    ];
    const r = insertCollinearVertex(hs, SHARED, [M], Y(2500), CAL);
    expect(r.applied).toBe(true);
    expect(r.leftover).toBe(LEFTOVER.None);
    expect(starts(r.histories, 'B')).toEqual([0]);
    expect(starts(r.histories, 'E')).toEqual([0, 2500]);
    expect(ringOf(r.histories, 'B', 0)).toEqual(['s1', 'b1', 'b2', 's2', 'm']);
    expect(ringOf(r.histories, 'E', 0)).toEqual(['e0', 's1', 'm', 's2', 'e3']);
    expect(ringOf(r.histories, 'E', 1)).toEqual(['e0', 's1', 'm', 's2', 'e3']);
    for (const h of r.histories) for (const e of h.series.entries) expect(getVertex(e.anchor.snapshot.vertices, M.id)).toEqual(M);
    expect(seamRows(r.histories)).toEqual([]);
  });

  it('対照（§2.1 のいちばん小さい読み）: 隣の前の錨にだけ入れると、元の地物の辺の途中に隣の頂点が乗る（逆向きの T 字）ので、部品は何も書かない', () => {
    const hs = [hist('E', [{ start: 0, feature: E, vertices: E_V }]), hist('B', [{ start: 0, feature: B, vertices: B_V }])];
    const onlyB = insertCollinearVertex(hs, SHARED, [M], Y(2500), CAL, (f) => f.id === asFeatureId('B'));
    expect(onlyB.notApplied).toBe(NOT_APPLIED.EarlierTJunction);
    expect(onlyB.histories).toBe(hs);
    expect(seamRows(onlyB.histories)).toEqual([]);
  });

  it('頂点が T の時点の辺の上に乗らない（形が変わる）なら何も書かず、applied は偽', () => {
    const hs = [hist('E', [{ start: 0, feature: E, vertices: E_V }]), hist('B', [{ start: 0, feature: B, vertices: B_V }])];
    const r = insertCollinearVertex(hs, SHARED, [v('m', 10.5, 5)], Y(2500), CAL);
    expect(r.applied).toBe(false);
    expect(r.histories).toBe(hs);
  });

  it('当て直しても変わらない（2 回目は同じ値を返す）。辺を持たない地物の履歴は同じ値のまま', () => {
    const far = leaf('C', [v('c0', 50, 50), v('c1', 60, 50), v('c2', 60, 60)]);
    const hs = [
      hist('E', [{ start: 0, feature: E, vertices: E_V }]),
      hist('B', [{ start: 0, feature: B, vertices: B_V }]),
      hist('C', [{ start: 0, feature: far, vertices: [v('c0', 50, 50), v('c1', 60, 50), v('c2', 60, 60)] }]),
    ];
    const once = insertCollinearVertex(hs, SHARED, [M], Y(2500), CAL);
    expect(historyOf(once.histories, 'C')).toBe(historyOf(hs, 'C'));
    const twice = insertCollinearVertex(once.histories, SHARED, [M], Y(2500), CAL);
    expect(twice.histories).toBe(once.histories);
  });

  it('端が後の年の錨で動いているなら、その錨には入れない（前の錨には入る）', () => {
    const hs = [
      hist('E', [{ start: 0, feature: E, vertices: E_V }, { start: 3000, feature: E, vertices: E_MOVED_V }]),
      hist('B', [{ start: 0, feature: B, vertices: B_V }, { start: 3000, feature: B, vertices: B_MOVED_V }]),
    ];
    const r = insertCollinearVertex(hs, SHARED, [M], Y(2000), CAL);
    expect(r.leftover).toBe(LEFTOVER.None);
    expect(ringOf(r.histories, 'E', 0)).toContain('m');
    expect(ringOf(r.histories, 'B', 0)).toContain('m');
    expect(ringOf(r.histories, 'E', 1)).not.toContain('m');
    expect(ringOf(r.histories, 'B', 1)).not.toContain('m');
    expect(starts(r.histories, 'B')).toEqual([0, 3000]);
    expect(seamRows(r.histories)).toEqual([]);
  });

  it('T に居ない地物の記録（前の年に終わった面情報）でも、同じ辺を同じ座標で持てば入る', () => {
    const hs = [
      hist('E', [{ start: 0, feature: E, vertices: E_V }]),
      hist('H', [{ start: 0, end: 1000, feature: leaf('H', B_V), vertices: B_V }]),
      hist('B', [{ start: 1000, feature: B, vertices: B_V }]),
    ];
    const r = insertCollinearVertex(hs, SHARED, [M], Y(2000), CAL);
    for (const id of ['E', 'H', 'B']) expect(ringOf(r.histories, id, 0)).toContain('m');
    expect(seamRows(r.histories)).toEqual([]);
  });

  it('takes が偽の地物（線情報）には入れない。省けば線情報の辺にも入る', () => {
    const line = createLineFeature(asFeatureId('L'), createBasicAttributes('L', 0, 9999), COLOR, [asVertexId('s1'), asVertexId('s2')]);
    const hs = [
      hist('E', [{ start: 0, feature: E, vertices: E_V }]),
      hist('L', [{ start: 0, feature: line, vertices: [v('s1', 10, 0), v('s2', 10, 10)] }]),
    ];
    const leavesOnly = insertCollinearVertex(hs, SHARED, [M], Y(500), CAL, (f) => f.kind === FEATURE_KIND.Leaf);
    expect(ringOf(leavesOnly.histories, 'L', 0)).toEqual(['s1', 's2']);
    expect(ringOf(leavesOnly.histories, 'E', 0)).toContain('m');
    const all = insertCollinearVertex(hs, SHARED, [M], Y(500), CAL);
    expect(ringOf(all.histories, 'L', 0)).toEqual(['s1', 'm', 's2']);
  });

  it('同じ辺に 2 つ: 辺の始まりからの順に 1 回で並ぶ（どちらの向きの輪でも）', () => {
    const hs = [hist('E', [{ start: 0, feature: E, vertices: E_V }]), hist('B', [{ start: 0, feature: B, vertices: B_V }])];
    const r = insertCollinearVertex(hs, SHARED, [v('m7', 10, 7), v('m3', 10, 3)], Y(500), CAL);
    expect(ringOf(r.histories, 'E', 0)).toEqual(['e0', 's1', 'm3', 'm7', 's2', 'e3']);
    expect(ringOf(r.histories, 'B', 0)).toEqual(['s1', 'b1', 'b2', 's2', 'm7', 'm3']);
    expect(seamRows(r.histories)).toEqual([]);
  });

  it('端の id を組で渡す: 前の年の錨は付け替える前の id（s2）、T の錨は付け替えた id（n2）で同じ辺を引く', () => {
    const N_V = [v('s1', 10, 0), v('b1', 20, 0), v('b2', 20, 10), v('n2', 10, 10)];
    const hs = [
      hist('B', [{ start: 0, feature: B, vertices: B_V }, { start: 2500, feature: leaf('B', N_V), vertices: N_V }]),
      hist('E', [{ start: 0, feature: E, vertices: E_V }]),
    ];
    const r = insertCollinearVertex(
      hs,
      { a: new Set([asVertexId('s1')]), b: new Set([asVertexId('s2'), asVertexId('n2')]) },
      [M],
      Y(2500),
      CAL,
    );
    expect(ringOf(r.histories, 'B', 0)).toContain('m');
    expect(ringOf(r.histories, 'B', 1)).toEqual(['s1', 'b1', 'b2', 'n2', 'm']);
    expect(ringOf(r.histories, 'E', 0)).toContain('m');
  });
});

describe('B368 S2 — 部品の決まりの境目（S0・S1 の審査の低い指摘 §2.1・§2.3・§2.4・§2.6）', () => {
  it('§2.1-1 端が後の錨で辺の線に沿って動いた（s2 が (10,10) → (10,12)。m はまだ辺の途中に乗る）: その年の錨にも入れ、同じ辺を引く面情報の全部に入る', () => {
    const E_ALONG = [v('e0', 0, 0), v('s1', 10, 0), v('s2', 10, 12), v('e3', 0, 12)];
    const B_ALONG = [v('s1', 10, 0), v('b1', 20, 0), v('b2', 20, 12), v('s2', 10, 12)];
    // H は 3000 年からだけ居て、同じ辺 s1–s2 を（動いた座標で）引く第 3 の面情報。
    const H_ALONG = [v('s1', 10, 0), v('s2', 10, 12), v('h2', 5, 6)];
    const hs = [
      hist('E', [{ start: 0, feature: E, vertices: E_V }, { start: 3000, feature: E, vertices: E_ALONG }]),
      hist('B', [{ start: 0, feature: B, vertices: B_V }, { start: 3000, feature: B, vertices: B_ALONG }]),
      hist('H', [{ start: 3000, feature: leaf('H', H_ALONG), vertices: H_ALONG }]),
    ];
    const r = insertCollinearVertex(hs, SHARED, [M], Y(2000), CAL);
    expect(r.leftover).toBe(LEFTOVER.None);
    for (const id of ['E', 'B']) {
      expect(ringOf(r.histories, id, 0)).toContain('m');
      expect(ringOf(r.histories, id, 1)).toContain('m');
    }
    expect(ringOf(r.histories, 'H', 0)).toEqual(['s1', 'm', 's2', 'h2']);
    for (const id of ['E', 'B', 'H']) expect(starts(r.histories, id)).toEqual(starts(hs, id));
    expect(seamRows(r.histories)).toEqual([]);
  });

  it('同じ辺に 2 つ入れ、後の錨で辺が縮む（s2 が (10,10) → (10,4)）: 縮んだ辺の途中に残る頂点だけがその年の錨に入り、外れる頂点は前の錨にだけ入る', () => {
    const E_SHORT = [v('e0', 0, 0), v('s1', 10, 0), v('s2', 10, 4), v('e3', 0, 4)];
    const B_SHORT = [v('s1', 10, 0), v('b1', 20, 0), v('b2', 20, 4), v('s2', 10, 4)];
    const hs = [
      hist('E', [{ start: 0, feature: E, vertices: E_V }, { start: 3000, feature: E, vertices: E_SHORT }]),
      hist('B', [{ start: 0, feature: B, vertices: B_V }, { start: 3000, feature: B, vertices: B_SHORT }]),
    ];
    const r = insertCollinearVertex(hs, SHARED, [v('m7', 10, 7), v('m3', 10, 3)], Y(2000), CAL);
    expect(r.leftover).toBe(LEFTOVER.None);
    expect(ringOf(r.histories, 'E', 0)).toEqual(['e0', 's1', 'm3', 'm7', 's2', 'e3']);
    expect(ringOf(r.histories, 'E', 1)).toEqual(['e0', 's1', 'm3', 's2', 'e3']);
    expect(ringOf(r.histories, 'B', 1)).toEqual(['s1', 'b1', 'b2', 's2', 'm3']);
    expect(seamRows(r.histories)).toEqual([]);
  });


  it('§2.1-2 辺 s1–s2 を引く輪が、入れる頂点 m を別の所で既に引いている: その輪に 2 度引かせない（年の重なる E にも入れない）', () => {
    const B_HOLDS_M = [v('s1', 10, 0), v('b1', 20, 0), v('m', 10, 5), v('b2', 20, 10), v('s2', 10, 10)];
    const hs = [
      hist('E', [{ start: 0, feature: E, vertices: E_V }]),
      hist('B', [{ start: 0, feature: leaf('B', B_HOLDS_M), vertices: B_HOLDS_M }]),
    ];
    const r = insertCollinearVertex(hs, SHARED, [M], Y(2000), CAL);
    expect(r.leftover).toBe(LEFTOVER.TJunction);
    expect(r.histories).toBe(hs);
    expect(ringOf(r.histories, 'B', 0).filter((id) => id === 'm')).toHaveLength(1);
  });

  it('§2.1-3 区間の境: 断られる錨（G、0〜500 年）が終わる年ちょうどに始まる錨（500 年から）は重ならないので入れる', () => {
    const hs = [
      hist('G', [{ start: 0, end: 500, feature: G, vertices: G_V }]),
      hist('E', [{ start: 500, feature: E, vertices: E_V }]),
      hist('B', [{ start: 500, feature: B, vertices: B_V }]),
    ];
    const r = insertCollinearVertex(hs, SHARED, [M], Y(2000), CAL);
    expect(r.leftover).toBe(LEFTOVER.None);
    expect(ringOf(r.histories, 'E', 0)).toContain('m');
    expect(ringOf(r.histories, 'B', 0)).toContain('m');
    expect(getVertex(historyOf(r.histories, 'G').series.entries[0]!.anchor.snapshot.vertices, M.id)).toEqual(v('m', 30, 30));
  });

  it('§2.3 T の時点で辺の両端の体がどの錨にも無い: 確かめられないので何も書かず、applied は偽（呼び手が自分の書き方を選ぶ）', () => {
    const hs = [hist('E', [{ start: 0, end: 1000, feature: E, vertices: E_V }]), hist('B', [{ start: 0, end: 1000, feature: B, vertices: B_V }])];
    const r = insertCollinearVertex(hs, SHARED, [M], Y(2000), CAL);
    expect(r.applied).toBe(false);
    expect(r.leftover).toBe(LEFTOVER.None);
    expect(r.histories).toBe(hs);
  });

  it('§2.4 体は畳まずに渡されたとおりに書く（経度 180 の記録は 180 のまま。新しくできた地物が持つ体と同じ記録になる）', () => {
    const W_V = [v('w0', 170, 0), v('a', 180, 0), v('b', 180, 10), v('w3', 170, 10)];
    const X_V = [v('a', 180, 0), v('x1', -170, 0), v('x2', -170, 10), v('b', 180, 10)];
    const hs = [hist('W', [{ start: 0, feature: leaf('W', W_V), vertices: W_V }]), hist('X', [{ start: 0, feature: leaf('X', X_V), vertices: X_V }])];
    const r = insertCollinearVertex(hs, edgeOf('a', 'b'), [v('m', 180, 5)], Y(500), CAL);
    for (const id of ['W', 'X']) {
      expect(getVertex(historyOf(r.histories, id).series.entries[0]!.anchor.snapshot.vertices, asVertexId('m'))).toEqual(v('m', 180, 5));
    }
  });

  it('§2.6 端の id を組で渡す: m の乗らない辺を引く別の id の錨（H の 3000 年）は関係しないので、年の重なる F・H の 0 年の錨を外さない', () => {
    const F_V = [v('e0', 0, 0), v('s1', 10, 0), v('n2', 10, 10), v('e3', 0, 10)];
    const H_V = [v('s1', 10, 0), v('b1', 20, 0), v('b2', 20, 10), v('s2', 10, 10)];
    // 3000 年の H は s2 を辺の線の外 (12,12) へ動かす（m は H の辺の上に乗らない）。
    const H_MOVED = [v('s1', 10, 0), v('b1', 20, 0), v('b2', 20, 10), v('s2', 12, 12)];
    const hs = [
      hist('F', [{ start: 2000, feature: leaf('F', F_V), vertices: F_V }]),
      hist('H', [{ start: 0, feature: leaf('H', H_V), vertices: H_V }, { start: 3000, feature: leaf('H', H_MOVED), vertices: H_MOVED }]),
    ];
    const r = insertCollinearVertex(
      hs,
      { a: new Set([asVertexId('s1')]), b: new Set([asVertexId('s2'), asVertexId('n2')]) },
      [M],
      Y(2000),
      CAL,
    );
    expect(r.leftover).toBe(LEFTOVER.None);
    expect(ringOf(r.histories, 'F', 0)).toEqual(['e0', 's1', 'm', 'n2', 'e3']);
    expect(ringOf(r.histories, 'H', 0)).toContain('m');
    expect(ringOf(r.histories, 'H', 1)).not.toContain('m');
    // 継ぎ目の行は前と同じ（2000〜3000 年の同じ座標の別 id は、入れる前からある）。
    expect(seamRows(r.histories)).toEqual(seamRows(hs));
  });
});

describe('B368 S1 — 例外の形: 頂点の id が別の座標で記録にある（計画 §2.2・§6 の問い 2）', () => {
  it('後の年（3000 年から）に別の座標: その年に効く錨には入れず、前の錨にだけ入る。T の錨には入るので残りは無い', () => {
    const hs = [
      hist('E', [{ start: 0, feature: E, vertices: E_V }, { start: 3000, feature: leaf('E', E_V, '改名'), vertices: E_V }]),
      hist('B', [{ start: 0, feature: B, vertices: B_V }, { start: 3000, feature: leaf('B', B_V, '改名'), vertices: B_V }]),
      hist('G', [{ start: 3000, feature: G, vertices: G_V }]),
    ];
    const r = insertCollinearVertex(hs, SHARED, [M], Y(2000), CAL);
    expect(r.leftover).toBe(LEFTOVER.None);
    for (const id of ['E', 'B']) {
      expect(ringOf(r.histories, id, 0)).toContain('m');
      expect(ringOf(r.histories, id, 1)).not.toContain('m');
    }
    expect(seamRows(r.histories)).toEqual([]);
  });

  it('同じ錨の中で、辺を引く面情報のほかに、頂点の id を別の座標で持つ地物がある: その錨には入れない（入れると辺の途中の頂点が別の座標を指す）', () => {
    const hs: FeatureHistory[] = [
      hist('E', [{ start: 0, feature: E, vertices: E_V }]),
      {
        featureId: asFeatureId('B'),
        series: {
          entries: [
            createAnchorEntry(createAnchor(asAnchorId('B-0'), createAnchorSnapshot([B, G], createVertexStore([...B_V, ...G_V]))), Y(0), null),
          ],
        },
      },
    ];
    const r = insertCollinearVertex(hs, SHARED, [M], Y(2000), CAL);
    expect(r.leftover).toBe(LEFTOVER.TJunction);
    expect(r.histories).toBe(hs);
  });

  it('前の年（0〜500 年）に別の座標: 0 年から続く錨はどれもその年に重なるので入らず、T 字のまま残る（leftover）', () => {
    const hs = [
      hist('E', [{ start: 0, feature: E, vertices: E_V }]),
      hist('B', [{ start: 0, feature: B, vertices: B_V }]),
      hist('G', [{ start: 0, end: 500, feature: G, vertices: G_V }]),
    ];
    const r = insertCollinearVertex(hs, SHARED, [M], Y(2000), CAL);
    expect(r.leftover).toBe(LEFTOVER.TJunction);
    expect(r.histories).toBe(hs);
  });

  it('年の重なりで閉じる: B の 1000 年の錨は G と重ならないが、入らない E の 0 年の錨と重なるので入れない', () => {
    const hs = [
      hist('E', [{ start: 0, feature: E, vertices: E_V }]),
      hist('B', [{ start: 0, feature: B, vertices: B_V }, { start: 1000, feature: leaf('B', B_V, '改名'), vertices: B_V }]),
      hist('G', [{ start: 0, end: 500, feature: G, vertices: G_V }]),
    ];
    const r = insertCollinearVertex(hs, SHARED, [M], Y(2000), CAL);
    expect(r.leftover).toBe(LEFTOVER.TJunction);
    expect(r.histories).toBe(hs);
    expect(seamRows(r.histories)).toEqual(seamRows(hs));
  });

  it('closeOverTime: 断られた錨と年が重なる候補を連ねて外し、空白の期間を挟んで重ならない候補は残す', () => {
    // X は 0〜500 年で拒否される。Z（0 年から）は X と重なって除外され、W（700 年から）は除外された Z と
    // 重なって除外される。U（600〜650 年）は X と重ならないが、除外された Z と重なるので除外される。V（600〜650
    // 年）は Z と別の辺のデータで、無関係なので結果に影響しない。
    const tag = (name: string) => leaf(name, [v(`${name}0`, 0, 0), v(`${name}1`, 1, 0), v(`${name}2`, 1, 1)]);
    const mk = (id: string, start: number, end?: number): FeatureHistory =>
      hist(id, [{ start, ...(end === undefined ? {} : { end }), feature: tag(id), vertices: [] }]);
    const hs = [mk('X', 0, 500), mk('Z', 0), mk('W', 700), mk('U', 600, 650), mk('V', 600, 650), mk('Q', 600)];
    const nameOf = (snap: { features: readonly Feature[] }): string => String(snap.features[0]!.id);
    const accepted = closeOverTime(
      hs,
      (snap) => nameOf(snap) !== 'V',
      (snap) => nameOf(snap) !== 'X',
      CAL,
    );
    expect(hs.map((h, i) => `${String(h.featureId)}:${String(accepted[i]![0])}`)).toEqual([
      'X:false',
      'Z:false',
      'W:false',
      'U:false',
      'V:false',
      'Q:false',
    ]);
    // Z が無ければ、X と重ならない W・U・Q は残る。
    const noZ = hs.filter((h) => h.featureId !== asFeatureId('Z'));
    const again = closeOverTime(noZ, (snap) => nameOf(snap) !== 'V', (snap) => nameOf(snap) !== 'X', CAL);
    expect(noZ.map((h, i) => `${String(h.featureId)}:${String(again[i]![0])}`)).toEqual([
      'X:false',
      'W:true',
      'U:true',
      'V:false',
      'Q:true',
    ]);
  });
});

describe('B368 S1 — 順を入れ替えても同じ記録（原則 3）', () => {
  /** B の錨を 1000 年で名前だけ変えて割る（利用者が 1000 年に属性を保存した形）。 */
  const renameBAt1000 = (hs: readonly FeatureHistory[]): FeatureHistory[] =>
    hs.map((h) => {
      if (h.featureId !== asFeatureId('B')) return h;
      const series = applyPastEdit(
        h.series,
        Y(1000),
        (effective) => {
          if (effective.kind !== 'present') throw new Error('B が居ない');
          const snap = effective.entry.anchor.snapshot;
          const f = snap.features[0]!;
          if (f.kind !== FEATURE_KIND.Leaf) throw new Error('B が面情報でない');
          const renamed = createLeafFeature(f.id, createBasicAttributes('改名後の B', 0, 9999), COLOR, f.shape);
          return createAnchor(asAnchorId('B-1000'), createAnchorSnapshot([renamed], snap.vertices));
        },
        CAL,
      );
      return { featureId: h.featureId, series };
    });

  it('2500 年に入れてから 1000 年に B を改名する ＝ 先に改名してから 2500 年に入れる。錨は [0, 1000] で、どちらの錨にも入る', () => {
    const base = [hist('E', [{ start: 0, feature: E, vertices: E_V }]), hist('B', [{ start: 0, feature: B, vertices: B_V }])];
    const insertFirst = renameBAt1000(insertCollinearVertex(base, SHARED, [M], Y(2500), CAL).histories);
    const renameFirst = insertCollinearVertex(renameBAt1000(base), SHARED, [M], Y(2500), CAL).histories;
    expect(renameFirst).toEqual(insertFirst);
    expect(starts(renameFirst, 'B')).toEqual([0, 1000]);
    expect(ringOf(renameFirst, 'B', 0)).toContain('m');
    expect(ringOf(renameFirst, 'B', 1)).toContain('m');
    expect(seamRows(renameFirst)).toEqual([]);
  });
});

describe('B368 S1 — 経度 ±180 と目盛りの外の体（教訓 §5.107）', () => {
  it('継ぎ目をまたぐ辺 (175,0)–(-175,0) に 2 つ: どちらの輪でも、辺の始まりから近い順に並ぶ', () => {
    const N_V = [v('a', 175, 0), v('b', -175, 0), v('n2', -175, 10), v('n3', 175, 10)];
    const S_V = [v('b', -175, 0), v('a', 175, 0), v('s2', 175, -10), v('s3', -175, -10)];
    const hs = [
      hist('N', [{ start: 0, feature: leaf('N', N_V), vertices: N_V }]),
      hist('S', [{ start: 0, feature: leaf('S', S_V), vertices: S_V }]),
    ];
    const r = insertCollinearVertex(hs, edgeOf('a', 'b'), [v('q', -177, 0), v('p', 177, 0)], Y(500), CAL);
    expect(ringOf(r.histories, 'N', 0)).toEqual(['a', 'p', 'q', 'b', 'n2', 'n3']);
    expect(ringOf(r.histories, 'S', 0)).toEqual(['b', 'q', 'p', 'a', 's2', 's3']);
  });

  it('端が後の錨で同じ点の別の表記（経度 180 と -180）: 同じ点と読んで入れる', () => {
    const W = (lon: number) => [v('w0', 170, 0), v('a', lon, 0), v('b', lon, 10), v('w3', 170, 10)];
    const X = (lon: number) => [v('a', lon, 0), v('x1', -170, 0), v('x2', -170, 10), v('b', lon, 10)];
    const hs = [
      hist('W', [{ start: 0, feature: leaf('W', W(180)), vertices: W(180) }, { start: 1000, feature: leaf('W', W(-180), '改名'), vertices: W(-180) }]),
      hist('X', [{ start: 0, feature: leaf('X', X(180)), vertices: X(180) }, { start: 1000, feature: leaf('X', X(-180), '改名'), vertices: X(-180) }]),
    ];
    const r = insertCollinearVertex(hs, edgeOf('a', 'b'), [v('m', 180, 5)], Y(500), CAL);
    expect(r.leftover).toBe(LEFTOVER.None);
    for (const id of ['W', 'X']) for (const i of [0, 1]) expect(ringOf(r.histories, id, i)).toContain('m');
  });

  it('頂点の id が重なる年に、同じ点の別の表記（-180）で記録にある: 表記を入れる体（180）へ揃えて入れる（B357）', () => {
    const W_V = [v('w0', 170, 0), v('a', 180, 0), v('b', 180, 10), v('w3', 170, 10)];
    const X_V = [v('a', 180, 0), v('x1', -170, 0), v('x2', -170, 10), v('b', 180, 10)];
    const K_V = [v('m', -180, 5), v('k1', -170, 20), v('k2', -175, 30)];
    const hs = [
      hist('W', [{ start: 0, feature: leaf('W', W_V), vertices: W_V }]),
      hist('X', [{ start: 0, feature: leaf('X', X_V), vertices: X_V }]),
      hist('K', [{ start: 0, feature: leaf('K', K_V), vertices: K_V }]),
    ];
    const r = insertCollinearVertex(hs, edgeOf('a', 'b'), [v('m', 180, 5)], Y(500), CAL);
    expect(r.leftover).toBe(LEFTOVER.None);
    for (const id of ['W', 'X']) expect(ringOf(r.histories, id, 0)).toContain('m');
    expect(getVertex(historyOf(r.histories, 'K').series.entries[0]!.anchor.snapshot.vertices, asVertexId('m'))).toEqual(v('m', 180, 5));
    expect(seamRows(r.histories)).toEqual([]);
  });

  it('端の体が前の錨で目盛りの外（10 + 1.13）、T の錨で目盛りの上（11.13）: 同じ点と読んで前の錨にも入れる', () => {
    const off = 10 + 1.13; // 11.129999999999999
    const E2 = (top: number) => [v('e0', 0, 0), v('s1', 10, 0), v('s2', 10, top), v('e3', 0, top)];
    const B2 = (top: number) => [v('s1', 10, 0), v('b1', 20, 0), v('b2', 20, top), v('s2', 10, top)];
    const hs = [
      hist('E', [{ start: 0, feature: leaf('E', E2(off)), vertices: E2(off) }, { start: 1000, feature: leaf('E', E2(11.13), '改名'), vertices: E2(11.13) }]),
      hist('B', [{ start: 0, feature: leaf('B', B2(off)), vertices: B2(off) }, { start: 1000, feature: leaf('B', B2(11.13), '改名'), vertices: B2(11.13) }]),
    ];
    const r = insertCollinearVertex(hs, SHARED, [M], Y(1500), CAL);
    for (const id of ['E', 'B']) for (const i of [0, 1]) expect(ringOf(r.histories, id, i)).toContain('m');
  });

  it('頂点の id が重なる年に目盛りの外の体（10 + 1.13）で記録にあり、入れる体が目盛りの上（11.13）: 同じ記録と読んで入れる', () => {
    const E3 = [v('e0', 0, 0), v('s1', 10, 0), v('s2', 10, 20), v('e3', 0, 20)];
    const B3 = [v('s1', 10, 0), v('b1', 20, 0), v('b2', 20, 20), v('s2', 10, 20)];
    const K_V = [v('m', 10, 10 + 1.13), v('k1', 5, 40), v('k2', 0, 40)];
    const hs = [
      hist('E', [{ start: 0, feature: leaf('E', E3), vertices: E3 }]),
      hist('B', [{ start: 0, feature: leaf('B', B3), vertices: B3 }]),
      hist('K', [{ start: 0, feature: leaf('K', K_V), vertices: K_V }]),
    ];
    const r = insertCollinearVertex(hs, SHARED, [v('m', 10, 11.13)], Y(500), CAL);
    expect(r.leftover).toBe(LEFTOVER.None);
    expect(ringOf(r.histories, 'E', 0)).toContain('m');
    expect(ringOf(r.histories, 'B', 0)).toContain('m');
  });
});

describe('B368 S1 — 斜めの辺（計画 §3.4。仮決定 42 の座標）', () => {
  // 斜めの辺を共有する 2 面（A が西、B が東。共有辺 p–q は経度 ＋ 緯度 ＝ 30.3 の線上）。どちらも 2500 年に名前だけ
  // 変えた歴史の錨を持つ（`src/ui/drill/drill-shared-seam.test.tsx` のテストデータ）。辺の途中の点は目盛りに揃えた
  // 体で入れる。
  const A_V = [v('o', 10, 10), v('p', 15.9, 14.4), v('q', 14.25, 16.05)];
  const BD_V = [v('p', 15.9, 14.4), v('far', 20, 20), v('q', 14.25, 16.05)];
  const material = (): FeatureHistory[] => [
    hist('A', [{ start: 0, feature: leaf('A', A_V), vertices: A_V }, { start: 2500, feature: leaf('A', A_V, '改名後の A'), vertices: A_V }]),
    hist('B', [{ start: 0, feature: leaf('B', BD_V), vertices: BD_V }, { start: 2500, feature: leaf('B', BD_V, '改名後の B'), vertices: BD_V }]),
  ];
  /** その年の面情報どうしの重なりの組（確定の前の重なりの検出と同じ組み立て）。 */
  const overlapsAt = (hs: readonly FeatureHistory[], year: number): string[] => {
    const features: Feature[] = [];
    const bodies: Vertex[] = [];
    for (const h of hs) {
      const r = resolveAt(h.series, Y(year), CAL);
      if (r.kind !== 'present') continue;
      features.push(...r.entry.anchor.snapshot.features);
      bodies.push(...r.entry.anchor.snapshot.vertices.byId.values());
    }
    const terminals = extractTerminalShapes(buildForest(features), createVertexStore(bodies));
    return detectTerminalOverlaps(terminals).map((pair) => [String(pair.a), String(pair.b)].sort().join('×'));
  };
  const onEdge = (lon: number, lat: number): Vertex => createVertex(asVertexId('m'), quantizeCoordinate(createCoordinate(lon, lat)));

  it.each([
    { lon: 15.4875, lat: 14.8125 },
    { lon: 14.745, lat: 15.555 },
  ])('($lon, $lat) を 2000 年に入れると、前の年（1000 年）も後の年（2600 年）も、両方の面の全部の錨に入り、重なりの組は出ない', ({ lon, lat }) => {
    const hs = material();
    for (const year of [1000, 2600]) expect(overlapsAt(hs, year)).toEqual([]);
    const r = insertCollinearVertex(hs, edgeOf('p', 'q'), [onEdge(lon, lat)], Y(2000), CAL);
    expect(r.applied).toBe(true);
    for (const id of ['A', 'B']) for (const i of [0, 1]) expect(ringOf(r.histories, id, i)).toContain('m');
    for (const year of [1000, 2600]) expect(overlapsAt(r.histories, year), `${String(year)} 年`).toEqual([]);
    expect(seamRows(r.histories)).toEqual([]);
  });

  it.each([
    { lon: 15.4875, lat: 14.8125 },
    { lon: 14.745, lat: 15.555 },
  ])('2500 年の錨で端 q を辺の線に沿って (13.6, 16.7) へ動かしても、($lon, $lat) はその年の A と B の両方に入り、重なりの組は出ない', ({ lon, lat }) => {
    const A_ALONG = [v('o', 10, 10), v('p', 15.9, 14.4), v('q', 13.6, 16.7)];
    const B_ALONG = [v('p', 15.9, 14.4), v('far', 20, 20), v('q', 13.6, 16.7)];
    const hs = [
      hist('A', [{ start: 0, feature: leaf('A', A_V), vertices: A_V }, { start: 2500, feature: leaf('A', A_V, '改名後の A'), vertices: A_ALONG }]),
      hist('B', [{ start: 0, feature: leaf('B', BD_V), vertices: BD_V }, { start: 2500, feature: leaf('B', BD_V, '改名後の B'), vertices: B_ALONG }]),
    ];
    for (const year of [1000, 2600]) expect(overlapsAt(hs, year)).toEqual([]);
    const r = insertCollinearVertex(hs, edgeOf('p', 'q'), [onEdge(lon, lat)], Y(2000), CAL);
    for (const id of ['A', 'B']) for (const i of [0, 1]) expect(ringOf(r.histories, id, i), `${id} の ${String(i)} 番目の錨`).toContain('m');
    for (const year of [1000, 2600]) expect(overlapsAt(r.histories, year), `${String(year)} 年`).toEqual([]);
    expect(seamRows(r.histories)).toEqual([]);
  });

  it.each([
    { lon: 15.4875, lat: 14.8125, why: NOT_APPLIED.EarlierTJunction },
    // (14.745, 15.555) は以前は earlierOverlap と判定されていた。重なりと判定されていたのは目盛りの
    // 上で一直線になる面積の無い細片で、B409 で集合演算の出力がそれを破棄するようになったため、
    // 本来の T 字として判定されるようになった。どちらの場合も、この処理は何も書き込まない。
    { lon: 14.745, lat: 15.555, why: NOT_APPLIED.EarlierTJunction },
  ])('対照: B にだけ入れる（元の地物の錨に入らない形）と、($lon, $lat) では前の年に $why ができるので、部品は何も書かない', ({ lon, lat, why }) => {
    const hs = material();
    const r = insertCollinearVertex(hs, edgeOf('p', 'q'), [onEdge(lon, lat)], Y(2000), CAL, (f) => f.id === asFeatureId('B'));
    expect(r.notApplied).toBe(why);
    expect(r.histories).toBe(hs);
  });
});

describe('B368 — 斜めの辺で、前の年へ入れると新しい重なりができる頂点は入れない（進め役の仮決定。S3 の審査の止める指摘 V1・V4・V5）', () => {
  // K の東の辺 a (10,0) – b (13,7) は斜め。1500 年に、辺の途中の点 (10+6/7, 2)・(10+12/7, 4) を目盛りに丸めて
  // 入れる。丸めた点は辺の線からわずかに外へ出る。K の歴史の錨は 0 年の 1 本で、0 年から適用される。
  const K_V = [v('k0', 0, 0), v('a', 10, 0), v('b', 13, 7), v('k3', 0, 7)];
  const onAB = (id: string, y: number): Vertex => createVertex(asVertexId(id), quantizeCoordinate(createCoordinate(10 + (3 * y) / 7, y)));
  const P2 = onAB('p2', 2);
  const P4 = onAB('p4', 4);
  /** その年の面情報どうしの重なりの組。 */
  const overlapPairs = (hs: readonly FeatureHistory[], year: number): string[] => {
    const features: Feature[] = [];
    const bodies: Vertex[] = [];
    for (const h of hs) {
      const r = resolveAt(h.series, Y(year), CAL);
      if (r.kind !== 'present') continue;
      features.push(...r.entry.anchor.snapshot.features);
      bodies.push(...r.entry.anchor.snapshot.vertices.byId.values());
    }
    return detectTerminalOverlaps(extractTerminalShapes(buildForest(features), createVertexStore(bodies))).map((p) => [String(p.a), String(p.b)].sort().join('×'));
  };
  const cases: readonly { name: string; w: () => FeatureHistory }[] = [
    {
      name: 'V1 W は境の角を別の id（同じ座標）で持ち、0〜1000 年だけ居る',
      w: () => {
        const W_V = [v('w0', 10, 0), v('w1', 20, 0), v('w2', 20, 7), v('w3', 13, 7)];
        return hist('W', [{ start: 0, end: 1000, feature: leaf('W', W_V), vertices: W_V }]);
      },
    },
    {
      name: 'V4 W は終わらず、1200 年の錨で西の辺を東へ (17, …) に動かす',
      w: () => {
        const W_V = [v('w0', 10, 0), v('w1', 20, 0), v('w2', 20, 7), v('w3', 13, 7)];
        const W_MOVED = [v('w0', 17, 0), v('w1', 20, 0), v('w2', 20, 7), v('w3', 17, 7)];
        return hist('W', [{ start: 0, feature: leaf('W', W_V), vertices: W_V }, { start: 1200, feature: leaf('W', W_V), vertices: W_MOVED }]);
      },
    },
    {
      name: 'V5 W は角 a を K と共有し、W の西の辺 a–(16,14) の途中に K の角 b が乗る（T 字）。0〜1000 年だけ居る',
      w: () => {
        const W_V = [v('a', 10, 0), v('w1', 20, 0), v('w2', 20, 14), v('w3', 16, 14)];
        return hist('W', [{ start: 0, end: 1000, feature: leaf('W', W_V), vertices: W_V }]);
      },
    },
  ];
  it.each(cases)('$name: 入れると 0 年に K×W の重なりができるので何も書かず、理由は「前の年に重なり」', ({ w }) => {
    const hs = [hist('K', [{ start: 0, feature: leaf('K', K_V), vertices: K_V }]), w()];
    expect(overlapPairs(hs, 0)).toEqual([]);
    const r = insertCollinearVertex(hs, edgeOf('a', 'b'), [P2, P4], Y(1500), CAL);
    expect(r.applied).toBe(false);
    expect(r.notApplied).toBe(NOT_APPLIED.EarlierOverlap);
    expect(r.histories).toBe(hs);
  });

  it('対照: W が居なければ（前の年に境を共有しない隣が無ければ）、同じ点を前の年の錨にも入れ、重なりは出ない', () => {
    const hs = [hist('K', [{ start: 0, feature: leaf('K', K_V), vertices: K_V }])];
    const r = insertCollinearVertex(hs, edgeOf('a', 'b'), [P2, P4], Y(1500), CAL);
    expect(r.applied).toBe(true);
    expect(r.notApplied).toBe(NOT_APPLIED.None);
    expect(ringOf(r.histories, 'K', 0)).toEqual(['k0', 'a', 'p2', 'p4', 'b', 'k3']);
  });

  it('T とその後の年だけに効く錨への書き込みは見ない（確定の前の検査が見る）: K の錨が 1500 年から始まるなら入れる', () => {
    const W_V = [v('w0', 10, 0), v('w1', 20, 0), v('w2', 20, 7), v('w3', 13, 7)];
    const hs = [
      hist('K', [{ start: 1500, feature: leaf('K', K_V), vertices: K_V }]),
      hist('W', [{ start: 0, feature: leaf('W', W_V), vertices: W_V }]),
    ];
    const r = insertCollinearVertex(hs, edgeOf('a', 'b'), [P2, P4], Y(1500), CAL);
    expect(r.applied).toBe(true);
    expect(ringOf(r.histories, 'K', 0)).toContain('p2');
  });
});


it('B368 — 操作年に終わっていても、別の体の効く年に重なる錨は入れない。区切った後の錨には入る', () => {
  // Gのmは0〜500年だけ遠方(30,30)。その後、Nの角mが1000年からEの境(10,5)に載る。
  const nv = [M, v('n1',15,4),v('n2',15,6)];
  const N = leaf('N',nv);
  const eh = hist('E',[{start:0,feature:E,vertices:E_V}]);
  const nh = hist('N',[{start:1000,feature:N,vertices:nv}]);
  const gh = hist('G',[{start:0,end:500,feature:G,vertices:G_V}]);
  const hs = [eh,nh,gh];
  const current = insertCollinearVertex(hs,SHARED,[M],Y(2000),CAL);
  expect(current.leftover).toBe(LEFTOVER.TJunction);
  expect(current.histories).toBe(hs);
  expect(seamRows(hs)).toEqual(['t-junction:E,N@1000']);
  // 終了した記録を無視した選択を模擬: その結果にGを戻すと、過去の同じidの体が食い違う。
  const unblocked = insertCollinearVertex([eh,nh],SHARED,[M],Y(2000),CAL);
  expect(unblocked.leftover).toBe(LEFTOVER.None);
  expect(seamRows(unblocked.histories)).toEqual([]);
  const invalid = checkConsistency({settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,histories:[...unblocked.histories,gh], uiSettings: DEFAULT_UI_SETTINGS},CAL).inconsistencies;
  expect(invalid).toContainEqual(expect.objectContaining({kind:INCONSISTENCY.VertexCoordinateDivergence,featureIds:[asFeatureId('E'),asFeatureId('G')],atTime:Y(0),detail:'vertex:m'}));
  // 500年で系列が区切られていれば、終了年と開始年が一致しても重なりではない。
  const bounded = hist('E',[{start:0,end:500,feature:E,vertices:E_V},{start:500,feature:E,vertices:E_V}]);
  const separated = insertCollinearVertex([bounded,nh,gh],SHARED,[M],Y(2000),CAL);
  expect(separated.leftover).toBe(LEFTOVER.None);
  expect(ringOf(separated.histories,'E',0)).not.toContain('m');
  expect(ringOf(separated.histories,'E',1)).toContain('m');
  expect(seamRows(separated.histories)).toEqual([]);
  expect(checkConsistency({settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,histories:separated.histories, uiSettings: DEFAULT_UI_SETTINGS},CAL).inconsistencies).toEqual([]);
});
