// 性質テスト: 後の錨で頂点が動く履歴があっても、分ける・結ぶで同じ id の体が同じ年に食い違わず、
// 後の錨の記録された座標はそのままで、隣との共有は（その頂点を引き続けている間は）本当に動く年まで続く
// （B136 の直しへの GPT の審査 1〜3 回目。合成の形の単体テストは `apply-proposal.neighbour-anchors.test.ts`）。
//
// 形: A=(0,0)-(10,10)。右の辺 s1–s2 を B=(10,0)-(20,10) と、下の辺 a0–s1 を隣の面 L（l0, a0, s1, l3）と、
// 上の辺 a3–s2 を集約地物 G の子 C=(0,10)-(10,20)（C も自分の歴史を持つ）と共有する。無作為に、A に
// 二つ目の領土 [-10,0]×[-10,0] を足し、その接点 (0,0) を a0 とは別の id q で引かせ、隣の面 L2（a0, u, q）に
// 同じ座標の別 id 2 つを引かせる。後の年 y1 < y2 < y3 に、頂点のうち無作為に選んだものが同じ id のまま
// 1 回だけ動き、無作為にその後の年に元の座標へ戻る（共有する頂点はそれを引く履歴の全部で同じ年に同じだけ
// 動く。戻るのも同じ）。各履歴は y1〜y3 の無作為な
// 部分集合に錨を持ち、頂点が動かない錨は名前だけ変える錨。L は無作為に、途中の錨で共有頂点を引かない
// （参照の無い中間の錨。空白の期間を挟むことも）。A は終わりを持つか、後の錨を持つか。
// T 年（0 < T < y1）に A を縦に分けるか、A と B を結ぶか、A と B が共有する辺 s1–s2 に頂点を足す
// （辺の上か、ドラッグで辺の外へ置いた点）。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import {
  createAggregateFeature,
  createLeafFeature,
  referencedVertexIds,
  type Feature,
} from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId, type VertexId } from '../ids';
import { freshIdPorts } from '../knife/fixtures';
import { createOpenKnifeLine } from '../knife/knife-line';
import {
  assembleSplitProposal,
  createInheritanceChoiceAt,
  toEditProposal,
} from '../knife/proposal';
import { executeSplit, largestPieceIndex } from '../knife/split-geometry';
import { parentNone, propertyNew } from '../merge/decision';
import { makeIdPorts } from '../merge/fixtures';
import { MERGE_STATUS, buildMergeProposal, toMergeEditProposal } from '../merge/proposal';
import { INCONSISTENCY, checkConsistency } from '../persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/index';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { vertexCoordKey } from '../vertex-weld';
import { createMergeVertexReuseCheck, createVertexReuseCheck } from '../vertex-reuse';
import { createEditProposal } from '../consistency/types';
import { applyEditProposal } from './apply-proposal';
import { applySplitProposal } from './apply-carve-proposal';
import { applyMergeProposal } from './apply-merge-proposal';
import { createGeoParams } from '../geo/geo-params';

/** 片の大小と面積を測る惑星（地球の大きさの球。B325）。 */
const KNIFE_TEST_GEO = createGeoParams(40075, 0);

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const c = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);

const A_IDS = ['a0', 's1', 's2', 'a3'] as const;
const A2_IDS = ['m0', 'm1', 'q', 'm3'] as const; // 二つ目の領土。q は a0 と同じ座標の別 id。
const B_IDS = ['s1', 'b1', 'b2', 's2'] as const;
const L_IDS = ['l0', 'a0', 's1', 'l3'] as const;
const L_BARE_IDS = ['l0', 'l1', 'l3'] as const; // 共有頂点を引かない中間の錨
const L2_IDS = ['a0', 'u', 'q'] as const;
const C_IDS = ['a3', 's2', 'c2', 'c3'] as const;
const MOVABLE = ['a0', 's1', 's2', 'a3', 'b1', 'b2', 'q', 'c2'] as const;
const BASE: Record<string, [number, number]> = {
  a0: [0, 0],
  s1: [10, 0],
  s2: [10, 10],
  a3: [0, 10],
  b1: [20, 0],
  b2: [20, 10],
  l0: [-5, -5],
  l1: [5, -10],
  l3: [15, -5],
  m0: [-10, -10],
  m1: [0, -10],
  q: [0, 0],
  m3: [-10, 0],
  u: [-5, 5],
  c2: [10, 20],
  c3: [0, 20],
};

/** 頂点ごとの「動く年と移動量」と、元の座標へ戻る年（無ければ戻らない）。表に無い頂点は動かない。 */
type Move = { year: number; dx: number; dy: number; back?: number };
type Schedule = ReadonlyMap<string, Move>;

/** 頂点がその年に動いた先に居るか（動く年から戻る年の手前まで）。 */
const isMovedAt = (mv: Move | undefined, year: number): boolean =>
  mv !== undefined && mv.year <= year && (mv.back === undefined || year < mv.back);

/** その年に、頂点の座標が変わる（動く・戻る）か。 */
const changesAt = (mv: Move | undefined, year: number): boolean =>
  mv !== undefined && (mv.year === year || mv.back === year);

function bodiesAt(ids: readonly string[], schedule: Schedule, year: number): Vertex[] {
  return ids.map((id) => {
    const [lon, lat] = BASE[id]!;
    const mv = schedule.get(id);
    return isMovedAt(mv, year)
      ? createVertex(asVertexId(id), c(lon + mv!.dx, lat + mv!.dy))
      : createVertex(asVertexId(id), c(lon, lat));
  });
}

const ring = (id: string, ids: readonly string[]) =>
  createTerritoryRing(asRingId(id), ids.map((x) => asVertexId(x)));

function leafA(name: string, two: boolean): Feature {
  return createLeafFeature(
    asFeatureId('A'),
    createBasicAttributes(name, 0, 3000),
    COLOR,
    createShape(two ? [ring('A-r1', A_IDS), ring('A-r2', A2_IDS)] : [ring('A-r1', A_IDS)]),
  );
}

function leafOf(id: string, name: string, ids: readonly string[], parentId?: FeatureId): Feature {
  return createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 3000),
    COLOR,
    createShape([ring(`${id}-r`, ids)]),
    parentId === undefined ? {} : { parentId },
  );
}

interface AnchorSpec {
  readonly year: number;
  /** この錨が引く頂点 id（錨ごとに変えられる。参照の無い中間の錨）。 */
  readonly ids: readonly string[];
  readonly make: (name: string) => readonly Feature[];
  /** この錨の終わり（次の錨の始まりより前なら空白の期間ができる）。省略時は次の錨の始まり。 */
  readonly end?: number;
}

function historyOf(
  id: string,
  specs: readonly AnchorSpec[],
  schedule: Schedule,
  finalEnd: number | null,
): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      specs.map((spec, i) => {
        const next = i + 1 < specs.length ? specs[i + 1]!.year : finalEnd;
        const end = spec.end ?? next;
        return createAnchorEntry(
          createAnchor(
            asAnchorId(`${id}-${String(spec.year)}`),
            createAnchorSnapshot(
              spec.make(`${id}@${String(spec.year)}`),
              createVertexStore(bodiesAt(spec.ids, schedule, spec.year)),
            ),
          ),
          timePointYear(spec.year),
          end === null ? null : timePointYear(end),
        );
      }),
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

interface World {
  readonly root: DomainProject;
  readonly t: number;
  readonly years: readonly number[];
}

const picks3 = fc.array(fc.boolean(), { minLength: 3, maxLength: 3 });

const worldArb: fc.Arbitrary<World> = fc
  .record({
    t: fc.integer({ min: 100, max: 400 }),
    years: fc
      .uniqueArray(fc.integer({ min: 500, max: 2000 }), { minLength: 3, maxLength: 3 })
      .map((ys) => [...ys].sort((x, y) => x - y)),
    moves: fc.array(
      fc.record({
        id: fc.constantFrom(...MOVABLE),
        yearIndex: fc.integer({ min: 0, max: 2 }),
        dx: fc.integer({ min: 1, max: 40 }),
        dy: fc.integer({ min: -5, max: 5 }),
        back: fc.option(fc.integer({ min: 1, max: 2 }), { nil: undefined }),
      }),
      { minLength: 1, maxLength: 8 },
    ),
    two: fc.boolean(),
    bAnchors: picks3,
    lAnchors: picks3,
    lBare: fc.option(fc.record({ index: fc.integer({ min: 0, max: 2 }), gap: fc.boolean() }), {
      nil: undefined,
    }),
    l2Anchors: picks3,
    cAnchors: picks3,
    aEnds: fc.boolean(),
    aEndIndex: fc.integer({ min: 0, max: 3 }),
    aAnchors: picks3,
  })
  .map(({ t, years, moves, two, bAnchors, lAnchors, lBare, l2Anchors, cAnchors, aEnds, aEndIndex, aAnchors }) => {
    const schedule = new Map<string, Move>();
    for (const m of moves) {
      // 動いた先が、ほかの頂点の元の座標や動いた先と重ならないように、経度の端数を頂点ごとに変える
      // （偶然同じ座標に乗ると「同じ座標なのに別の id」として共有の検査が誤って鳴る）。
      const dx = m.dx + (MOVABLE.indexOf(m.id) + 1) / 16;
      const back = m.back === undefined ? undefined : years[m.yearIndex + m.back];
      if (!schedule.has(m.id)) {
        schedule.set(m.id, back === undefined ? { year: years[m.yearIndex]!, dx, dy: m.dy } : { year: years[m.yearIndex]!, dx, dy: m.dy, back });
      }
    }
    const yearsFor = (ids: readonly string[], picks: readonly boolean[]): number[] =>
      years.filter((y, i) => picks[i] === true || ids.some((id) => changesAt(schedule.get(id), y)));
    const simple = (
      ids: readonly string[],
      make: (name: string) => readonly Feature[],
      picks: readonly boolean[],
    ): AnchorSpec[] => [0, ...yearsFor(ids, picks)].map((year) => ({ year, ids, make }));

    const aIds = two ? [...A_IDS, ...A2_IDS] : [...A_IDS];
    const aEnd = aEnds ? (aEndIndex < 3 ? years[aEndIndex]! : 2500) : null;
    const aSpecs = simple(aIds, (n) => [leafA(n, two)], aAnchors).filter((s) => aEnd === null || s.year < aEnd);

    // L: 無作為に 1 つの錨で共有頂点を引かない（空白の期間を挟むことも）。その年に共有頂点が動くなら普通の錨。
    const lBareYear = lBare === undefined ? undefined : years[lBare.index]!;
    const lYears = [...new Set([...yearsFor(L_IDS, lAnchors), ...(lBareYear === undefined ? [] : [lBareYear])])].sort(
      (x, y) => x - y,
    );
    const lSpecs: AnchorSpec[] = [0, ...lYears].map((year) => {
      const movesHere = L_IDS.some((id) => changesAt(schedule.get(id), year));
      if (year === lBareYear && !movesHere) {
        const spec: AnchorSpec = { year, ids: L_BARE_IDS, make: (n) => [leafOf('L', n, L_BARE_IDS)] };
        return lBare?.gap === true ? { ...spec, end: year + 20 } : spec;
      }
      return { year, ids: L_IDS, make: (n) => [leafOf('L', n, L_IDS)] };
    });

    const gId = asFeatureId('G');
    const gMake = (n: string): Feature[] => [createAggregateFeature(gId, createBasicAttributes(n, 0, 3000), COLOR)];

    const histories = [
      historyOf('A', aSpecs, schedule, aEnd),
      historyOf('B', simple(B_IDS, (n) => [leafOf('B', n, B_IDS)], bAnchors), schedule, null),
      historyOf('L', lSpecs, schedule, null),
      historyOf('G', [{ year: 0, ids: [], make: gMake }], schedule, null),
      historyOf('C', simple(C_IDS, (n) => [leafOf('C', n, C_IDS, gId)], cAnchors), schedule, null),
    ];
    if (two) {
      histories.push(historyOf('L2', simple(L2_IDS, (n) => [leafOf('L2', n, L2_IDS)], l2Anchors), schedule, null));
    }
    return { root: project(histories), t, years };
  });

function at(root: DomainProject, year: number): { features: Feature[]; vertices: Vertex[] } {
  const features: Feature[] = [];
  const vertices: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind !== 'present') continue;
    features.push(...r.entry.anchor.snapshot.features);
    vertices.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return { features, vertices };
}

function divergenceCount(root: DomainProject): number {
  return checkConsistency(root, CAL).inconsistencies.filter(
    (x) => x.kind === INCONSISTENCY.VertexCoordinateDivergence,
  ).length;
}

function coordKeysOf(f: Feature, store: VertexStore): string[] {
  return referencedVertexIds(f).map((id) => vertexCoordKey(getVertex(store, id)!.coordinate));
}

/** 地物の輪ごとの頂点 id の並び（輪は閉じる）。 */
function containersOf(f: Feature): { readonly ids: readonly VertexId[]; readonly closed: boolean }[] {
  if (f.kind === 'leaf') return f.shape.rings.map((r) => ({ ids: r.vertexIds, closed: true }));
  return [];
}

/** 点 p から線分 a–b までの距離。 */
function distanceToSegment(p: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate): number {
  const dx = b.lon - a.lon;
  const dy = b.lat - a.lat;
  const len2 = dx * dx + dy * dy;
  const t = len2 <= 0 ? 0 : Math.min(1, Math.max(0, ((p.lon - a.lon) * dx + (p.lat - a.lat) * dy) / len2));
  return Math.hypot(a.lon + dx * t - p.lon, a.lat + dy * t - p.lat);
}

/**
 * 後の錨に足された点（切り口）は、その錨の辺の上にある（B145）: 元に無い点は、輪の並びで前後の
 * 元の点を結ぶ辺の上に乗っている（その錨の形を変えない）。
 */
function assertAddedPointsOnEdges(
  f: Feature,
  store: VertexStore,
  originalKeys: ReadonlySet<string>,
  label: string,
): void {
  for (const { ids, closed } of containersOf(f)) {
    const pts = ids.map((id) => getVertex(store, id)!.coordinate);
    const original = pts.map((p) => originalKeys.has(vertexCoordKey(p)));
    const n = pts.length;
    pts.forEach((p, i) => {
      if (original[i]) return;
      const find = (step: 1 | -1): WorldCoordinate | undefined => {
        for (let k = 1; k < n; k += 1) {
          const j = closed ? (i + step * k + n) % n : i + step * k;
          if (j < 0 || j >= n) return undefined;
          if (original[j]) return pts[j];
        }
        return undefined;
      };
      const prev = find(-1);
      const next = find(1);
      expect(prev !== undefined && next !== undefined, `${label}: 足された点の前後に元の点がある`).toBe(true);
      expect(
        distanceToSegment(p, prev!, next!),
        `${label}: 足された点 (${String(p.lon)}, ${String(p.lat)}) は辺の上`,
      ).toBeLessThan(3e-7);
    });
  }
}

/**
 * 後の錨の記録された座標と期間はそのまま: 元の錨が引く座標の並びは、直した後の錨が引く座標の並びから
 * 「元に無い点（切り口として足された点）」を除いたものと同じで、足された点はその錨の辺の上にある。
 */
function assertLaterAnchorsKeepCoordinates(
  before: DomainProject,
  after: DomainProject,
  t: number,
  ended: ReadonlySet<FeatureId> = new Set(),
): void {
  for (const hb of before.histories) {
    // 結合で消える地物は、時間的飛び地を挟まない後の年の錨ごと終わる（B218）ので見ない。
    if (ended.has(hb.featureId)) continue;
    const ha = after.histories.find((h) => h.featureId === hb.featureId);
    expect(ha).toBeDefined();
    for (const eb of hb.series.entries) {
      if (eb.start.year <= t) continue;
      const ea = ha!.series.entries.find((e) => e.start.year === eb.start.year);
      expect(ea, `${String(hb.featureId)} の ${String(eb.start.year)} 年の錨`).toBeDefined();
      expect(ea!.end?.year ?? null).toBe(eb.end?.year ?? null);
      for (const fb of eb.anchor.snapshot.features) {
        const fa = ea!.anchor.snapshot.features.find((f) => f.id === fb.id)!;
        const keysBefore = coordKeysOf(fb, eb.anchor.snapshot.vertices);
        const set = new Set(keysBefore);
        const keysAfter = coordKeysOf(fa, ea!.anchor.snapshot.vertices).filter((k) => set.has(k));
        expect(keysAfter, `${String(fb.id)} の ${String(eb.start.year)} 年の座標`).toEqual(keysBefore);
        assertAddedPointsOnEdges(fa, ea!.anchor.snapshot.vertices, set, `${String(fb.id)} の ${String(eb.start.year)} 年`);
      }
    }
  }
}

/** `id` の、`t` に効いている錨を翌年で終わらせ、次の錨までを時間的飛び地にした世界（後の錨が無ければそのまま）。 */
function withGapAfter(root: DomainProject, id: string, t: number): DomainProject {
  return {
    ...root,
    histories: root.histories.map((h) => {
      if (h.featureId !== asFeatureId(id)) return h;
      const at = h.series.entries.filter((e) => e.start.year <= t).length - 1;
      if (at === h.series.entries.length - 1) return h;
      const entries = h.series.entries.map((e, i) => (i === at ? { ...e, end: timePointYear(t + 1) } : e));
      return { ...h, series: { entries } };
    }),
  };
}

/**
 * 共有は本当に動く年まで続く: 新しい持ち主（新しい片・結んだ国）が居る年（`until` の手前）に、隣の
 * 地物が新しい持ち主の頂点と同じ座標を引いていれば、同じ id で引いている。途中にその頂点を引かない錨
 * （参照の無い中間の錨・空白の期間）を挟んでも同じ（B144）。
 */
function assertSharingKept(
  after: DomainProject,
  ownerIds: ReadonlySet<FeatureId>,
  skip: ReadonlySet<FeatureId>,
  times: readonly number[],
  until: number | null,
): void {
  for (const time of times) {
    if (until !== null && time >= until) continue;
    const w = at(after, time);
    const ownerByKey = new Map<string, VertexId>();
    const store = createVertexStore(w.vertices);
    for (const f of w.features) {
      if (!ownerIds.has(f.id)) continue;
      for (const id of referencedVertexIds(f)) {
        ownerByKey.set(vertexCoordKey(getVertex(store, id)!.coordinate), id);
      }
    }
    for (const f of w.features) {
      if (ownerIds.has(f.id) || skip.has(f.id)) continue;
      for (const id of referencedVertexIds(f)) {
        const key = vertexCoordKey(getVertex(store, id)!.coordinate);
        const ownerId = ownerByKey.get(key);
        if (ownerId === undefined) continue;
        expect(
          id,
          `${String(f.id)} の ${String(time)} 年の頂点 ${String(id)} は新しい持ち主の ${String(ownerId)} と同じ座標`,
        ).toBe(ownerId);
      }
    }
  }
}

/**
 * T 字が無い: 新しい持ち主（新しい片・結んだ国）の頂点が、隣の地物の辺のうち **両端が確定の年と同じ
 * 座標にある辺**の途中（両端を除く）に乗っていない（`until` の手前）。隣の辺の両端が分けた年と同じ座標に
 * 戻った錨にも切り口が入っていることを見る（審査の指摘 2。端が動いて戻ると、戻った錨に切り口が入らず
 * T 字が残っていた）。端が動いた辺は除く（片は終わりの無い錨で後の移動に付いていかないので、延長上を
 * 動いた辺に片の角が乗るのは入力の形どおり。その辺の途中に新しい持ち主の点が乗るのも、結ぶ前の主体・隣の
 * 辺が既にその点の上を通っていた入力の形どおり）。結んだ国はその年の主体の形を合わせた形なので、後の年に動いた角が
 * 隣の辺に乗る場合と、主体の辺どうしが既に交わっていた点（`drawnCrossingsAt`）に角ができる場合も除く。
 */
/**
 * 頂点が確定の年の座標にあるか（元の頂点は元の座標。切り口の点は確定の年の座標のまま。付け替え先の
 * 新しい id は付け替え元の元の座標と比べる。後の年の動きに付いて行った先では確定の年の座標に無い）。
 */
function atBase(id: VertexId, at: WorldCoordinate, remap: ReadonlyMap<VertexId, VertexId>): boolean {
  const base = BASE[String(id)];
  if (base !== undefined) return vertexCoordKey(at) === vertexCoordKey(c(...base));
  const origins = [...remap].filter(([, to]) => to === id).map(([from]) => BASE[String(from)]);
  if (origins.length === 0 || origins.some((o) => o === undefined)) return true;
  return origins.some((o) => vertexCoordKey(at) === vertexCoordKey(c(...o!)));
}

/**
 * 確定の前の記録で、主体（`targets`）の輪の辺どうしが `year` 年に交わっている点。生成した移動は大きく、主体の面が自分や
 * もう片方の主体と交わる年ができる。結果地物はその年の主体の形の和なので、その点に角を持つ。
 */
function targetCrossingsAt(before: DomainProject, targets: ReadonlySet<FeatureId>, year: number): WorldCoordinate[] {
  const w = at(before, year);
  const store = createVertexStore(w.vertices);
  const edges = w.features
    .filter((f) => targets.has(f.id))
    .flatMap((f) => containersOf(f))
    .flatMap(({ ids }) => ids.map((id, i) => [getVertex(store, id)!.coordinate, getVertex(store, ids[(i + 1) % ids.length]!)!.coordinate] as const));
  const out: WorldCoordinate[] = [];
  edges.forEach(([a, b], i) => {
    for (const [p, q] of edges.slice(i + 1)) {
      const det = (b.lon - a.lon) * (q.lat - p.lat) - (b.lat - a.lat) * (q.lon - p.lon);
      if (det === 0) continue;
      const s = ((p.lon - a.lon) * (q.lat - p.lat) - (p.lat - a.lat) * (q.lon - p.lon)) / det;
      const u = ((p.lon - a.lon) * (b.lat - a.lat) - (p.lat - a.lat) * (b.lon - a.lon)) / det;
      const inside = (x: number): boolean => x > 1e-9 && x < 1 - 1e-9;
      if (inside(s) && inside(u)) out.push(c(a.lon + (b.lon - a.lon) * s, a.lat + (b.lat - a.lat) * s));
    }
  });
  return out;
}

function assertNoTJunctions(
  after: DomainProject,
  ownerIds: ReadonlySet<FeatureId>,
  skip: ReadonlySet<FeatureId>,
  times: readonly number[],
  until: number | null,
  remap: ReadonlyMap<VertexId, VertexId>,
  drawnCrossingsAt: (year: number) => readonly WorldCoordinate[] = () => [],
): void {
  for (const time of times) {
    if (until !== null && time >= until) continue;
    const w = at(after, time);
    const store = createVertexStore(w.vertices);
    // 確定の前の記録で、主体の辺どうしが既に交わっていた点（入力の形どおり）。
    const crossings = drawnCrossingsAt(time);
    const isCrossing = (p: WorldCoordinate): boolean => crossings.some((x) => Math.hypot(x.lon - p.lon, x.lat - p.lat) < 1e-6);
    const ownerPoints: WorldCoordinate[] = [];
    for (const f of w.features) {
      if (!ownerIds.has(f.id)) continue;
      for (const id of referencedVertexIds(f)) {
        const coordinate = getVertex(store, id)!.coordinate;
        if (atBase(id, coordinate, remap) && !isCrossing(coordinate)) ownerPoints.push(coordinate);
      }
    }
    for (const f of w.features) {
      if (ownerIds.has(f.id) || skip.has(f.id)) continue;
      for (const { ids, closed } of containersOf(f)) {
        const pts = ids.map((id) => getVertex(store, id)!.coordinate);
        const edgeCount = closed ? pts.length : pts.length - 1;
        for (let i = 0; i < edgeCount; i += 1) {
          const a = pts[i]!;
          const b = pts[(i + 1) % pts.length]!;
          if (!atBase(ids[i]!, a, remap) || !atBase(ids[(i + 1) % ids.length]!, b, remap)) continue;
          for (const p of ownerPoints) {
            if (Math.hypot(p.lon - a.lon, p.lat - a.lat) < 1e-9 || Math.hypot(p.lon - b.lon, p.lat - b.lat) < 1e-9) continue;
            expect(
              distanceToSegment(p, a, b) < 1e-9,
              `${String(f.id)} の ${String(time)} 年の辺の途中に新しい持ち主の点 (${String(p.lon)}, ${String(p.lat)})`,
            ).toBe(false);
          }
        }
      }
    }
  }
}

/**
 * 新しくできた地物が引かない角は、どの年も元の頂点の id のまま（B368 の S6。1 つの角が年で呼び名を変えない。B278 の審査の
 * 指摘 1）: 新しくできた地物が引かず、ほかの古い id と畳まれない付け替えの新しい id は、どの錨にも出てこない。
 */
function assertOriginalIdsKept(
  after: DomainProject,
  remap: ReadonlyMap<VertexId, VertexId>,
  pieces: readonly Feature[],
): void {
  const heldByPieces = new Set(pieces.flatMap((f) => referencedVertexIds(f)));
  const sources = new Map<VertexId, number>();
  for (const [from, to] of remap) if (from !== to) sources.set(to, (sources.get(to) ?? 0) + 1);
  const proposedOnly = [...remap].filter(([from, to]) => from !== to && !heldByPieces.has(to) && sources.get(to) === 1);
  for (const h of after.histories) {
    for (const e of h.series.entries) {
      const cited = new Set(e.anchor.snapshot.features.flatMap((f) => referencedVertexIds(f)));
      for (const [from, to] of proposedOnly) {
        expect(cited.has(to), `${String(h.featureId)} の ${String(e.start.year)} 年の錨が ${String(from)} の作り直した id を引く`).toBe(false);
      }
    }
  }
}

/**
 * 分ける前の年の共有は切れない（B368）: `year` 年に 2 つの地物が同じ頂点を引いていた点では、分けた後もその 2 つは同じ
 * 頂点を引く（前の年の錨で片方だけを付け替えると切れる）。
 */
function assertEarlierSharingKept(before: DomainProject, after: DomainProject, year: number): void {
  const citers = (root: DomainProject): Map<VertexId, Map<string, string>> => {
    const w = at(root, year);
    const store = createVertexStore(w.vertices);
    const out = new Map<VertexId, Map<string, string>>();
    for (const f of w.features) {
      for (const id of referencedVertexIds(f)) {
        const list = out.get(id) ?? new Map<string, string>();
        out.set(id, list.set(String(f.id), vertexCoordKey(getVertex(store, id)!.coordinate)));
      }
    }
    return out;
  };
  const now = [...citers(after).values()];
  for (const [id, owners] of citers(before)) {
    const kept = now.some((list) => [...owners].every(([owner, key]) => list.get(owner) === key));
    expect(kept, `${String(year)} 年に ${[...owners.keys()].join('・')} が共有していた頂点 ${String(id)}`).toBe(true);
  }
}

/** 隣の面情報の歴史の錨は増えない（B368）: `owners` の履歴の錨の始まりの年は、分ける前と同じ。 */
function assertNeighbourAnchorsKept(before: DomainProject, after: DomainProject, owners: readonly string[]): void {
  const startsOf = (root: DomainProject, owner: string): number[] =>
    root.histories.find((h) => h.featureId === asFeatureId(owner))!.series.entries.map((e) => e.start.year);
  for (const owner of owners) expect(startsOf(after, owner), `${owner} の歴史の錨`).toEqual(startsOf(before, owner));
}

describe('後の錨で頂点が動く・名前だけ変わる・隣の面や集約地物の子が共有する・同じ座標の別 id・参照の無い中間の錨・元の面に終わりがある形（性質）', () => {
  it('分ける: ばらつき無し、後の錨の座標はそのまま、隣・継承先との共有は元の地物が終わった後も続く', () => {
    fc.assert(
      fc.property(worldArb, fc.integer({ min: 2, max: 8 }), ({ root, t, years }, cutX) => {
        expect(divergenceCount(root)).toBe(0); // 入力の時点で食い違っていない（生成の確認）
        const w = at(root, t);
        const a = w.features.find((f) => f.id === asFeatureId('A'));
        if (a?.kind !== 'leaf') throw new Error('A が居ない');
        const store = createVertexStore(w.vertices);
        const result = executeSplit(a, store, createOpenKnifeLine([c(cutX, -1), c(cutX, 11)]));
        if (result === undefined) return;
        const proposal = assembleSplitProposal({
          target: a,
          store: store.byId,
          result,
          choice: createInheritanceChoiceAt(largestPieceIndex(result, KNIFE_TEST_GEO)),
          nonInherited: { attributes: createBasicAttributes('片', t, 3000), color: COLOR },
          ids: freshIdPorts(),
          reusable: createVertexReuseCheck(root.histories, timePointYear(t), CAL),
        });
        const after = applySplitProposal(root, toEditProposal(proposal, timePointYear(t)), CAL);
        expect(divergenceCount(after)).toBe(0);
        const aId = asFeatureId('A');
        // 付け替えと切り口は区切りを置かずに持ち込む（B278 とその審査）。継承先の後ろの錨（記録どおり分ける前の形）も、
        // 座標が同じ頂点は新しい片と同じ id を引く。新しい片は元の地物の終わりを継がない（B77）ので、元の地物が
        // 終わった後の年も、隣との共有を見る。
        assertLaterAnchorsKeepCoordinates(root, after, t);
        const pieces = proposal.newFeatures ?? [proposal.newFeature];
        const owners = new Set<FeatureId>(pieces.map((f) => f.id));
        const times = [t, ...years, ...years.map((y) => y + 10), 2600];
        assertSharingKept(after, owners, new Set(), times, null);
        assertOriginalIdsKept(after, toEditProposal(proposal, timePointYear(t)).snapshot.vertexRemap, pieces);
        // L2 は同じ座標の別の頂点 a0・q を 1 つの輪で引くので、畳む付け替えを前の年へ入れられず、分けた年に錨が立つことがある。
        assertNeighbourAnchorsKept(root, after, ['B', 'L', 'G', 'C']);
        assertEarlierSharingKept(root, after, 0);
        // 継承先の後ろの錨は分ける前の形で新しい片と重なり、切り口がその辺の途中に乗る（画面では確定の前の重なりの
        // 競合解決で削られる）ので、T 字は継承先を除いて見る。
        assertNoTJunctions(after, owners, new Set([aId]), times, null, toEditProposal(proposal, timePointYear(t)).snapshot.vertexRemap);
      }),
      { numRuns: 400 },
    );
  });

  it('結ぶ: ばらつき無し、後の錨の座標はそのまま、隣との共有は本当に動く年まで続く', () => {
    fc.assert(
      fc.property(worldArb, ({ root, t, years }) => {
        expect(divergenceCount(root)).toBe(0);
        const w = at(root, t);
        const built = buildMergeProposal({
          features: w.features,
          vertices: createVertexStore(w.vertices),
          targetIds: [asFeatureId('A'), asFeatureId('B')],
          parentDecision: parentNone,
          propertyDecision: propertyNew({ attributes: createBasicAttributes('結', 0, 3000), color: COLOR }),
          ids: makeIdPorts(),
          reusable: createMergeVertexReuseCheck(root.histories, timePointYear(t), CAL),
        });
        if (built.status !== MERGE_STATUS.Proposal) throw new Error('結べない');
        const after = applyMergeProposal(root, toMergeEditProposal(built.proposal, timePointYear(t)), CAL);
        expect(divergenceCount(after)).toBe(0);
        assertLaterAnchorsKeepCoordinates(root, after, t, new Set([asFeatureId('A'), asFeatureId('B')]));
        const owners = new Set<FeatureId>([built.proposal.resultFeatureId]);
        const times = [t, ...years, ...years.map((y) => y + 10), 2600];
        assertSharingKept(after, owners, new Set([asFeatureId('A'), asFeatureId('B')]), times, null);
        assertNoTJunctions(after, owners, new Set([asFeatureId('A'), asFeatureId('B')]), times, null, built.proposal.vertexRemap, (year) =>
          targetCrossingsAt(root, new Set([asFeatureId('A'), asFeatureId('B')]), year),
        );
      }),
      { numRuns: 400 },
    );
  });

  it('結ぶ（A が時間的飛び地の後に戻る）: ばらつき無し、戻る A の後の錨の座標もそのまま、隣との共有は本当に動く年まで続く', () => {
    fc.assert(
      fc.property(worldArb, ({ root: drawn, t, years }) => {
        const root = withGapAfter(drawn, 'A', t);
        expect(divergenceCount(root)).toBe(0);
        const w = at(root, t);
        const built = buildMergeProposal({
          features: w.features,
          vertices: createVertexStore(w.vertices),
          targetIds: [asFeatureId('A'), asFeatureId('B')],
          parentDecision: parentNone,
          propertyDecision: propertyNew({ attributes: createBasicAttributes('結', 0, 3000), color: COLOR }),
          ids: makeIdPorts(),
          reusable: createMergeVertexReuseCheck(root.histories, timePointYear(t), CAL),
        });
        if (built.status !== MERGE_STATUS.Proposal) throw new Error('結べない');
        const after = applyMergeProposal(root, toMergeEditProposal(built.proposal, timePointYear(t)), CAL);
        expect(divergenceCount(after)).toBe(0);
        assertLaterAnchorsKeepCoordinates(root, after, t, new Set([asFeatureId('B')]));
        const owners = new Set<FeatureId>([built.proposal.resultFeatureId]);
        const times = [t, ...years, ...years.map((y) => y + 10), 2600];
        assertSharingKept(after, owners, new Set([asFeatureId('A'), asFeatureId('B')]), times, null);
        assertNoTJunctions(after, owners, new Set([asFeatureId('A'), asFeatureId('B')]), times, null, built.proposal.vertexRemap, (year) =>
          targetCrossingsAt(root, new Set([asFeatureId('A'), asFeatureId('B')]), year),
        );
      }),
      { numRuns: 400 },
    );
  });

  it('辺に足す: ばらつき無し、押した地物と隣は後ろのどの年でも同じく足した頂点を引く（辺の外へ置いても）', () => {
    // A と B が共有する辺 s1–s2 の途中に頂点を足す。off が 0 ならクリックで辺の上、そうでなければドラッグで
    // 辺の外へ置いた点（審査の指摘 1）。後ろの錨へは、辺の両端の座標が足した年と同じ錨にだけ入る。
    fc.assert(
      fc.property(worldArb, fc.integer({ min: -3, max: 3 }), fc.integer({ min: 1, max: 9 }), ({ root, t, years }, off, y) => {
        expect(divergenceCount(root)).toBe(0);
        const w = at(root, t);
        const a = w.features.find((f) => f.id === asFeatureId('A'));
        if (a?.kind !== 'leaf') throw new Error('A が居ない');
        const added = createVertex(asVertexId('new-1'), c(10 + off, y));
        const rings = a.shape.rings.map((r) =>
          r.id === asRingId('A-r1') ? ring('A-r1', ['a0', 's1', 'new-1', 's2', 'a3']) : r,
        );
        const pressed = createLeafFeature(a.id, a.attributes, a.color, createShape(rings));
        const after = applyEditProposal(
          root,
          createEditProposal(a.id, timePointYear(t), {
            feature: pressed,
            vertices: [added],
            edgeInsert: { startVertexId: asVertexId('s1'), endVertexId: asVertexId('s2'), vertexId: added.id },
          }),
          CAL,
        );
        expect(divergenceCount(after)).toBe(0);
        const atT = (id: string): string => vertexCoordKey(c(...BASE[id]!));
        const times = [t, ...years, ...years.map((yr) => yr + 10), 2600];
        for (const time of times) {
          const wt = at(after, time);
          const store = createVertexStore(wt.vertices);
          const cites = (id: string): boolean | undefined => {
            const f = wt.features.find((x) => x.id === asFeatureId(id));
            return f === undefined ? undefined : referencedVertexIds(f).includes(added.id);
          };
          const bFeature = wt.features.find((x) => x.id === asFeatureId('B'));
          const endsAtT =
            getVertex(store, asVertexId('s1')) !== undefined &&
            vertexCoordKey(getVertex(store, asVertexId('s1'))!.coordinate) === atT('s1') &&
            vertexCoordKey(getVertex(store, asVertexId('s2'))!.coordinate) === atT('s2');
          if (bFeature !== undefined) {
            expect(cites('B'), `B の ${String(time)} 年`).toBe(endsAtT);
          }
          const inA = cites('A');
          if (inA !== undefined && bFeature !== undefined) {
            expect(inA, `A と B の ${String(time)} 年`).toBe(cites('B'));
          }
        }
      }),
      { numRuns: 400 },
    );
  });
});
