// 性質テスト: 後の錨で頂点が動く履歴があっても、分ける・結ぶで同じ id の体が同じ年に食い違わず、
// 後の錨の記録された座標はそのままで、隣との共有は（その頂点を引き続けている間は）本当に動く年まで続く
// （合成の形の単体テストは `apply-proposal.neighbour-anchors.test.ts`）。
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
  createInheritanceChoiceAt,
  toEditProposal,
} from '../knife/proposal';
import { prepareSplit, largestPieceIndex } from '../knife/split-geometry';
import { parentNone, propertyNew } from '../merge/decision';
import { makeIdPorts } from '../merge/fixtures';
import { MERGE_STATUS, toMergeEditProposal } from '../merge/proposal';
import { INCONSISTENCY, checkConsistency } from '../persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/index';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { vertexCoordKey } from '../vertex-weld';
import { createEditProposal } from '../consistency/types';
import { applyEditProposal } from './apply-proposal';
import { applySplitProposal } from './apply-carve-proposal';
import { applyMergeProposal } from './apply-merge-proposal';
import { createGeoParams } from '../geo/geo-params';
import { ringCoordinates, ringFlaws } from '../geometry/ring-flaws';
import { buildForest } from '../hierarchy/forest';
import { detectTerminalOverlaps } from '../spatial/overlap';
import { extractTerminalShapes } from '../spatial/terminals';
import { mergeOnScreen, splitOnScreen } from '../../test-support/screen-proposals';

/** 片の大小と面積を測る惑星（地球の大きさの球。B325）。 */
const KNIFE_TEST_GEO = createGeoParams(40075, 0);

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 1, 1);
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
  l0: [1, -5],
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
      // 移動先が、ほかの頂点の元の座標や移動先と重ならないように、経度の端数を頂点ごとに変える
      // （偶然同じ座標に重なると、「同じ座標なのに別の id」として共有の検査が誤って検出する）。q は
      // 西へ動く（東へ動くと二つ目の領土が L の土地へ入り込み、重なるケースばかりになる）。
      const dx = (m.id === 'q' ? -1 : 1) * (m.dx + (MOVABLE.indexOf(m.id) + 1) / 16);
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

    // L: 無作為に 1 つの歴史の錨で共有頂点を参照しない（空白の期間を挟むこともある）。その年に共有頂点が
    // 動くなら通常の歴史の錨とする。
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
  originalFlags: readonly (readonly boolean[])[],
  label: string,
): void {
  containersOf(f).forEach(({ ids, closed }, ringIndex) => {
    const pts = ids.map((id) => getVertex(store, id)!.coordinate);
    const original = originalFlags[ringIndex]!;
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
  });
}

/**
 * 輪 1 本の並びで、元の点と追加された点を見分ける。元の点の座標の並びが、修正後の並びの中にその順で
 * 現れる対応付けを探し、対応した位置を真、追加された点の位置を偽で返す。座標が同じ点が
 * 複数あるときは、頂点の番号まで同じ対応付けを優先する（別の輪の元の点や、付け替えで番号が変わった
 * 元の点と、座標が同じ追加された点を取り違えないため）。対応付けが無ければ undefined。
 */
function originalFlagsInRing(
  beforeIds: readonly VertexId[],
  beforePts: readonly WorldCoordinate[],
  afterIds: readonly VertexId[],
  afterPts: readonly WorldCoordinate[],
): boolean[] | undefined {
  const n = beforePts.length;
  const m = afterPts.length;
  // best[i][j]: 元の i 番目からの並びを、修正後の j 番目からの並びに対応付けたときの、番号まで同じ
  // 点の最大数。対応付けられなければ -Infinity。
  const best: number[][] = Array.from({ length: n + 1 }, () => Array<number>(m + 1).fill(-Infinity));
  best[n]!.fill(0);
  const matchScore = (i: number, j: number): number =>
    vertexCoordKey(beforePts[i]!) === vertexCoordKey(afterPts[j]!)
      ? (beforeIds[i] === afterIds[j] ? 1 : 0) + best[i + 1]![j + 1]!
      : -Infinity;
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      best[i]![j] = Math.max(best[i]![j + 1]!, matchScore(i, j));
    }
  }
  if (best[0]![0] === -Infinity) return undefined;
  const flags = Array<boolean>(m).fill(false);
  let i = 0;
  for (let j = 0; j < m && i < n; j += 1) {
    // 同点なら、番号まで同じ点のほうを元の点とし、そうでなければ足された点として飛ばす。
    if (matchScore(i, j) === best[i]![j] && (beforeIds[i] === afterIds[j] || matchScore(i, j) > best[i]![j + 1]!)) {
      flags[j] = true;
      i += 1;
    }
  }
  return i === n ? flags : undefined;
}

/**
 * より新しい年の歴史の錨の記録された座標と期間はそのままにする。輪ごとに、元の歴史の錨が参照する
 * 座標の並びは、修正後の歴史の錨が参照する座標の並びから「元に無い点（切り口として追加された点）」
 * を除いたものと同じ順で現れ、追加された点はその歴史の錨の辺の上にある。元の点と追加された点の
 * 見分けは輪ごとの並びで行う（座標だけで見分けると、追加された点が元の点と座標が同じときに 1 つ多く
 * 数える）。
 */
function assertLaterAnchorsKeepCoordinates(
  before: DomainProject,
  after: DomainProject,
  t: number,
  ended: ReadonlySet<FeatureId> = new Set(),
): void {
  for (const hb of before.histories) {
    // 結合で消える地物は、時間的飛び地を挟まないより新しい年の歴史の錨ごと終わる（B218）ので
    // 対象外にする。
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
        const label = `${String(fb.id)} の ${String(eb.start.year)} 年`;
        const beforeRings = containersOf(fb);
        const afterRings = containersOf(fa);
        expect(afterRings.length, `${label} の輪の数`).toBe(beforeRings.length);
        const originalFlags = afterRings.map((afterRing, ringIndex) => {
          const beforeRing = beforeRings[ringIndex]!;
          const flags = originalFlagsInRing(
            beforeRing.ids,
            beforeRing.ids.map((id) => getVertex(eb.anchor.snapshot.vertices, id)!.coordinate),
            afterRing.ids,
            afterRing.ids.map((id) => getVertex(ea!.anchor.snapshot.vertices, id)!.coordinate),
          );
          expect(flags, `${label} の ${String(ringIndex)} 番目の輪の元の座標の並び`).toBeDefined();
          return flags!;
        });
        assertAddedPointsOnEdges(fa, ea!.anchor.snapshot.vertices, originalFlags, label);
      }
    }
  }
}

/**
 * `id` の、`t` に有効な歴史の錨を翌年で終わらせ、次の歴史の錨までを時間的飛び地にした世界
 * （より新しい年の歴史の錨がなければそのまま）。
 */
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
 * 共有は本当に動く年まで続く: 新しい持ち主（新しい片・結合した国）が存在する年（`until` の手前）に、
 * 隣の地物が新しい持ち主の頂点と同じ座標を参照していれば、同じ id で参照している。途中にその頂点を
 * 参照しない歴史の錨（参照の無い中間の錨・空白の期間）を挟んでも同じ（B144）。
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
 * T 字がないことの確認: 新しい持ち主（分割した片・結合した地物）の頂点が、隣の地物の辺のうち **両端が確定の年と同じ
 * 座標にある辺**の途中（両端を除く）に乗っていないこと（`until` の手前）。隣の辺の両端が分割した年と同じ座標に戻った
 * 歴史の錨にも、切り口が入っていることを確認する。端が動いた辺は除く。分割した片は終わりのない歴史の錨であり、より
 * 新しい年の移動に追従しないため、延長上を動いた辺に角が乗るのは入力の形状どおりである。その辺の途中に新しい持ち主の
 * 点が乗るのも、結合前の主体や隣の辺が既にその点の上を通っていた入力の形状どおりである。結合した地物はその年の主体の
 * 形を合わせた形なので、より新しい年に動いた角が隣の辺に乗る場合と、主体の辺どうしが既に交わっていた点
 * （`drawnCrossingsAt`）に角ができる場合も除く。
 */
/**
 * 頂点が確定の年の座標にあるかどうか（元の頂点は元の座標。切り口の点は確定の年の座標のまま。付け替え
 * 先の新しい id は付け替え元の元の座標と比べる。後の年の移動に追従した先では確定の年の座標に無い）。
 */
function atBase(id: VertexId, at: WorldCoordinate, remap: ReadonlyMap<VertexId, VertexId>): boolean {
  const base = BASE[String(id)];
  if (base !== undefined) return vertexCoordKey(at) === vertexCoordKey(c(...base));
  const origins = [...remap].filter(([, to]) => to === id).map(([from]) => BASE[String(from)]);
  if (origins.length === 0 || origins.some((o) => o === undefined)) return true;
  return origins.some((o) => vertexCoordKey(at) === vertexCoordKey(c(...o!)));
}

/**
 * 確定前の記録で、主体（`targets`）の輪郭の辺どうしが `year` 年に交わっている点。生成した移動が大きいため、主体の面が
 * 自分やもう片方の主体と交わる年ができる。結果地物はその年の主体の形の和なので、その点に角ができる。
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
 * 新しくできた地物が参照しない角は、どの年も元の頂点の id のまま（1 つの角が年によって ID を変えない）。付け替えで採番された新しい id のうち、新しくできた地物が参照せず、ほかの古い id とも
 * 統合されないものは、どの歴史の錨にも現れない。
 */
function assertOriginalIdsKept(
  before: DomainProject,
  after: DomainProject,
  remap: ReadonlyMap<VertexId, VertexId>,
  pieces: readonly Feature[],
): void {
  const heldByPieces = new Set(pieces.flatMap((f) => referencedVertexIds(f)));
  // 分割前の記録のどこかにある番号は、作り直した番号ではない（同じ座標の既存の番号へ統合する付け
  // 替え。種を +3 ずらすと q → a0 がこれに当たり、a0 は分割前に A・L・L2 が参照している）。
  const preexisting = new Set<VertexId>();
  for (const h of before.histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) for (const id of referencedVertexIds(f)) preexisting.add(id);
      for (const id of e.anchor.snapshot.vertices.byId.keys()) preexisting.add(id);
    }
  }
  const sources = new Map<VertexId, number>();
  for (const [from, to] of remap) if (from !== to) sources.set(to, (sources.get(to) ?? 0) + 1);
  const proposedOnly = [...remap].filter(
    ([from, to]) => from !== to && !heldByPieces.has(to) && sources.get(to) === 1 && !preexisting.has(to),
  );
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
 * 分割前の年の共有は切れない（B368）: `year` 年に 2 つの地物が同じ頂点を参照していた点では、分割後もその 2 つは同じ
 * 頂点を参照する（より古い年の歴史の錨で片方だけを付け替えると切れる）。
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

/** 隣の面情報の歴史の錨は増えない（B368）: `owners` の歴史の錨の開始年は、分割前と同じ。 */
function assertNeighbourAnchorsKept(before: DomainProject, after: DomainProject, owners: readonly string[]): void {
  const startsOf = (root: DomainProject, owner: string): number[] =>
    root.histories.find((h) => h.featureId === asFeatureId(owner))!.series.entries.map((e) => e.start.year);
  for (const owner of owners) expect(startsOf(after, owner), `${owner} の歴史の錨`).toEqual(startsOf(before, owner));
}

/** A の輪が、どの歴史の錨でも自己交差していないか（確定と読み込みと同じ判定）。 */
function aRingCrossesItself(root: DomainProject): boolean {
  const a = root.histories.find((h) => h.featureId === asFeatureId('A'));
  if (a === undefined) return false;
  return a.series.entries.some((e) =>
    e.anchor.snapshot.features.some(
      (f) =>
        f.kind === 'leaf' &&
        f.shape.rings.some((r) => {
          const pts = ringCoordinates(r.vertexIds, e.anchor.snapshot.vertices);
          return pts !== undefined && ringFlaws(pts).crossings > 0;
        }),
    ),
  );
}

/**
 * 歴史の錨のどれかで、末端地物どうしが重なる状態か（読み込みの検査と同じ判定）。0 年の形では
 * 重ならないが、より新しい年の歴史の錨で頂点が動くと重なることがある。その状態では切り口が隣の辺の
 * 途中に乗ったまま入らないことがある（種を +14 ずらすと、500 年の L の辺の途中に切り口 (5, 0) が
 * 残って落ちた）。歴史の錨の終了年で始まる区間は地物が減るだけなので、開始年だけ確認する。
 */
function terminalOverlapExists(root: DomainProject): boolean {
  const years = [...new Set(root.histories.flatMap((h) => h.series.entries.map((e) => e.start.year)))];
  return years.some((year) => {
    const w = at(root, year);
    const shapes = extractTerminalShapes(buildForest(w.features), createVertexStore(w.vertices));
    return detectTerminalOverlaps(shapes, { proveDisjointBeforeKernel: true }).some((pair) => pair.belowGrid !== true);
  });
}

describe('後の錨で頂点が動く・名前だけ変わる・隣の面や集約地物の子が共有する・同じ座標の別 id・参照の無い中間の錨・元の面に終わりがある形（性質）', () => {
  it('分ける: ばらつき無し、後の錨の座標はそのまま、隣・継承先との共有は元の地物が終わった後も続く', () => {
    const seen = { two: 0, l2: 0, qMoved: 0 };
    fc.assert(
      fc.property(worldArb, fc.integer({ min: 2, max: 8 }), ({ root, t, years }, cutX) => {
        // 末端地物どうしが重なる世界は入力から外す（上の terminalOverlapExists の説明）。
        fc.pre(!terminalOverlapExists(root));
        expect(divergenceCount(root)).toBe(0); // 入力の時点で食い違っていない（生成の確認）
        const w = at(root, t);
        const a = w.features.find((f) => f.id === asFeatureId('A'));
        if (a?.kind !== 'leaf') throw new Error('A が居ない');
        const store = createVertexStore(w.vertices);
        const result = prepareSplit(a, store, createOpenKnifeLine([c(cutX, -1), c(cutX, 11)])).result;
        if (result === undefined) return;
        // 二つ目の領土・L2・q が動く形を実際に試した回数（下限は下で確かめる）。
        if (a.shape.rings.length > 1) seen.two += 1;
        if (root.histories.some((h) => h.featureId === asFeatureId('L2'))) seen.l2 += 1;
        const qMoved = root.histories
          .find((h) => h.featureId === asFeatureId('A'))!
          .series.entries.some((e) => {
            const q = e.anchor.snapshot.vertices.byId.get(asVertexId('q'));
            return q !== undefined && (q.coordinate.lon !== 0 || q.coordinate.lat !== 0);
          });
        if (qMoved) seen.qMoved += 1;
        const proposal = splitOnScreen(root, timePointYear(t), {
          target: a,
          store: store.byId,
          result,
          choice: createInheritanceChoiceAt(largestPieceIndex(result, KNIFE_TEST_GEO)),
          nonInherited: { attributes: createBasicAttributes('片', t, 3000), color: COLOR },
          ids: freshIdPorts(),
        });
        const after = applySplitProposal(root, toEditProposal(proposal, timePointYear(t)), CAL);
        expect(divergenceCount(after)).toBe(0);
        const aId = asFeatureId('A');
        // 付け替えと切り口は区切りを置かずに持ち込む。継承先のより新しい年の歴史の錨（記録どおり分割前の形）も、
        // 座標が同じ頂点は新しい片と同じ id を参照する。新しい片は元の地物の終了年を継がない（B77）ので、元の
        // 地物が終了したより新しい年も、隣接する地物との共有を確認する。
        assertLaterAnchorsKeepCoordinates(root, after, t);
        const pieces = proposal.newFeatures ?? [proposal.newFeatures[0]!];
        const owners = new Set<FeatureId>(pieces.map((f) => f.id));
        const times = [t, ...years, ...years.map((y) => y + 10), 2600];
        assertSharingKept(after, owners, new Set(), times, null);
        assertOriginalIdsKept(root, after, toEditProposal(proposal, timePointYear(t)).snapshot.vertexRemap, pieces);
        // L2 は同じ座標の別の頂点 a0・q を 1 つの輪で参照するので、畳む付け替えをより古い年へ入れられず、分けた年に
        // 歴史の錨が作成されることがある。
        assertNeighbourAnchorsKept(root, after, ['B', 'L', 'G', 'C']);
        assertEarlierSharingKept(root, after, 0);
        // 継承先の後ろの錨は分ける前の形で新しい片と重なり、切り口がその辺の途中に乗る（画面では確定前の重なりの
        // 競合解決で削られる）ので、T 字の判定は継承先を除いて行う。
        assertNoTJunctions(after, owners, new Set([aId]), times, null, toEditProposal(proposal, timePointYear(t)).snapshot.vertexRemap);
      }),
      { numRuns: 400 },
    );
    // 生成器が、二つ目の領土と L2 と q の移動の形を実際に通している（種+0〜+19の最小値より
    // 余裕を持って低い下限）。
    expect(seen.two).toBeGreaterThan(100);
    expect(seen.l2).toBeGreaterThan(100);
    expect(seen.qMoved).toBeGreaterThan(10);
  });

  it('結ぶ: ばらつき無し、後の錨の座標はそのまま、隣との共有は本当に動く年まで続く', () => {
    fc.assert(
      fc.property(worldArb, ({ root, t, years }) => {
        expect(divergenceCount(root)).toBe(0);
        const w = at(root, t);
        const built = mergeOnScreen(root, timePointYear(t), {
          features: w.features,
          vertices: createVertexStore(w.vertices),
          targetIds: [asFeatureId('A'), asFeatureId('B')],
          parentDecision: parentNone,
          propertyDecision: propertyNew({ attributes: createBasicAttributes('結', 0, 3000), color: COLOR }),
          ids: makeIdPorts(),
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
        const built = mergeOnScreen(root, timePointYear(t), {
          features: w.features,
          vertices: createVertexStore(w.vertices),
          targetIds: [asFeatureId('A'), asFeatureId('B')],
          parentDecision: parentNone,
          propertyDecision: propertyNew({ attributes: createBasicAttributes('結', 0, 3000), color: COLOR }),
          ids: makeIdPorts(),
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
    // A と B が共有する辺 s1–s2 の途中に頂点を追加する。off が 0 ならクリックで辺の上、そうでなければ
    // ドラッグで辺の外へ置いた点。より新しい年の歴史の錨へは、辺の両端の座標が追加した年と
    // 同じ歴史の錨にだけ入る。
    fc.assert(
      fc.property(worldArb, fc.integer({ min: -3, max: 3 }), fc.integer({ min: 1, max: 9 }), ({ root, t, years }, off, y) => {
        // A の輪が自己交差する状態は入力から外す。より新しい年の歴史の錨で a0 が右の辺 s1–s2 を
        // 越えるなど、確定では作れない形であり、その年は足した頂点が A と B のどちらか一方にだけ
        // 入ることがある（種を +2・+3 ずらすと再現し、落ちた入力は全部この形だった）。
        fc.pre(!aRingCrossesItself(root));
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
