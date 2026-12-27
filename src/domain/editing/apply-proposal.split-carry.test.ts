// 統合 8A〜8D の継ぎ目の検証 2-2・2-3 の手直し: 分割が隣との境目に T 字を残さない。
//
// 2-2: 分割の集合演算は一直線上に並ぶ途中の頂点を落とす。その頂点を隣も引いていると、隣にだけ
//      残って片の辺の途中に乗る T 字になる（水平・垂直の共有辺の中点に頂点を足す ―― 増分 8A ――
//      と普通の手順で作れる）。`executeSplit` が元の頂点を片の辺の上へ戻し、旧→新の対応で隣も
//      同じ id を引く。
// 2-3: 分割の切り口と共有頂点の付け替えは、分けた年の錨にしか入っていなかった。隣が後ろの年に
//      錨を持つと、そこで T 字が残り、id での共有も切れた。辺に足した頂点（増分 8A）と同じ歩き方で
//      後ろの錨へも入れる（新しくできた地物が居る間。継承先の後ろの錨も付け替える。B278）。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { FEATURE_KIND, createLeafFeature, type LeafFeature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { freshIdPorts } from '../knife/fixtures';
import { createOpenKnifeLine } from '../knife/knife-line';
import {
  assembleSplitProposal,
  createInheritanceChoiceAt,
  toEditProposal,
} from '../knife/proposal';
import {
  SPLIT_CHECK_STATUS,
  checkSplittable,
  executeSplit,
  largestPieceIndex,
} from '../knife/split-geometry';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/index';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { createVertexReuseCheck } from '../vertex-reuse';
import { applySplitProposal } from './apply-carve-proposal';
import { createGeoParams } from '../geo/geo-params';

/** 片の大小と面積を測る惑星（地球の大きさの球。B325）。 */
const KNIFE_TEST_GEO = createGeoParams(40075, 0);

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const c = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);
const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), c(lon, lat));

const leaf = (id: string, ids: readonly string[]): LeafFeature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`${id}国`, 0, 3000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), ids.map((x) => asVertexId(x)))]),
  );

/** `[開始の年, 地物, 頂点]` を古い順に並べた履歴（終わりは次の錨の開始）。 */
function history(
  id: string,
  anchors: readonly (readonly [number, readonly LeafFeature[], readonly Vertex[]])[],
): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      anchors.map(([year, features, vertices], i) =>
        createAnchorEntry(
          createAnchor(
            asAnchorId(`${id}-${String(year)}`),
            createAnchorSnapshot(features, createVertexStore(vertices)),
          ),
          timePointYear(year),
          i + 1 < anchors.length ? timePointYear(anchors[i + 1]![0]) : null,
        ),
      ),
      CAL,
    ),
  };
}

const project = (histories: FeatureHistory[]): DomainProject => ({
  histories,
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
  uiSettings: DEFAULT_UI_SETTINGS,
});

interface Placed {
  readonly feature: LeafFeature;
  readonly store: VertexStore;
}

/** その年に効いている末端と、それぞれの履歴の頂点表。 */
function leavesAt(root: DomainProject, year: number): Placed[] {
  const out: Placed[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind !== 'present') continue;
    for (const f of r.entry.anchor.snapshot.features) {
      if (f.kind === FEATURE_KIND.Leaf) out.push({ feature: f, store: r.entry.anchor.snapshot.vertices });
    }
  }
  return out;
}

function placed(root: DomainProject, id: string, year: number): Placed {
  const p = leavesAt(root, year).find((x) => x.feature.id === asFeatureId(id));
  if (p === undefined) throw new Error(`${id} は ${String(year)} 年に居ない`);
  return p;
}

function ringCoords(p: Placed): { id: string; at: WorldCoordinate }[][] {
  return p.feature.shape.rings.map((ring) => {
    // 分けた後も、1 本の輪は同じ頂点を 2 度引かない（FR-32。付け替えで 2 つの頂点が 1 つに畳まれない）。
    if (new Set(ring.vertexIds).size !== ring.vertexIds.length) {
      throw new Error(`同じ頂点を 2 度引く輪（${String(p.feature.id)}: ${ring.vertexIds.join(',')}）`);
    }
    return ring.vertexIds.map((id) => {
      const body = getVertex(p.store, id);
      if (body === undefined) throw new Error(`体の無い頂点 ${String(id)}（${String(p.feature.id)}）`);
      return { id: String(id), at: body.coordinate };
    });
  });
}

/** 地物の組ごとに、片方の頂点が相手の辺の途中に乗っている所（T 字）を挙げる。 */
function tJunctions(root: DomainProject, year: number): string[] {
  const ls = leavesAt(root, year);
  const out: string[] = [];
  for (const pa of ls) {
    for (const pb of ls) {
      if (pa === pb) continue;
      for (const ra of ringCoords(pa)) {
        for (const rb of ringCoords(pb)) {
          for (const q of ra) {
            if (rb.some((x) => x.at.lon === q.at.lon && x.at.lat === q.at.lat)) continue;
            for (let i = 0; i < rb.length; i += 1) {
              const s = rb[i]!.at;
              const e = rb[(i + 1) % rb.length]!.at;
              const dx = e.lon - s.lon;
              const dy = e.lat - s.lat;
              const len2 = dx * dx + dy * dy;
              if (len2 === 0) continue;
              const t = ((q.at.lon - s.lon) * dx + (q.at.lat - s.lat) * dy) / len2;
              if (t <= 0 || t >= 1) continue;
              if (Math.hypot(s.lon + dx * t - q.at.lon, s.lat + dy * t - q.at.lat) < 1e-9) {
                out.push(`${String(pa.feature.id)} の ${q.id} が ${String(pb.feature.id)} の辺 ${rb[i]!.id}–${rb[(i + 1) % rb.length]!.id} の途中`);
              }
            }
          }
        }
      }
    }
  }
  return out;
}

/** 同じ座標の頂点を、地物ごとに別の id で引いている所（id での共有が切れている所）を挙げる。 */
function idSplits(root: DomainProject, year: number): string[] {
  const byCoord = new Map<string, Set<string>>();
  for (const p of leavesAt(root, year)) {
    for (const ring of ringCoords(p)) {
      for (const { id, at } of ring) {
        const key = `${String(at.lon)},${String(at.lat)}`;
        let ids = byCoord.get(key);
        if (ids === undefined) {
          ids = new Set();
          byCoord.set(key, ids);
        }
        ids.add(id);
      }
    }
  }
  return [...byCoord].filter(([, ids]) => ids.size > 1).map(([k, ids]) => `${k}: ${[...ids].join(' / ')}`);
}

/** その年の座標 p の頂点の id（地物 `id` の輪から引く。無ければ undefined）。 */
function idAt(root: DomainProject, id: string, year: number, p: WorldCoordinate): string | undefined {
  for (const ring of ringCoords(placed(root, id, year))) {
    const hit = ring.find((x) => x.at.lon === p.lon && x.at.lat === p.lat);
    if (hit !== undefined) return hit.id;
  }
  return undefined;
}

/**
 * 地物 `targetId` を `year` 年に線 `line` で分ける（いちばん大きい片が元の地物を継ぐ）。`reuseCheck` が真なら、
 * 画面と同じく後ろの錨に出てくる頂点を新しい片に使い回さない（`createVertexReuseCheck`）。
 */
function splitAt(
  root: DomainProject,
  targetId: string,
  year: number,
  line: readonly WorldCoordinate[],
  reuseCheck = false,
) {
  const { feature, store } = placed(root, targetId, year);
  const result = executeSplit(feature, store, createOpenKnifeLine([...line]));
  if (result === undefined) throw new Error('分けられない線');
  const proposal = assembleSplitProposal({
    target: feature,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(largestPieceIndex(result, KNIFE_TEST_GEO)),
    nonInherited: { attributes: createBasicAttributes('新しい片', year, 3000), color: COLOR },
    ids: freshIdPorts(),
    ...(reuseCheck ? { reusable: createVertexReuseCheck(root.histories, timePointYear(year), CAL) } : {}),
  });
  return applySplitProposal(root, toEditProposal(proposal, timePointYear(year)), CAL);
}

// A=(0,0)-(10,10)、B=(10,0)-(20,10)。共有辺は s1(10,0)–s2(10,10)。
const S1 = v('s1', 10, 0);
const S2 = v('s2', 10, 10);
const M = v('m', 10, 5); // 共有辺のちょうど中点（増分 8A の中点クリックで足すのと同じ点）
const A_V = [v('a0', 0, 0), S1, S2, v('a3', 0, 10)];
const B_V = [S1, v('b1', 20, 0), v('b2', 20, 10), S2];
const A = leaf('A', ['a0', 's1', 's2', 'a3']);
/**
 * B の輪が共有辺を引く向き 3 通り: A と逆向き（隣り合う面の普通の向き。s2 → s1）を途中の辺と
 * 閉じる辺で 1 つずつ、A と同じ向き（s1 → s2。輪の向きが逆の面）を 1 つ。
 */
const B_SHAPES = [
  ['隣が共有辺を逆向き（途中の辺）で引く', leaf('B', ['b1', 'b2', 's2', 's1'])],
  ['隣が共有辺を逆向き（閉じる辺）で引く', leaf('B', ['s1', 'b1', 'b2', 's2'])],
  ['隣が共有辺を同じ向きで引く', leaf('B', ['s2', 'b2', 'b1', 's1'])],
] as const;
const B_BACKWARD = B_SHAPES[1][1];

describe('分割 — 一直線上の元の頂点を片に戻す（継ぎ目の検証 2-2）', () => {
  const A_M = leaf('A', ['a0', 's1', 'm', 's2', 'a3']);
  const A_M_V = [...A_V, M];

  it('下見の片（checkSplittable）も、集合演算が消した共有辺の中点（一直線上の頂点）を持つ', () => {
    // 集合演算は中点を消すが、`checkSplittable` が長い辺の有無によらず元の頂点を片の辺へ戻すので、
    // 下見の片も確定の片と同じ頂点を持つ（B279・B280 と同じ決まり。以前は下見の片には無く、確定の
    // `executeSplit` だけが戻していた）。
    const store = createVertexStore(A_M_V);
    const check = checkSplittable(A_M, store, createOpenKnifeLine([c(5, -1), c(5, 11)]));
    if (check.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error('分けられない線');
    const coords = (check.pieces ?? []).flatMap((p) => p.area.flat(2));
    expect(coords.some((p) => p.lon === 10 && p.lat === 5)).toBe(true);
  });

  it('executeSplit は、どの片にも無い元の頂点を、それが乗る片の辺へ戻す', () => {
    const store = createVertexStore(A_M_V);
    const result = executeSplit(A_M, store, createOpenKnifeLine([c(5, -1), c(5, 11)]));
    if (result === undefined) throw new Error('分けられない線');
    const right = (result.pieces ?? []).find((p) => p.area.flat(2).some((q) => q.lon === 10));
    const ring = right!.area[0]![0]!;
    const i = ring.findIndex((q) => q.lon === 10 && q.lat === 5);
    expect(i).toBeGreaterThanOrEqual(0);
    // 戻した点は (10,0) と (10,10) の間に入る（辺に沿った順）。
    const prev = ring[(i - 1 + ring.length) % ring.length]!;
    const next = ring[(i + 1) % ring.length]!;
    expect([prev.lat, next.lat].sort((x, y) => x - y)).toEqual([0, 10]);
    expect(prev.lon).toBe(10);
    expect(next.lon).toBe(10);
    // 元の頂点なので切り口には数えない。
    expect(result.edgeCuts.some((e) => e.coordinate.lon === 10 && e.coordinate.lat === 5)).toBe(false);
  });

  for (const [label, bShape] of [
    ['隣が共有辺を逆向き（途中の辺）で引く', leaf('B', ['b1', 'b2', 's2', 'm', 's1'])],
    ['隣が共有辺を逆向き（閉じる辺）で引く', leaf('B', ['s1', 'b1', 'b2', 's2', 'm'])],
    ['隣が共有辺を同じ向きで引く', leaf('B', ['s2', 'b2', 'b1', 's1', 'm'])],
  ] as const) {
    for (const [lineLabel, line] of [
      ['共有辺に触れない縦線', [c(5, -1), c(5, 11)]],
      ['共有辺を中点と端の間で横切る線', [c(-1, 2.5), c(11, 2.5)]],
    ] as const) {
      it(`${label}・${lineLabel}: 分けたあと T 字 0、中点は片と隣が同じ id で引く`, () => {
        const root = project([
          history('A', [[0, [A_M], A_M_V]]),
          history('B', [[0, [bShape], [...B_V, M]]]),
        ]);
        const after = splitAt(root, 'A', 1500, line);
        expect(tJunctions(after, 1500)).toEqual([]);
        expect(idSplits(after, 1500)).toEqual([]);
        const pieceWithM = leavesAt(after, 1500).find(
          (p) => p.feature.id !== asFeatureId('B') && idAt(after, String(p.feature.id), 1500, c(10, 5)) !== undefined,
        );
        expect(pieceWithM).toBeDefined();
        expect(idAt(after, String(pieceWithM!.feature.id), 1500, c(10, 5))).toBe(
          idAt(after, 'B', 1500, c(10, 5)),
        );
        // 分ける前の年は触らない。
        expect(idAt(after, 'B', 0, c(10, 5))).toBe('m');
      });
    }
  }
});

describe('分割 — 切り口が一直線上の共有頂点のすぐ横を通っても、片がその頂点を引く', () => {
  // 線 y=5+k 目盛りは、共有辺の中点 m=(10,5) の k 目盛り北で共有辺を横切る。切り口の点と m の間は
  // k 目盛りしかない。集合演算は m を消すので、戻さないと B だけが m を引く T 字になり、後で m を
  // 動かすと隙間ができる。戻すと 1〜2 目盛りの短い辺ができるが、長さ 0 ではないので保存できる。
  const A_M = leaf('A', ['a0', 's1', 'm', 's2', 'a3']);
  const B_M = leaf('B', ['b1', 'b2', 's2', 'm', 's1']);
  for (const k of [1, 2]) {
    it(`切り口が m の ${String(k)} 目盛り横: 分けたあと T 字 0、m は片と隣が同じ id で引く`, () => {
      const root = project([
        history('A', [[0, [A_M], [...A_V, M]]]),
        history('B', [[0, [B_M], [...B_V, M]]]),
      ]);
      const y = 5 + k * 1e-7;
      const after = splitAt(root, 'A', 1500, [c(-1, y), c(11, y)]);
      expect(tJunctions(after, 1500)).toEqual([]);
      expect(idSplits(after, 1500)).toEqual([]);
      const pieceWithM = leavesAt(after, 1500).find(
        (p) => p.feature.id !== asFeatureId('B') && idAt(after, String(p.feature.id), 1500, c(10, 5)) !== undefined,
      );
      expect(pieceWithM).toBeDefined();
      expect(idAt(after, String(pieceWithM!.feature.id), 1500, c(10, 5))).toBe(idAt(after, 'B', 1500, c(10, 5)));
    });
  }
});

describe('分割 — 切り口と付け替えを、隣の後ろの年の錨へも入れる（継ぎ目の検証 2-3。切り口は前の年の錨にも。B368）', () => {
  // 線 y=5 は共有辺を (10,5) で横切る（切り口が隣の辺の途中にできる）。
  const CUT = [c(-1, 5), c(11, 5)] as const;

  for (const [label, bShape] of B_SHAPES) {
    it(`${label}: 隣だけが後ろ（1700 年）に錨を持っていても、そこで T 字 0・id での共有が保たれる`, () => {
      const root = project([
        history('A', [[0, [A], A_V]]),
        history('B', [
          [0, [bShape], B_V],
          [1700, [bShape], B_V],
        ]),
      ]);
      const after = splitAt(root, 'A', 1500, CUT);
      for (const year of [1500, 1700, 2500]) {
        expect(tJunctions(after, year), `${String(year)} 年`).toEqual([]);
        expect(idSplits(after, year), `${String(year)} 年`).toEqual([]);
      }
      // 1700 年の B は切り口 (10,5) を、片と同じ id で引く。
      expect(idAt(after, 'B', 1700, c(10, 5))).toBeDefined();
      expect(idAt(after, 'B', 1700, c(10, 5))).toBe(idAt(after, 'A', 1700, c(10, 5)));
      // 分ける前の年も、B と A は切り口を同じ id で引く（形は変わらない）。B の歴史の錨は増えない（B368）。
      expect(idAt(after, 'B', 0, c(10, 0))).toBe('s1');
      expect(idAt(after, 'B', 0, c(10, 5))).toBe(idAt(after, 'B', 1700, c(10, 5)));
      expect(idAt(after, 'A', 0, c(10, 5))).toBe(idAt(after, 'B', 0, c(10, 5)));
      expect(tJunctions(after, 0)).toEqual([]);
      expect(after.histories.find((h) => h.featureId === asFeatureId('B'))!.series.entries.map((e) => e.start.year)).toEqual([0, 1700]);
    });
  }

  it('逆の組: B を分け、A だけが後ろの年に錨を持つ', () => {
    const root = project([
      history('A', [
        [0, [A], A_V],
        [1700, [A], A_V],
      ]),
      history('B', [[0, [B_BACKWARD], B_V]]),
    ]);
    const after = splitAt(root, 'B', 1500, [c(9, 5), c(21, 5)]);
    for (const year of [1500, 1700]) {
      expect(tJunctions(after, year), `${String(year)} 年`).toEqual([]);
      expect(idSplits(after, year), `${String(year)} 年`).toEqual([]);
    }
  });

  it('隣が共有辺を引かない後ろの錨は触らず、その先で元の境目に戻った錨には入れる（B144）', () => {
    // B は 1700 年に遠くへ移り（A と何も共有しない）、1800 年に元の形へ戻る。
    // 以前は 1700 年で打ち切り、1800 年の B は切り口を持たず古い id のままだった（T 字・共有切れ）。
    const far = [v('f0', 30, 0), v('f1', 40, 0), v('f2', 40, 10), v('f3', 30, 10)];
    const bFar = leaf('B', ['f0', 'f1', 'f2', 'f3']);
    const root = project([
      history('A', [[0, [A], A_V]]),
      history('B', [
        [0, [B_BACKWARD], B_V],
        [1700, [bFar], far],
        [1800, [B_BACKWARD], B_V],
      ]),
    ]);
    const after = splitAt(root, 'A', 1500, CUT);
    const bBefore = root.histories[1]!.series.entries;
    const bAfter = after.histories.find((h) => h.featureId === asFeatureId('B'))!.series.entries;
    const at = (entries: typeof bBefore, year: number) =>
      entries.find((e) => e.start.year === year)!;
    expect(at(bAfter, 1700)).toBe(at(bBefore, 1700));
    // 1500 年（分けた年）と、元の境目に戻った 1800 年は、切り口を持ち、片と同じ id を引く。
    for (const year of [1500, 1800]) {
      expect(tJunctions(after, year), `${String(year)} 年`).toEqual([]);
      expect(idSplits(after, year), `${String(year)} 年`).toEqual([]);
    }
  });

  it('隣が後ろの錨で辺の端を動かし、その先で元の座標に戻すと、戻った錨には切り口と付け替えが入る（審査の指摘 2・3）', () => {
    // B は 700 年に s1 を (14,0) へ動かし（切り口 (10,5) は動いた辺の上に無い）、900 年に (10,0) へ戻す。
    const moved = [v('s1', 14, 0), v('b1', 20, 0), v('b2', 20, 10), S2];
    const root = project([
      history('A', [[0, [A], A_V]]),
      history('B', [
        [0, [B_BACKWARD], B_V],
        [700, [B_BACKWARD], moved],
        [900, [B_BACKWARD], B_V],
      ]),
    ]);
    const after = splitAt(root, 'A', 500, CUT);
    // 700 年の B は記録どおり（切り口を入れない）。
    expect(ringCoords(placed(after, 'B', 700))[0]!.map((x) => [x.at.lon, x.at.lat])).toEqual([
      [14, 0],
      [20, 0],
      [20, 10],
      [10, 10],
    ]);
    // 500 年と、元の座標に戻った 900 年は、切り口を持ち、片と同じ id を引く。
    for (const year of [500, 900]) {
      expect(tJunctions(after, year), `${String(year)} 年`).toEqual([]);
      expect(idSplits(after, year), `${String(year)} 年`).toEqual([]);
    }
  });

  // B278: 継承先の後ろの錨は記録どおりの形に戻る（FR-55）が、新しくできた地物は 1 本の錨のまま続く。
  // 隣をそこで記録どおりの古い id に戻すと、新しくできた地物との共有が切れる（画面では、重なりの競合解決で
  // 継承先が削られた後も隣は古い id のまま残り、新しくできた地物の角を動かすと隙間ができた）。
  // A の 1800 年の錨は西の角 a0 を (-2,0) へ動かした形にする。分ける前の形と幾何同一だと B77 の裁定
  // （2026-12-22）で新しい片は 1800 年で終わり、1800 年より後の共有を見られないため。形が違う錨では
  // 質問で決める経路になり、新しい片を優先すれば後の年まで共有が続く（形同一で終わる方は
  // `src/ui/knife/split-later-anchor-b77.test.tsx` が見る）。
  for (const reuseCheck of [false, true]) {
    it(`継承先に後ろの錨があっても、新しくできた地物が居る間は、隣・継承先・新しい片が同じ座標を同じ id で引く（B278。使い回しの判定${reuseCheck ? 'あり' : 'なし'}）`, () => {
      // A は 1800 年に錨を持つ（西の角だけ動かした形）。B は 1700 年と 1900 年に錨を持つ。
      const root = project([
        history('A', [
          [0, [A], A_V],
          [1800, [A], [v('a0', -2, 0), ...A_V.slice(1)]],
        ]),
        history('B', [
          [0, [B_BACKWARD], B_V],
          [1700, [B_BACKWARD], B_V],
          [1900, [B_BACKWARD], B_V],
        ]),
      ]);
      const after = splitAt(root, 'A', 1500, CUT, reuseCheck);
      const piece = leavesAt(after, 1500).find((p) => !['A', 'B'].includes(String(p.feature.id)))!;
      const pieceId = String(piece.feature.id);
      for (const year of [1500, 1700, 1800, 1850, 1900, 2500]) {
        expect(idSplits(after, year), `${String(year)} 年`).toEqual([]);
      }
      // 継承先の次の錨（1800 年）の後も、B は切り口 (10,5) を新しい片と同じ id で引く。
      for (const year of [1700, 1850, 1900, 2500]) {
        expect(idAt(after, 'B', year, c(10, 5)), `${String(year)} 年`).toBeDefined();
        expect(idAt(after, 'B', year, c(10, 5)), `${String(year)} 年`).toBe(idAt(after, pieceId, year, c(10, 5)));
        // 新しい片と B のあいだに T 字は無い（1800 年からの A は記録どおりの形で新しい片と重なるので除く。画面では
        // 確定の前の重なりの競合解決で削られる）。
        expect(
          tJunctions(after, year).filter((t) => !t.startsWith('A の') && !t.includes('が A の辺')),
          `${String(year)} 年`,
        ).toEqual([]);
      }
      // 継承先の 1800 年の錨は形を変えない（記録どおり、西の角だけ動かした形）。切り口 (10,5) は、同じ辺を同じ座標で持つ
      // 錨として入る（一直線に乗るので形は変わらない。B368）。
      expect(ringCoords(placed(after, 'A', 1850))[0]!.map((x) => [x.at.lon, x.at.lat])).toEqual([
        [-2, 0],
        [10, 0],
        [10, 5],
        [10, 10],
        [0, 10],
      ]);
      expect(idAt(after, 'A', 1850, c(10, 5))).toBe(idAt(after, pieceId, 1850, c(10, 5)));
      // 分ける前の年も、B と A は角と切り口を同じ id で引く。B の歴史の錨は増えない（B368）。使い回しの判定ありでは、
      // 新しい片が引く角 s2 が、0 年の錨でも新しい id になる（新しい片が引かない s1 は元の id のまま）。
      expect(idSplits(after, 0)).toEqual([]);
      expect(idAt(after, 'B', 0, c(10, 5))).toBe(idAt(after, pieceId, 1500, c(10, 5)));
      expect(idAt(after, 'A', 0, c(10, 5))).toBe(idAt(after, 'B', 0, c(10, 5)));
      expect(after.histories.find((h) => h.featureId === asFeatureId('B'))!.series.entries.map((e) => e.start.year)).toEqual(
        [0, 1700, 1900],
      );
    });
  }

  it('元の地物が終わった後も、新しくできた地物は続き（B77）、隣は分けた年からの id で切り口を共有し続ける（B278 とその審査）', () => {
    // A は 2500 年に終わる。B は終わりの無い 1 本の錨。
    const aEnding: FeatureHistory = {
      featureId: asFeatureId('A'),
      series: normalizeSeries(
        [
          createAnchorEntry(
            createAnchor(asAnchorId('A-0'), createAnchorSnapshot([A], createVertexStore(A_V))),
            timePointYear(0),
            timePointYear(2500),
          ),
        ],
        CAL,
      ),
    };
    const root = project([aEnding, history('B', [[0, [B_BACKWARD], B_V]])]);
    const after = splitAt(root, 'A', 1500, CUT, true);
    const piece = leavesAt(after, 1500).find((p) => !['A', 'B'].includes(String(p.feature.id)))!;
    const pieceId = String(piece.feature.id);
    // A が終わる前も後も、新しくできた地物と B は切り口を同じ id で引く。
    for (const year of [2000, 2600]) {
      expect(idAt(after, 'B', year, c(10, 5)), `${String(year)} 年`).toBeDefined();
      expect(idAt(after, 'B', year, c(10, 5)), `${String(year)} 年`).toBe(idAt(after, pieceId, year, c(10, 5)));
      expect(idSplits(after, year), `${String(year)} 年`).toEqual([]);
      expect(tJunctions(after, year), `${String(year)} 年`).toEqual([]);
    }
    // 2500 年から先は A が居ない。新しくできた地物は終わりを継がずに残る。B は錨を割らず、同じ id を引き続ける。
    expect(leavesAt(after, 2600).map((p) => String(p.feature.id)).sort()).toEqual(['B', pieceId].sort());
    expect(ringCoords(placed(after, 'B', 2600))[0]!.map((x) => x.id)).toEqual(
      ringCoords(placed(after, 'B', 2000))[0]!.map((x) => x.id),
    );
    // B の歴史の錨は増えない。切り口は 0 年の錨に入り、分ける前の年も A と同じ id で引く（B368）。
    expect(
      after.histories.find((h) => h.featureId === asFeatureId('B'))!.series.entries.map((e) => e.start.year),
    ).toEqual([0]);
    expect(idAt(after, 'B', 1000, c(10, 5))).toBe(idAt(after, 'A', 1000, c(10, 5)));
    expect(tJunctions(after, 1000)).toEqual([]);
  });
});

// B203（横断レビューのお手紙 2026-11-21 の疑い 8）: 分けるの新しい片が使い回した元の頂点（B136）を後の年の動きに
// 追わせる判定に、継承先を書き換えた後の記録を渡していた。継承先はもうその頂点を引かないので、隣が後の年に
// 削られてその頂点を落としただけの記録を「付け替え」と読み、片がその年から別の頂点へ付け替わっていた。
describe('分けるの新しい片は、使い回した元の頂点が後の年に隣から落ちただけなら付け替わらない（B203）', () => {
  // A（左）と N（右）は 0 年から辺 q–v–p を共有する。N は 3000 年に、三角 P に削られて v を落とし、同じ隣（p と q の
  // 間）に P の頂点 y を引く（重なりの板で N を削った記録と同じ形）。
  const Q = v('q', 10, 0);
  const P_ = v('p', 10, 10);
  const V = v('v', 10, 5);
  const Y = v('y', 13, 5);
  const A_V2 = [v('a0', 0, 0), Q, V, P_, v('a3', 0, 10)];
  const A2 = leaf('A', ['a0', 'q', 'v', 'p', 'a3']);
  const N0 = leaf('N', ['q', 'n1', 'n2', 'p', 'v']);
  const N3 = leaf('N', ['q', 'n1', 'n2', 'p', 'y']);
  const N_V = [Q, v('n1', 20, 0), v('n2', 20, 10), P_];
  const PT = leaf('P', ['p', 'y', 'q']);
  const base = (): DomainProject =>
    project([
      history('A', [[0, [A2], A_V2]]),
      history('N', [
        [0, [N0], [...N_V, V]],
        [3000, [N3], [...N_V, Y]],
      ]),
      history('P', [[3000, [PT], [P_, Y, Q]]]),
    ]);

  it('A を 2000 年に縦に分け、右の小さい片が v を使い回す: 片は 3000 年も v を引き、錨は 1 本のまま', () => {
    const after = splitAt(base(), 'A', 2000, [c(6, -1), c(6, 11)]);
    const piece = leavesAt(after, 2000).find(
      (p) => p.feature.id !== asFeatureId('A') && p.feature.id !== asFeatureId('N'),
    );
    expect(piece).toBeDefined();
    const pieceId = String(piece!.feature.id);
    // 前提: 片は v を元の id のまま引き、継承先は引かない。
    expect(idAt(after, pieceId, 2000, c(10, 5))).toBe('v');
    expect(idAt(after, 'A', 2000, c(10, 5))).toBeUndefined();

    expect(idAt(after, pieceId, 3000, c(10, 5))).toBe('v');
    expect(idAt(after, pieceId, 3000, c(13, 5))).toBeUndefined();
    const pieceHistory = after.histories.find((h) => h.featureId === piece!.feature.id)!;
    expect(pieceHistory.series.entries.map((e) => e.start.year)).toEqual([2000]);
  });
});

// B278 の残り: 元の地物が後の年に、新しくできた地物が引き継ぐ角を動かしていると、その角の新しい頂点が
// 後の年に隣の辺の途中に乗る。角が動いた先の辺の上に新しい頂点が乗るなら、隣のその辺へ入れて
// 共有頂点にする（歴史の錨は増やさない）。
describe('分割 — 後の年に動いた角の新しい頂点を、隣の辺へ入れる（B278 の残り）', () => {
  // C=(10,10)-(22,20)、南の隣 D=(10,0)-(22,10)。南の辺 sw(10,10)–se(22,10) を共有する。
  // 1400 年の錨では sw が (9,10) へ動いている（C・D とも同じ id の体が動く）。
  const SW = v('sw', 10, 10);
  const SE = v('se', 22, 10);
  const C_V = [SW, SE, v('ne', 22, 20), v('nw', 10, 20)];
  const D_V = [v('d0', 10, 0), v('d1', 22, 0), SE, SW];
  const C = leaf('C', ['sw', 'se', 'ne', 'nw']);
  const D = leaf('D', ['d0', 'd1', 'se', 'sw']);
  const moved = (at: WorldCoordinate): Vertex => v('sw', at.lon, at.lat);
  const base = (later: readonly (readonly [number, WorldCoordinate])[]): DomainProject =>
    project([
      history('C', [
        [1000, [C], C_V],
        ...later.map(([year, at]) => [year, [C], C_V.map((x) => (x.id === SW.id ? moved(at) : x))] as const),
      ]),
      history('D', [
        [1000, [D], D_V],
        ...later.map(([year, at]) => [year, [D], D_V.map((x) => (x.id === SW.id ? moved(at) : x))] as const),
      ]),
    ]);
  // 1200 年に x=15 で縦に分ける。東の片（7×10）が継承先、西の片（5×10）が新しくできた地物。
  const split = (root: DomainProject): DomainProject => splitAt(root, 'C', 1200, [c(15, 9), c(15, 21)], true);
  const newPieceId = (root: DomainProject): string =>
    String(
      leavesAt(root, 1200).find(
        (p) => p.feature.id !== asFeatureId('C') && p.feature.id !== asFeatureId('D'),
      )!.feature.id,
    );

  it('角が辺の線に沿って動いた後の年: 隣が新しい頂点を同じ id で引き、T 字が残らない', () => {
    const after = split(base([[1400, c(9, 10)]]));
    const pieceId = newPieceId(after);
    const cornerId = idAt(after, pieceId, 1200, c(10, 10));
    expect(cornerId).toBeDefined();
    expect(cornerId).not.toBe('sw');
    // 1400 年、D は (9,10)–(15,10) の途中に乗る (10,10) を、新しくできた地物と同じ id で引く。
    expect(idAt(after, 'D', 1400, c(10, 10))).toBe(cornerId);
    const ring = ringCoords(placed(after, 'D', 1400))[0]!;
    const i = ring.findIndex((x) => x.id === cornerId);
    const neighbours = [ring[(i - 1 + ring.length) % ring.length]!.at, ring[(i + 1) % ring.length]!.at];
    expect(neighbours.map((p) => `${String(p.lon)},${String(p.lat)}`).sort()).toEqual(['15,10', '9,10']);
    // 継承先の 1400 年の輪も同じ頂点を引く（形は変わらない）。D・C の歴史の錨は増えない。
    expect(idAt(after, 'C', 1400, c(10, 10))).toBe(cornerId);
    expect(
      after.histories.find((h) => h.featureId === asFeatureId('C'))!.series.entries.map((e) => e.start.year),
    ).toEqual([1000, 1200, 1400]);
    expect(
      after.histories.find((h) => h.featureId === asFeatureId('D'))!.series.entries.map((e) => e.start.year),
    ).toEqual([1000, 1400]);
    // 新しくできた地物・D・継承先の間で、動いた角についての T 字は残らない
    // （切り口が継承先の記録どおりの辺に乗る形は別に残る）。
    expect(
      tJunctions(after, 1400).filter((x) => x.includes(cornerId!)),
    ).toEqual([]);
  });

  it('角が辺の線の外へ動いた後の年: 隣の輪は記録どおりで、新しい頂点は入らない', () => {
    const after = split(base([[1400, c(9, 9)]]));
    const pieceId = newPieceId(after);
    expect(idAt(after, 'D', 1400, c(10, 10))).toBeUndefined();
    expect(idAt(after, 'C', 1400, c(10, 10))).toBeUndefined();
    expect(idAt(after, pieceId, 1400, c(10, 10))).toBeDefined();
  });

  it('角が元の座標に戻る錨では付け替えで同じ id を引き、同じ頂点が 2 度並ばない', () => {
    const after = split(
      base([
        [1400, c(9, 10)],
        [1500, c(10, 10)],
      ]),
    );
    const pieceId = newPieceId(after);
    const cornerId = idAt(after, pieceId, 1200, c(10, 10));
    expect(idAt(after, 'D', 1400, c(10, 10))).toBe(cornerId);
    expect(idAt(after, 'D', 1500, c(10, 10))).toBe(cornerId);
    // ringCoords は同じ id を 2 度引く輪で投げる。
    expect(ringCoords(placed(after, 'D', 1500))[0]!.filter((x) => x.id === cornerId)).toHaveLength(1);
  });
});
