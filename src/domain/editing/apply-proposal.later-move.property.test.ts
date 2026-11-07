// 性質テスト: 後の錨で頂点が動く履歴があっても、分ける・結ぶで同じ id の体が同じ年に食い違わず、
// 後の錨の記録された座標はそのままで、隣との共有は本当に動く年まで続く
// （B136 の直しへの GPT の審査と再審査の指摘。合成の形の単体テストは `apply-proposal.neighbour-anchors.test.ts`）。
//
// 形: A=(0,0)-(10,10)。右の辺 s1–s2 を B=(10,0)-(20,10) と、下の辺 a0–s1 を線 L（l0, a0, s1, l3）と共有する。
// 後の年 y1 < y2 < y3 に、6 つの頂点のうち無作為に選んだものが同じ id のまま 1 回だけ動く（共有する頂点は
// それを引く履歴の全部で同じ年に同じだけ動く）。それぞれの履歴は y1〜y3 の無作為な部分集合に錨を持ち、
// 頂点が動かない錨は名前だけ変える錨。A は、終わりを持つ（後の錨は無い）か、後の錨を持つかのどちらか。
// T 年（0 < T < y1）に A を縦に分けるか、A と B を結ぶ。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries, resolveAt, type AnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import {
  createLeafFeature,
  createLineFeature,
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
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/index';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { vertexCoordKey } from '../vertex-weld';
import { createVertexReuseCheck } from '../vertex-reuse';
import { applyMergeProposal, applySplitProposal } from './apply-proposal';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const c = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);

const A_IDS = ['a0', 's1', 's2', 'a3'] as const;
const B_IDS = ['s1', 'b1', 'b2', 's2'] as const;
const L_IDS = ['l0', 'a0', 's1', 'l3'] as const;
const MOVABLE = ['a0', 's1', 's2', 'a3', 'b1', 'b2'] as const;
const BASE: Record<string, [number, number]> = {
  a0: [0, 0],
  s1: [10, 0],
  s2: [10, 10],
  a3: [0, 10],
  b1: [20, 0],
  b2: [20, 10],
  l0: [-5, -5],
  l3: [15, -5],
};

/** 頂点ごとの「動く年と移動量」。表に無い頂点は動かない。 */
type Schedule = ReadonlyMap<string, { year: number; dx: number; dy: number }>;

function bodiesAt(ids: readonly string[], schedule: Schedule, year: number): Vertex[] {
  return ids.map((id) => {
    const [lon, lat] = BASE[id]!;
    const mv = schedule.get(id);
    return mv !== undefined && mv.year <= year
      ? createVertex(asVertexId(id), c(lon + mv.dx, lat + mv.dy))
      : createVertex(asVertexId(id), c(lon, lat));
  });
}

function leafOf(id: string, name: string, ids: readonly string[]): Feature {
  return createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 3000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), ids.map((x) => asVertexId(x)))]),
  );
}

function lineOf(name: string): Feature {
  return createLineFeature(
    asFeatureId('L'),
    createBasicAttributes(name, 0, 3000),
    COLOR,
    L_IDS.map((x) => asVertexId(x)),
  );
}

/** 年の並び（0 と後の錨）で履歴を作る。頂点が動かない年は名前だけ変える錨になる。 */
function historyOf(
  id: string,
  ids: readonly string[],
  make: (name: string) => Feature,
  years: readonly number[],
  schedule: Schedule,
  end: number | null,
): FeatureHistory {
  const all = [0, ...years];
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      all.map((year, i) =>
        createAnchorEntry(
          createAnchor(
            asAnchorId(`${id}-${String(year)}`),
            createAnchorSnapshot(
              [make(`${id}国@${String(year)}`)],
              createVertexStore(bodiesAt(ids, schedule, year)),
            ),
          ),
          timePointYear(year),
          i + 1 < all.length ? timePointYear(all[i + 1]!) : end === null ? null : timePointYear(end),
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
});

interface World {
  readonly root: DomainProject;
  readonly t: number;
  readonly years: readonly number[];
}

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
      }),
      { minLength: 1, maxLength: 6 },
    ),
    bAnchors: fc.array(fc.boolean(), { minLength: 3, maxLength: 3 }),
    lAnchors: fc.array(fc.boolean(), { minLength: 3, maxLength: 3 }),
    aEnds: fc.boolean(),
    aEndIndex: fc.integer({ min: 0, max: 3 }),
    aAnchors: fc.array(fc.boolean(), { minLength: 3, maxLength: 3 }),
  })
  .map(({ t, years, moves, bAnchors, lAnchors, aEnds, aEndIndex, aAnchors }) => {
    const schedule = new Map<string, { year: number; dx: number; dy: number }>();
    for (const m of moves) {
      if (!schedule.has(m.id)) schedule.set(m.id, { year: years[m.yearIndex]!, dx: m.dx, dy: m.dy });
    }
    // 錨の年: 選んだ年と、その履歴が引く頂点が動く年。
    const yearsFor = (ids: readonly string[], picks: readonly boolean[]): number[] =>
      years.filter((y, i) => picks[i] === true || ids.some((id) => schedule.get(id)?.year === y));
    // 終わる A の終わりは後の錨の年のどれか、または全部の後。終わる前に共有する頂点が動けば、A もその年に
    // 錨を持つ（入力の時点で同じ id の体が食い違わないように）。
    const aEnd = aEnds ? (aEndIndex < 3 ? years[aEndIndex]! : 2500) : null;
    const aYears = yearsFor(A_IDS, aAnchors).filter((y) => aEnd === null || y < aEnd);
    const root = project([
      historyOf('A', A_IDS, (n) => leafOf('A', n, A_IDS), aYears, schedule, aEnd),
      historyOf('B', B_IDS, (n) => leafOf('B', n, B_IDS), yearsFor(B_IDS, bAnchors), schedule, null),
      historyOf('L', L_IDS, (n) => lineOf(n), yearsFor(L_IDS, lAnchors), schedule, null),
    ]);
    return { root, t, years };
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

/**
 * 後の錨の記録された座標はそのまま: 元の錨が引く座標の並びは、直した後の錨が引く座標の並びから
 * 「元に無い点（切り口として足された点）」を除いたものと同じ。
 */
function assertLaterAnchorsKeepCoordinates(before: DomainProject, after: DomainProject, t: number): void {
  for (const hb of before.histories) {
    const ha = after.histories.find((h) => h.featureId === hb.featureId);
    expect(ha).toBeDefined();
    for (const eb of hb.series.entries) {
      if (eb.start.year <= t) continue;
      const ea = ha!.series.entries.find((e) => e.start.year === eb.start.year);
      expect(ea, `${String(hb.featureId)} の ${String(eb.start.year)} 年の錨`).toBeDefined();
      for (const fb of eb.anchor.snapshot.features) {
        const fa = ea!.anchor.snapshot.features.find((f) => f.id === fb.id)!;
        const keysBefore = coordKeysOf(fb, eb.anchor.snapshot.vertices);
        const set = new Set(keysBefore);
        const keysAfter = coordKeysOf(fa, ea!.anchor.snapshot.vertices).filter((k) => set.has(k));
        expect(keysAfter, `${String(fb.id)} の ${String(eb.start.year)} 年の座標`).toEqual(keysBefore);
      }
    }
  }
}

/**
 * 共有は本当に動く年まで続く: 新しい持ち主（新しい片・結んだ国）が居る年 t（`until` の手前）に、隣の
 * 地物が新しい持ち主の頂点と同じ座標を引いていれば、同じ id で引いている。
 */
function assertSharingKept(
  after: DomainProject,
  ownerIds: ReadonlySet<FeatureId>,
  skip: ReadonlySet<FeatureId>,
  times: readonly number[],
  until: number | null,
): void {
  for (const t of times) {
    if (until !== null && t >= until) continue;
    const w = at(after, t);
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
        const ownerId = ownerByKey.get(vertexCoordKey(getVertex(store, id)!.coordinate));
        if (ownerId === undefined) continue;
        expect(
          id,
          `${String(f.id)} の ${String(t)} 年の頂点 ${String(id)} は新しい持ち主の ${String(ownerId)} と同じ座標`,
        ).toBe(ownerId);
      }
    }
  }
}

function laterEntries(h: FeatureHistory, t: number): AnchorEntry[] {
  return h.series.entries.filter((e) => e.start.year > t);
}

describe('後の錨で頂点が動く・名前だけ変わる・線が共有する・元の面に終わりがある形（性質）', () => {
  it('分ける: ばらつき無し、後の錨の座標はそのまま、隣との共有は継承先の次の錨の手前まで続く', () => {
    fc.assert(
      fc.property(worldArb, fc.integer({ min: 2, max: 8 }), ({ root, t, years }, cutX) => {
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
          choice: createInheritanceChoiceAt(largestPieceIndex(result)),
          nonInherited: { attributes: createBasicAttributes('片', t, 3000), color: COLOR },
          ids: freshIdPorts(),
          reusable: createVertexReuseCheck(root.histories, timePointYear(t), CAL),
        });
        const after = applySplitProposal(root, toEditProposal(proposal, timePointYear(t)), CAL);
        expect(divergenceCount(root)).toBe(0); // 入力の時点で食い違っていない（生成の確認）
        expect(divergenceCount(after)).toBe(0);
        const aId = asFeatureId('A');
        assertLaterAnchorsKeepCoordinates(root, after, t);
        // 継承先の次の錨からは、継承先が記録どおり分ける前の形に戻るので、隣の付け替えもそこで区切る（FR-55）。
        const aNext = laterEntries(root.histories.find((h) => h.featureId === aId)!, t)[0]?.start.year ?? null;
        const owners = new Set<FeatureId>((proposal.newFeatures ?? [proposal.newFeature]).map((f) => f.id));
        assertSharingKept(after, owners, new Set([aId]), [t, ...years, 2600], aNext);
      }),
      { numRuns: 80 },
    );
  });

  it('結ぶ: ばらつき無し、後の錨の座標はそのまま、隣との共有は本当に動く年まで続く', () => {
    fc.assert(
      fc.property(worldArb, ({ root, t, years }) => {
        const w = at(root, t);
        const built = buildMergeProposal({
          features: w.features,
          vertices: createVertexStore(w.vertices),
          targetIds: [asFeatureId('A'), asFeatureId('B')],
          atTime: t,
          parentDecision: parentNone,
          propertyDecision: propertyNew({ attributes: createBasicAttributes('結', 0, 3000), color: COLOR }),
          ids: makeIdPorts(),
          reusable: createVertexReuseCheck(root.histories, timePointYear(t), CAL),
        });
        if (built.status !== MERGE_STATUS.Proposal) throw new Error('結べない');
        const after = applyMergeProposal(root, toMergeEditProposal(built.proposal, timePointYear(t)), CAL);
        expect(divergenceCount(after)).toBe(0);
        assertLaterAnchorsKeepCoordinates(root, after, t);
        const owners = new Set<FeatureId>([built.proposal.resultFeatureId]);
        assertSharingKept(after, owners, new Set([asFeatureId('A'), asFeatureId('B')]), [t, ...years, 2600], null);
      }),
      { numRuns: 80 },
    );
  });
});
