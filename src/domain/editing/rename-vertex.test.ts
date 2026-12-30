// B368 の S6: 頂点の id を同じ座標の別の頂点の id へ付け替える部品（`shape-neutral-vertex.ts` の
// `renameVertexAtSamePoint`）と、吸着したことの記録を年ごとの呼び名に揃える `snap-mark.ts` の `renameInSnapMarks`。
// 決まりは「付け替える」。
//
// 見るもの:
//   - 錨を挿さず、同じ座標で頂点を引く全部の履歴の全部の錨で付け替える。共有はどの年も切れない。
//   - 前後の年に動く角・付け替え先が前の年に別の座標・同じ輪が両方を引く形・目盛りの外の体・経度 180 と -180。
//   - 付け替えられない錨が T に効くなら、何も書かない（呼び手が今までの書き方に戻す）。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature, FEATURE_KIND } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { checkConsistency, detectUnsharedSeamInconsistencies } from '../persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { followsOverwrittenSnap, nameAfterMark, renameInSnapMarks, snapMarkApplies, type SnapMark, type TrackedName } from '../snap-mark';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { renameVertexAtSamePoint, type RenamedSpan } from './shape-neutral-vertex';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const Y = timePointYear;
const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), createCoordinate(lon, lat));
const D = asVertexId('d');
const E = v('e', 10, 10);

/** `[始まりの年, 終わりの年（無ければ null）, 頂点の並び]` を並べた、面情報 `id` の履歴。 */
function hist(id: string, records: readonly (readonly [number, number | null, readonly Vertex[]])[]): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: {
      entries: records.map(([start, end, corners]) => {
        const feature = createLeafFeature(
          asFeatureId(id),
          createBasicAttributes(`${id}@${String(start)}`, 0, 9999),
          COLOR,
          createShape([createTerritoryRing(asRingId(`r-${id}`), corners.map((c) => c.id))]),
        );
        return createAnchorEntry(
          createAnchor(asAnchorId(`${id}-${String(start)}`), createAnchorSnapshot([feature], createVertexStore(corners))),
          Y(start),
          end === null ? null : Y(end),
        );
      }),
    },
  };
}

const historyOf = (hs: readonly FeatureHistory[], id: string): FeatureHistory => hs.find((h) => h.featureId === asFeatureId(id))!;

/** 地物 `id` の錨ごとの「始まりの年: 頂点の id の並び」。 */
const rings = (hs: readonly FeatureHistory[], id: string): string[] =>
  historyOf(hs, id).series.entries.map((e) => {
    const f = e.anchor.snapshot.features[0]!;
    const ids = f.kind === FEATURE_KIND.Leaf ? f.shape.rings[0]!.vertexIds : [];
    for (const vid of ids) if (getVertex(e.anchor.snapshot.vertices, vid) === undefined) throw new Error(`体の無い頂点 ${String(vid)}`);
    return `${String(e.start.year)}: ${ids.join(' ')}`;
  });

const issues = (hs: readonly FeatureHistory[]): string[] =>
  checkConsistency({ histories: hs, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS }, CAL).inconsistencies.map(
    (i) => `${i.kind}:${String(i.detail)}`,
  );
const seams = (hs: readonly FeatureHistory[]): string[] =>
  detectUnsharedSeamInconsistencies(hs, CAL).map((i) => `${String(i.detail)}:${i.featureIds.map(String).sort().join(',')}`);

// 材料: A（0..10 × 0..10）と C（10..20 × 0..10）が角 d (10,10) と a1 (10,0) を共有する。
const A = (d: Vertex = v('d', 10, 10)): Vertex[] => [v('a0', 0, 0), v('a1', 10, 0), d, v('a3', 0, 10)];
const C = (d: Vertex = v('d', 10, 10)): Vertex[] => [v('a1', 10, 0), v('c1', 20, 0), v('c2', 20, 10), d];
/** (10,10) に角 e を持つ面情報（10..20 × 10..20）。 */
const F = (e: Vertex = E): Vertex[] => [e, v('c2', 20, 10), v('f2', 20, 20), v('f3', 10, 20)];
const rename = (hs: readonly FeatureHistory[], at = 2000, to = E, own?: string) => {
  const r = renameVertexAtSamePoint(
    hs,
    [{ from: D, to }],
    Y(at),
    CAL,
    () => true,
    own === undefined ? undefined : asFeatureId(own),
  );
  return { histories: r.histories, applied: r.spans.has(D), spans: r.spans.get(D) ?? [] };
};
const spanText = (spans: readonly RenamedSpan[]): string[] =>
  spans.map((s) => `${String(s.start.year)}-${s.end === null ? '' : String(s.end.year)}:${s.renamed ? 'e' : 'd'}`);

describe('B368 S6 — 付け替える: 錨を挿さず、同じ座標で頂点を引く全部の錨で替える（計画 §2.2）', () => {
  it('前の年・後の年の錨も、T に居ない地物の記録も替わり、錨は増えず、どの年も共有が切れない', () => {
    const hs = [
      hist('A', [[0, null, A()]]),
      hist('C', [[0, 1000, C()], [1000, 3000, C()], [3000, null, C()]]),
      hist('G', [[0, 500, [v('d', 10, 10), v('g1', 20, 20), v('g2', 10, 20)]]]),
    ];
    const r = rename(hs);
    expect(r.applied).toBe(true);
    expect(rings(r.histories, 'A')).toEqual(['0: a0 a1 e a3']);
    expect(rings(r.histories, 'C')).toEqual(['0: a1 c1 c2 e', '1000: a1 c1 c2 e', '3000: a1 c1 c2 e']);
    expect(rings(r.histories, 'G')).toEqual(['0: e g1 g2']);
    expect(issues(r.histories)).toEqual([]);
    expect(seams(r.histories)).toEqual([]);
    for (const h of r.histories) for (const e of h.series.entries) expect(getVertex(e.anchor.snapshot.vertices, D)).toBeUndefined();
    // 当て直しても（もう d を引く錨が無いので）何も書かない。
    expect(rename(r.histories).applied).toBe(false);
  });

  it('頂点を引かない地物の履歴は同じ値のまま', () => {
    const far = hist('Z', [[0, null, [v('z0', 40, 40), v('z1', 50, 40), v('z2', 50, 50)]]]);
    const r = rename([hist('A', [[0, null, A()]]), far]);
    expect(historyOf(r.histories, 'Z')).toBe(far);
  });

  it('角が後の年に動く: 動いた年の錨は元の id のまま。その先で元の座標に戻った錨は替わる', () => {
    const moved = v('d', 11, 12);
    const hs = [
      hist('A', [[0, 3000, A()], [3000, 4000, A(moved)], [4000, null, A()]]),
      hist('C', [[0, 3000, C()], [3000, 4000, C(moved)], [4000, null, C()]]),
    ];
    const r = rename(hs);
    expect(rings(r.histories, 'C')).toEqual(['0: a1 c1 c2 e', '3000: a1 c1 c2 d', '4000: a1 c1 c2 e']);
    expect(rings(r.histories, 'A')).toEqual(['0: a0 a1 e a3', '3000: a0 a1 d a3', '4000: a0 a1 e a3']);
    expect(getVertex(historyOf(r.histories, 'C').series.entries[1]!.anchor.snapshot.vertices, D)).toEqual(moved);
    expect(issues(r.histories)).toEqual([]);
    expect(spanText(r.spans)).toEqual(['0-3000:e', '0-3000:e', '3000-4000:d', '3000-4000:d', '4000-:e', '4000-:e']);
  });

  it('角が前の年に別の座標に居た: その年より前へはさかのぼらない（もっと前に同じ座標に居ても替えない）', () => {
    const moved = v('d', 11, 12);
    const hs = [hist('A', [[0, 500, A()], [500, 1500, A(moved)], [1500, null, A()]]), hist('C', [[0, 500, C()], [500, 1500, C(moved)], [1500, null, C()]])];
    const r = rename(hs);
    expect(r.applied).toBe(true);
    expect(rings(r.histories, 'C')).toEqual(['0: a1 c1 c2 d', '500: a1 c1 c2 d', '1500: a1 c1 c2 e']);
    expect(issues(r.histories)).toEqual([]);
  });

  it('T に頂点を引く錨が無い・T の時点で別の座標に居るなら、何も書かない', () => {
    const ended = [hist('A', [[0, 1000, A()]])];
    expect(rename(ended).applied).toBe(false);
    const elsewhere = [hist('A', [[0, 1000, A()], [1000, null, A(v('d', 11, 12))]])];
    expect(rename(elsewhere).applied).toBe(false);
  });
});

describe('B368 S6 — 付け替えられない錨（付け替えると記録が壊れる形）', () => {
  it('付け替え先 e が前の年（0〜1000 年）に別の座標: その年に重なる錨が T も覆うなら、何も書かない', () => {
    const hs = [
      hist('A', [[0, null, A()]]),
      hist('F', [[0, 1000, F(v('e', 12, 14))], [1000, null, F()]]),
    ];
    const r = rename(hs);
    expect(r.applied).toBe(false);
    expect(r.histories).toBe(hs);
  });

  it('同じ形で、A の錨が 1000 年で分かれているなら、1000 年からの錨だけを替える', () => {
    const hs = [
      hist('A', [[0, 1000, A()], [1000, null, A()]]),
      hist('F', [[0, 1000, F(v('e', 12, 14))], [1000, null, F()]]),
    ];
    const r = rename(hs);
    expect(rings(r.histories, 'A')).toEqual(['0: a0 a1 d a3', '1000: a0 a1 e a3']);
    expect(issues(r.histories)).toEqual([]);
    expect(spanText(r.spans)).toEqual(['0-1000:d', '1000-:e']);
  });

  it('年の重なりで閉じる: C の 1200 年の錨は e の別の座標と重ならないが、替えられない A の錨と重なるので替えない（片方だけ替えると共有が切れる）', () => {
    const hs = [
      hist('A', [[500, 1500, A()], [1500, null, A()]]),
      hist('C', [[1200, 1500, C()], [1500, null, C()]]),
      hist('F', [[0, 1000, F(v('e', 12, 14))], [1000, null, F()]]),
    ];
    const r = rename(hs);
    expect(rings(r.histories, 'A')).toEqual(['500: a0 a1 d a3', '1500: a0 a1 e a3']);
    expect(rings(r.histories, 'C')).toEqual(['1200: a1 c1 c2 d', '1500: a1 c1 c2 e']);
  });

  it('付け替え先 e が T より後に動くのは妨げない（後の年の動きに追わせるのは呼び手）', () => {
    const hs = [hist('A', [[0, null, A()]]), hist('F', [[0, 3000, F()], [3000, null, F(v('e', 12, 14))]])];
    expect(rings(rename(hs).histories, 'A')).toEqual(['0: a0 a1 e a3']);
  });

  it('同じ輪が d と e を両方引く錨がある（同じ座標の別の頂点を 1 つの輪で引く形）: その錨と年の重なる錨も替えず、T に効くなら何も書かない', () => {
    const both = [v('a0', 0, 0), v('a1', 10, 0), v('d', 10, 10), E, v('a3', 0, 10)];
    const hs = [hist('A', [[0, null, both]]), hist('C', [[0, null, C()]])];
    expect(rename(hs).applied).toBe(false);
    const later = [hist('A', [[0, 3000, A()]]), hist('C', [[0, 3000, C()]]), hist('G', [[3000, null, both.map((x) => x)]])];
    const r = rename(later);
    expect(r.applied).toBe(true);
    expect(rings(r.histories, 'G')).toEqual(['3000: a0 a1 d e a3']);
  });
});

describe('B368 S6 — 目盛りの外の体と、経度 180・-180（教訓 §5.107）', () => {
  it('目盛りの外の体を持つ錨も同じ点と読んで替え、どの錨も e の体を持つ', () => {
    const off = v('d', 10.00000002, 10);
    const r = rename([hist('A', [[0, 1000, A(off)], [1000, null, A(off)]]), hist('C', [[0, null, C(off)]])]);
    expect(r.applied).toBe(true);
    for (const h of r.histories) for (const e of h.series.entries) expect(getVertex(e.anchor.snapshot.vertices, E.id)).toEqual(E);
    expect(issues(r.histories)).toEqual([]);
  });

  it('目盛りの外の体で境を接する隣 W（別の頂点）が前の年に居ても、体を揃えた年に重なりはできない（検出は目盛りに揃えてから見る）', () => {
    const off = v('d', 9.99999996, 10);
    const a = [v('a0', 0, 0), v('a1', 9.99999996, 0), off, v('a3', 0, 10)];
    const w = [v('w0', 9.99999996, 0), v('w1', 20, 0), v('w2', 20, 10), v('w3', 9.99999996, 10)];
    const hs = [hist('A', [[0, null, a]]), hist('W', [[0, 1000, w]])];
    expect(issues(hs)).toEqual([]);
    const r = rename(hs);
    expect(r.applied).toBe(true);
    expect(issues(r.histories)).toEqual([]);
    expect(seams(r.histories)).toEqual(seams(hs));
  });

  it('経度 180 と -180 は同じ点と読んで替える', () => {
    const e180 = v('e', -180, 10);
    const a = [v('a0', 170, 0), v('a1', 180, 0), v('d', 180, 10), v('a3', 170, 10)];
    const r = rename([hist('A', [[0, null, a]])], 2000, e180);
    expect(r.applied).toBe(true);
    expect(rings(r.histories, 'A')).toEqual(['0: a0 a1 e a3']);
  });

  it('付け替え先が前の年に同じ点の別の表記（180）で記録にある: 表記を付け替え先（-180）へ揃えて替える（B357）', () => {
    const e180 = v('e', -180, 10);
    const a = [v('a0', 170, 0), v('a1', 180, 0), v('d', 180, 10), v('a3', 170, 10)];
    const k = [v('e', 180, 10), v('k1', -170, 20), v('k2', -175, 30)];
    const r = rename([hist('A', [[0, null, a]]), hist('K', [[0, null, k]])], 2000, e180);
    expect(r.applied).toBe(true);
    expect(rings(r.histories, 'A')).toEqual(['0: a0 a1 e a3']);
    expect(getVertex(historyOf(r.histories, 'K').series.entries[0]!.anchor.snapshot.vertices, e180.id)).toEqual(e180);
    expect(issues(r.histories)).toEqual([]);
  });
});

describe('B368 S6 — T だけの付け替えで歴史の錨が増えない組は、前の年の記録に触らない（何も書かない）', () => {
  it('T より前から T まで続く錨が頂点を引くときだけ書く。T に始まる錨・T に効かない錨・編集した地物自身（own）の錨だけなら書かない', () => {
    const one = (start: number): FeatureHistory[] => [hist('A', [[start, null, A()]])];
    expect(rename(one(0)).applied).toBe(true);
    for (const start of [2000, 2500]) {
      const hs = one(start);
      const r = rename(hs);
      expect(r.applied).toBe(false);
      expect(r.histories).toBe(hs);
    }
    expect(rename(one(0), 2000, E, 'A').applied).toBe(false);
    // 隣 C が T を覆う錨で引くなら、編集した地物の前の年の錨も一緒に替える。
    const both = rename([...one(0), hist('C', [[0, null, C()]])], 2000, E, 'A');
    expect(rings(both.histories, 'A')).toEqual(['0: a0 a1 e a3']);
  });

  it('always を渡すと、T に始まる錨・T に効かない錨だけが頂点を引く組も書く（存続期間を延ばした期間の角。B673）', () => {
    const always = (hs: readonly FeatureHistory[]) =>
      renameVertexAtSamePoint(hs, [{ from: D, to: E }], Y(2000), CAL, () => true, undefined, true);
    // T に始まる錨と、T より前に終わる錨。
    const hs = [hist('A', [[2000, null, A()]]), hist('C', [[0, 1500, C()]])];
    const r = always(hs);
    expect(spanText(r.spans.get(D) ?? [])).toEqual(['0-1500:e', '2000-:e']);
    expect(rings(r.histories, 'A')).toEqual(['2000: a0 a1 e a3']);
    expect(rings(r.histories, 'C')).toEqual(['0: a1 c1 c2 e']);
    expect(issues(r.histories)).toEqual([]);
    // 付け替えられない錨が T に効くなら、always でも何も書かない（同じ輪が d と e を両方引く）。
    const ring = [hist('A', [[0, null, [v('a0', 0, 0), v('d', 10, 10), E, v('a3', 0, 10)]]])];
    expect(always(ring).histories).toBe(ring);
  });
});

describe('B368 S6 — takes が偽の地物', () => {
  it('同じ錨の中で d を引き続ける地物があれば、d の体を残す（体の無い頂点を引かせない）', () => {
    const both = hist('A', [[0, null, A()]]);
    const other = hist('L', [[0, null, [v('d', 10, 10), v('l1', 30, 30), v('l2', 10, 30)]]]);
    const a = both.series.entries[0]!;
    const l = other.series.entries[0]!.anchor.snapshot;
    const snap = createAnchorSnapshot(
      [...a.anchor.snapshot.features, ...l.features],
      createVertexStore([...a.anchor.snapshot.vertices.byId.values(), ...l.vertices.byId.values()]),
    );
    const hs = [{ featureId: both.featureId, series: { entries: [createAnchorEntry(createAnchor(a.anchor.id, snap), a.start, a.end)] } }];
    const r = renameVertexAtSamePoint(hs, [{ from: D, to: E }], Y(2000), CAL, (f) => f.id === asFeatureId('A'));
    const store = r.histories[0]!.series.entries[0]!.anchor.snapshot.vertices;
    expect(rings(r.histories, 'A')).toEqual(['0: a0 a1 e a3']);
    expect(getVertex(store, D)).toBeDefined();
    expect(getVertex(store, E.id)).toEqual(E);
  });
});

describe('B368 S6 — 組をまとめて当てる', () => {
  const b = v('b', 10, 0);
  it('組ごとに決める: 1 つの組が付け替えられなくても、ほかの組は替わる。同じ錨の 2 つの角は 1 度に替わる', () => {
    // a1→b と d→e。F は前の年（0〜1000 年）に e を別の座標で持つので、d→e だけが入らない。
    const hs = [hist('A', [[0, null, A()]]), hist('F', [[0, 1000, F(v('e', 12, 14))], [1000, null, F()]])];
    const r = renameVertexAtSamePoint(hs, [{ from: asVertexId('a1'), to: b }, { from: D, to: E }], Y(2000), CAL);
    expect([...r.spans.keys()].map(String)).toEqual(['a1']);
    expect(rings(r.histories, 'A')).toEqual(['0: a0 b d a3']);
    const free = renameVertexAtSamePoint([hs[0]!], [{ from: asVertexId('a1'), to: b }, { from: D, to: E }], Y(2000), CAL);
    expect(rings(free.histories, 'A')).toEqual(['0: a0 b e a3']);
  });

  it('同じ座標の別の頂点 d・d2 が 1 つの e へ寄る: どちらも替わり、境が 1 本になる。1 つの輪が d と d2 を引くなら、後の組だけ入らない', () => {
    const d2 = v('d2', 10, 10);
    const pair = [{ from: D, to: E }, { from: d2.id, to: E }];
    const hs = [hist('A', [[0, null, A()]]), hist('C', [[0, null, C(d2)]])];
    const r = renameVertexAtSamePoint(hs, pair, Y(2000), CAL);
    expect(rings(r.histories, 'A')).toEqual(['0: a0 a1 e a3']);
    expect(rings(r.histories, 'C')).toEqual(['0: a1 c1 c2 e']);
    const ring = [hist('A', [[0, null, [v('a0', 0, 0), v('d', 10, 10), v('a3', 0, 10), d2]]])];
    const s = renameVertexAtSamePoint(ring, pair, Y(2000), CAL);
    expect([...s.spans.keys()].map(String)).toEqual(['d']);
    expect(rings(s.histories, 'A')).toEqual(['0: a0 e a3 d2']);
  });
});

describe('B368 S6 — 吸着したことの記録を、年ごとの呼び名に揃える（B213 の案 A）', () => {
  const PAIR = { from: D, to: E.id };
  const mark = (at: number, from: string, to: string, trackedBefore?: number | null): SnapMark => ({
    at: Y(at),
    from: asVertexId(from),
    to: asVertexId(to),
    ...(trackedBefore === undefined ? {} : { trackedBefore: trackedBefore === null ? null : Y(trackedBefore) }),
  });
  const span = (start: number, end: number | null, renamed: boolean): RenamedSpan => ({ start: Y(start), end: end === null ? null : Y(end), renamed });
  const text = (marks: readonly SnapMark[]): string[] => marks.map((m) => {
    const suffix = m.trackedBefore === undefined ? '' : m.trackedBefore === null ? '（改名）' : `<${String(m.trackedBefore.year)}`;
    return `${String(m.at.year)}:${m.from}>${m.to}${suffix}`;
  });
  const run = (marks: readonly SnapMark[], spans: readonly RenamedSpan[], toIsNew: boolean): string[] =>
    text(renameInSnapMarks(marks, PAIR, spans, Y(2000), toIsNew, CAL));
  const name = (since: number, ...former: string[]): TrackedName => ({
    since: Y(since),
    former: new Set(former.map(asVertexId)),
    passed: new Set(former.map(asVertexId)),
  });

  it('d へ吸着した記録は、その年の呼び名が e なら e へ、d のままの年なら d のまま', () => {
    const marks = [mark(500, 'x', 'd'), mark(2500, 'y', 'd'), mark(3500, 'z', 'd')];
    expect(run(marks, [span(0, 3000, true), span(3000, null, false)], false)).toEqual(['500:x>e', '2500:y>e', '3500:z>d']);
  });

  it('呼び名が d から e へ変わる年に d→e を足す（前の年に角が別の座標に居た形）', () => {
    expect(run([], [span(0, 1000, false), span(1000, null, true)], false)).toEqual(['1000:d>e（改名）']);
  });

  it('作り直した id（toIsNew）: 角だけが動いて d へ戻る年に e→d を印つきで足す。後の吸着し直し d→g は、その前に e→d を足して続けて読む', () => {
    expect(run([], [span(0, 3000, true), span(3000, null, false)], true)).toEqual(['3000:e>d<2000']);
    expect(run([mark(3000, 'd', 'g')], [span(0, 3000, true)], true)).toEqual(['3000:e>d<2000', '3000:d>g']);
  });

  it('作り直した id（toIsNew）: 確定の年から後に d へ吸着した記録は残し、その年の最後の吸着の後ろに d→e を足す。前の年の記録は e へ替える', () => {
    const marks = [mark(1500, 'x', 'd'), mark(2500, 'y', 'd'), mark(2500, 'z', 'd')];
    expect(run(marks, [span(0, 3000, true), span(3000, null, false)], true)).toEqual([
      '1500:x>e',
      '2500:y>d',
      '2500:z>d',
      '2500:d>e（改名）',
      '3000:e>d<2000',
    ]);
  });

  it('ほかの地物の頂点へ揃えた付け替え（競合解決）では、e→d も e→g も足さない（e へ吸着した地物は e に残る）', () => {
    expect(run([], [span(0, 3000, true), span(3000, null, false)], false)).toEqual([]);
    expect(run([mark(3000, 'd', 'g')], [span(0, 3000, true)], false)).toEqual(['3000:d>g']);
  });

  it('e を d へ吸着した記録が e→e になるなら落とす。変わらなければ同じ列を返す', () => {
    expect(run([mark(1000, 'e', 'd')], [span(0, null, true)], false)).toEqual([]);
    const marks = [mark(500, 'x', 'y')];
    expect(renameInSnapMarks(marks, PAIR, [span(0, null, true)], Y(2000), true, CAL)).toBe(marks);
  });

  it('作り直しを 2 度（2000 年の次に 1500 年）: 3000 年は e2→e→d と続けて読む', () => {
    const first = renameInSnapMarks([], PAIR, [span(0, 3000, true), span(3000, null, false)], Y(2000), true, CAL);
    const second = renameInSnapMarks(first, { from: E.id, to: asVertexId('e2') }, [span(0, 3000, true), span(2000, null, true)], Y(1500), true, CAL);
    expect(text(second)).toEqual(['3000:e2>e<1500', '3000:e>d<2000']);
  });

  it('snapMarkApplies: 印の付いた記録は、印の年より前から今の頂点を持つ頂点と、前に元の頂点だった頂点にだけ当てる', () => {
    const m = mark(3000, 'e', 'd', 2000);
    expect(snapMarkApplies(m, name(1999), CAL)).toBe(true);
    expect(snapMarkApplies(m, name(2000), CAL)).toBe(false);
    expect(snapMarkApplies(m, name(2500, 'k'), CAL)).toBe(false);
    expect(snapMarkApplies(m, name(2500, 'k', 'd'), CAL)).toBe(true);
    expect(snapMarkApplies(mark(3000, 'e', 'd'), name(2500), CAL)).toBe(true);
    // 吸着なら「今の頂点になった年」はその年になり、呼び名を替えるだけの記録では変わらない。
    expect(nameAfterMark(mark(2500, 'k', 'e'), name(500))).toEqual({ ...name(2500), passed: new Set([asVertexId('k')]) });
    expect(nameAfterMark(m, name(500))).toEqual(name(500, 'e'));
  });

  it('吸着し直すと前の吸着先の名前では元の側へ戻らず、元の側への同じ年の付け替えはたどる', () => {
    const onX = nameAfterMark(mark(1000, 'd', 'x'), name(500));
    const toOriginal = mark(3000, 'e', 'd', 2000);
    expect(snapMarkApplies(toOriginal, nameAfterMark(mark(2500, 'x', 'e'), onX), CAL)).toBe(false);

    const onD = nameAfterMark(mark(2500, 'x', 'd'), onX);
    const renamedD = nameAfterMark(mark(2500, 'd', 'e', null), onD);
    expect(snapMarkApplies(toOriginal, renamedD, CAL)).toBe(true);
  });

  it('followsOverwrittenSnap: 前に離れた角の後の年の吸着は、その角をもう誰も引いていないときだけ当てる。呼び名だけの書き置きには当てない', () => {
    const onE = nameAfterMark(mark(2500, 'x', 'e'), name(500));
    expect(followsOverwrittenSnap(mark(2800, 'x', 'd'), onE, () => false)).toBe(true);
    expect(followsOverwrittenSnap(mark(2800, 'x', 'd'), onE, () => true)).toBe(false);
    expect(followsOverwrittenSnap(mark(2800, 'y', 'd'), onE, () => false)).toBe(false);
    expect(followsOverwrittenSnap(mark(2800, 'x', 'd', null), onE, () => false)).toBe(false);
    expect(followsOverwrittenSnap(mark(2800, 'x', 'd', 2000), onE, () => false)).toBe(false);
  });
});
