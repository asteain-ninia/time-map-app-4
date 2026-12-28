// 集約地物を［動かす］で引いた確定の、記録の置き場と後の年の引き継ぎ（所有者の裁定 2026-11-01）。
//
//   npx vitest run src/domain/editing/apply-proposal.aggregate-move.test.ts

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createEditProposal } from '../consistency/types';
import { eachInOwnSeries } from '../deletion/fixtures';
import { createAggregateFeature, createLeafFeature, referencedVertexIds, type Feature } from '../feature';
import { asAnchorId, type VertexId } from '../ids';
import { checkConsistency, INCONSISTENCY } from '../persistence/consistency';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { createShape } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { applyEditProposal, reportVertexCarryForward } from './apply-proposal';
import { buildSnapshot } from './edit-flow';
import { coord, fid, territory, vid } from './fixtures';
import { moveVertexSet, planAggregateMove } from './move';
import { checkVertexCoordinateInvariant } from '../vertex-coordinate-invariant';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

const calendar = getCalendar('gregorian');
const ATTRS = createBasicAttributes('test', 0, 9999);
const COLOR = createColorInfo(true, '#111', '#222', '#333');
const T = timePointYear(1000);

function body(id: string, lon: number, lat: number): Vertex {
  return createVertex(vid(id), coord(lon, lat));
}

function leaf(id: string, parent: string | undefined, vertexIds: readonly string[]): Feature {
  return createLeafFeature(
    fid(id),
    ATTRS,
    COLOR,
    createShape([territory(`r-${id}`, vertexIds)]),
    parent === undefined ? {} : { parentId: fid(parent) },
  );
}

function history(
  owner: string,
  entries: ReadonlyArray<{
    readonly year: number;
    readonly features: readonly Feature[];
    readonly vertices: readonly Vertex[];
  }>,
): FeatureHistory {
  return {
    featureId: fid(owner),
    series: {
      entries: entries.map((e) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}-${String(e.year)}`), {
            features: e.features,
            vertices: createVertexStore(e.vertices),
          }),
          timePointYear(e.year),
        ),
      ),
    },
  };
}

/** `histories` は上位領域の錨へ下位領域を並べて書いてよい。下位領域ごとの歴史へ分けて組む。 */
function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories: eachInOwnSeries(histories, calendar),
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function featuresAtT(root: DomainProject): Feature[] {
  const out: Feature[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, T, calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.features);
  }
  return out;
}

/** 計画を立てて確定する（画面の経路と同じ順）。 */
function moveAggregate(
  root: DomainProject,
  aggregateId: string,
  dLon: number,
  dLat: number,
): { readonly after: DomainProject; readonly proposal: ReturnType<typeof proposalOf> } {
  const proposal = proposalOf(root, aggregateId, dLon, dLat);
  return { after: applyEditProposal(root, proposal, calendar), proposal };
}

function proposalOf(root: DomainProject, aggregateId: string, dLon: number, dLat: number) {
  const features = featuresAtT(root);
  const all: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, T, calendar);
    if (r.kind === 'present') all.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  const plan = planAggregateMove(fid(aggregateId), features);
  const moved = moveVertexSet(plan.movingVertexIds, createVertexStore(all), { dLon, dLat });
  const aggregate = features.find((f) => f.id === fid(aggregateId))!;
  return createEditProposal(aggregate.id, T, buildSnapshot({ feature: aggregate, vertices: moved }));
}

function coordinateIn(root: DomainProject, owner: string, year: number, vertex: string) {
  const h = root.histories.find((x) => x.featureId === fid(owner))!;
  const r = resolveAt(h.series, timePointYear(year), calendar);
  if (r.kind !== 'present') throw new Error('居ない');
  return getVertex(r.entry.anchor.snapshot.vertices, vid(vertex))?.coordinate;
}

function anchorYears(root: DomainProject, owner: string): number[] {
  return root.histories
    .find((x) => x.featureId === fid(owner))!
    .series.entries.map((e) => e.start.year);
}

/** 国（集約）の下に州 A・州 B が居て、どれも 1000 年と 1500 年に錨を持つ。隣は州 B と頂点 s を共有する。 */
function nestedProject(): DomainProject {
  const country = createAggregateFeature(fid('国'), ATTRS, COLOR);
  const a = leaf('州A', '国', ['a0', 'a1', 'ab']);
  const b = leaf('州B', '国', ['ab', 'b1', 's']);
  const neighbour = leaf('隣', undefined, ['s', 'n1', 'n2']);
  const aBodies = [body('a0', 0, 0), body('a1', 1, 0), body('ab', 1, 1)];
  const bBodies = [body('ab', 1, 1), body('b1', 2, 0), body('s', 2, 1)];
  const nBodies = [body('s', 2, 1), body('n1', 3, 0), body('n2', 3, 1)];
  return project([
    history('国', [
      { year: 1000, features: [country, a], vertices: aBodies },
      { year: 1500, features: [country, a], vertices: aBodies },
    ]),
    history('州B', [
      { year: 1000, features: [b], vertices: bBodies },
      { year: 1500, features: [b], vertices: bBodies },
    ]),
    history('隣', [{ year: 1000, features: [neighbour], vertices: nBodies }]),
  ]);
}

describe('集約地物を動かす確定', () => {
  it('下位領域が全部動き、外と共有する頂点は動かない', () => {
    const { after } = moveAggregate(nestedProject(), '国', 10, 5);
    expect(coordinateIn(after, '州A', 1000, 'a0')).toEqual(coord(10, 5));
    // 下位領域どうしの共有頂点は、引いている 2 つの系列の両方で動く。
    expect(coordinateIn(after, '州A', 1000, 'ab')).toEqual(coord(11, 6));
    expect(coordinateIn(after, '州B', 1000, 'ab')).toEqual(coord(11, 6));
    expect(coordinateIn(after, '州B', 1000, 'b1')).toEqual(coord(12, 5));
    // 外の面と共有している頂点は動かず、隣の系列は同じ値のまま。
    expect(coordinateIn(after, '州B', 1000, 's')).toEqual(coord(2, 1));
    expect(coordinateIn(after, '隣', 1000, 's')).toEqual(coord(2, 1));
    // 後条件: 同じ番号の体の食い違いが増えていない。
    expect(checkVertexCoordinateInvariant(after.histories).divergences).toEqual([]);
  });

  it('T に引いていない系列へ錨を増やさない: 押した年に錨があれば増えない', () => {
    const before = nestedProject();
    const { after } = moveAggregate(before, '国', 10, 5);
    for (const id of ['国', '州A']) expect(anchorYears(after, id)).toEqual(anchorYears(before, id));
    expect(anchorYears(after, '州B')).toEqual(anchorYears(before, '州B'));
    expect(after.histories.find((h) => h.featureId === fid('隣'))).toBe(
      before.histories.find((h) => h.featureId === fid('隣')),
    );
  });

  it('押した年に錨が無ければ下位領域にだけ錨ができ、集約地物の系列は変わらない', () => {
    const country = createAggregateFeature(fid('国'), ATTRS, COLOR);
    const before = project([
      history('国', [{ year: 900, features: [country], vertices: [] }]),
      history('州', [
        {
          year: 900,
          features: [leaf('州', '国', ['a', 'b', 'c'])],
          vertices: [body('a', 0, 0), body('b', 1, 0), body('c', 1, 1)],
        },
      ]),
    ]);
    const { after } = moveAggregate(before, '国', 1, 1);
    expect(after.histories.find((h) => h.featureId === fid('国'))).toBe(
      before.histories.find((h) => h.featureId === fid('国')),
    );
    expect(anchorYears(after, '州')).toEqual([900, 1000]);
    // 押した年より前の記録は動かない。
    expect(coordinateIn(after, '州', 950, 'a')).toEqual(coord(0, 0));
    expect(coordinateIn(after, '州', 1000, 'a')).toEqual(coord(1, 1));
  });

  it('後の年の錨へ、下位領域のぶんを全部引き継ぎ、その数を数える', () => {
    const before = nestedProject();
    const { after, proposal } = moveAggregate(before, '国', 10, 5);
    expect(coordinateIn(after, '州A', 1500, 'a0')).toEqual(coord(10, 5));
    expect(coordinateIn(after, '州B', 1500, 'b1')).toEqual(coord(12, 5));
    expect(coordinateIn(after, '州B', 1500, 's')).toEqual(coord(2, 1));
    expect(reportVertexCarryForward(before, proposal, calendar)).toEqual({
      anchorCount: 2,
      firstStart: timePointYear(1500),
    });
  });

  it('後の年に本当に動いた頂点は、その年の記録を壊さない', () => {
    const country = createAggregateFeature(fid('国'), ATTRS, COLOR);
    const a = leaf('州A', '国', ['a', 'b', 'c']);
    const before = project([
      history('国', [
        {
          year: 1000,
          features: [country, a],
          vertices: [body('a', 0, 0), body('b', 1, 0), body('c', 1, 1)],
        },
        {
          year: 1500,
          features: [country, a],
          vertices: [body('a', 0, -3), body('b', 1, 0), body('c', 1, 1)],
        },
      ]),
    ]);
    const { after } = moveAggregate(before, '国', 10, 5);
    expect(coordinateIn(after, '州A', 1500, 'a')).toEqual(coord(0, -3));
    expect(coordinateIn(after, '州A', 1500, 'b')).toEqual(coord(11, 5));
  });

  it('集約地物の錨にも隣の錨にも、引いていない頂点の体を置いていかない', () => {
    const { after } = moveAggregate(nestedProject(), '国', 10, 5);
    for (const h of after.histories) {
      for (const entry of h.series.entries) {
        const cited = new Set<VertexId>(entry.anchor.snapshot.features.flatMap(referencedVertexIds));
        for (const id of entry.anchor.snapshot.vertices.byId.keys()) {
          expect(cited.has(id), `${String(h.featureId)} の ${String(id)}`).toBe(true);
        }
      }
    }
  });

  it('確定のあとも読み込みの検査が同じ頂点の座標の食い違いを言わない', () => {
    const { after } = moveAggregate(nestedProject(), '国', 10, 5);
    const issues = checkConsistency(after, calendar).inconsistencies.filter(
      (i) => i.kind === INCONSISTENCY.VertexCoordinateDivergence,
    );
    expect(issues).toEqual([]);
  });
});

describe('後の年の引き継ぎは、同じ頂点の座標を履歴の間で食い違わせない（GPT 審査の指摘）', () => {
  const divergence = (root: DomainProject) =>
    checkConsistency(root, calendar).inconsistencies.filter(
      (i) => i.kind === INCONSISTENCY.VertexCoordinateDivergence,
    );
  const VS = [body('v', 5, 0), body('u', 5, 5)];
  const A_FULL = [body('a0', 0, 0), ...VS, body('a3', 0, 5)];
  const A_CUT = [body('a0', 0, 0), body('u', 5, 5), body('a3', 0, 5)];
  const B_BODIES = [...VS, body('b1', 10, 0), body('b2', 10, 5)];
  const aFull = (parent?: string) => leaf('A', parent, ['a0', 'v', 'u', 'a3']);
  const aCut = (parent?: string) => leaf('A', parent, ['a0', 'u', 'a3']);
  const bLeaf = (parent?: string) => leaf('B', parent, ['v', 'b1', 'b2', 'u']);
  const aHistory = (parent?: string) =>
    history('A', [
      { year: 1000, features: [aFull(parent)], vertices: A_FULL },
      { year: 1500, features: [aCut(parent)], vertices: A_CUT },
      { year: 2000, features: [aFull(parent)], vertices: A_FULL },
    ]);

  it('集約地物: A が 1500 年に外して 2000 年に引き直す頂点も、B と同じ座標になる', () => {
    const country = createAggregateFeature(fid('G'), ATTRS, COLOR);
    const before = project([
      history('G', [{ year: 1000, features: [country], vertices: [] }]),
      aHistory('G'),
      history('B', [{ year: 1000, features: [bLeaf('G')], vertices: B_BODIES }]),
    ]);
    expect(divergence(before)).toEqual([]);
    const { after, proposal } = moveAggregate(before, 'G', 0.5, 0.5);
    expect(divergence(after)).toEqual([]);
    expect(coordinateIn(after, 'A', 2000, 'v')).toEqual(coord(5.5, 0.5));
    expect(coordinateIn(after, 'B', 2000, 'v')).toEqual(coord(5.5, 0.5));
    // 頂点を外している 1500 年の錨へ体を持ち込まない。
    expect(coordinateIn(after, 'A', 1500, 'v')).toBeUndefined();
    // 状態行の材料も同じ歩き方を通る（A の 2 本の錨）。
    expect(reportVertexCarryForward(before, proposal, calendar).anchorCount).toBe(2);
  });

  it('普通の面の移動（B を動かす）でも同じ', () => {
    const before = project([
      aHistory(),
      history('B', [{ year: 1000, features: [bLeaf()], vertices: B_BODIES }]),
    ]);
    const moved = [body('v', 5, -1), body('b1', 10, -1), body('b2', 10, 4), body('u', 5, 4)];
    const after = applyEditProposal(
      before,
      createEditProposal(fid('B'), T, buildSnapshot({ feature: bLeaf(), vertices: moved })),
      calendar,
    );
    expect(divergence(after)).toEqual([]);
    expect(coordinateIn(after, 'A', 2000, 'v')).toEqual(coord(5, -1));
  });

  it('本当に動いた錨がある頂点は、全部の履歴がその年で止まる（ほかの履歴だけ先へ進まない）', () => {
    // A は 1200 年に v を動かし、1800 年に元の座標へ戻す。C は 1800 年から元の座標で現れる。
    const c = leaf('C', undefined, ['v', 'c1', 'c2']);
    const cBodies = [body('v', 5, 0), body('c1', 8, -3), body('c2', 8, -6)];
    const elsewhere = [body('a0', 0, 0), body('v', 4, -1), body('u', 5, 5), body('a3', 0, 5)];
    const before = project([
      history('A', [
        { year: 1000, features: [aFull()], vertices: A_FULL },
        { year: 1200, features: [aFull()], vertices: elsewhere },
        { year: 1800, features: [aFull()], vertices: A_FULL },
      ]),
      history('C', [{ year: 1800, features: [c], vertices: cBodies }]),
    ]);
    expect(divergence(before)).toEqual([]);
    const after = applyEditProposal(
      before,
      createEditProposal(fid('A'), T, buildSnapshot({ feature: aFull(), vertices: [body('v', 6, 1)] })),
      calendar,
    );
    expect(divergence(after)).toEqual([]);
    expect(coordinateIn(after, 'A', 1000, 'v')).toEqual(coord(6, 1));
    expect(coordinateIn(after, 'A', 1200, 'v')).toEqual(coord(4, -1));
    expect(coordinateIn(after, 'A', 1800, 'v')).toEqual(coord(5, 0));
    expect(coordinateIn(after, 'C', 1800, 'v')).toEqual(coord(5, 0));
  });
});

describe('隣への頂点の体の配り方', () => {
  it('地物 1 つの移動で、頂点を 1 つ共有するだけの隣へ、引いていない体を置いていかない', () => {
    const a = leaf('A', undefined, ['s', 'a1', 'a2']);
    const n = leaf('隣', undefined, ['s', 'n1', 'n2']);
    const before = project([
      history('A', [
        { year: 1000, features: [a], vertices: [body('s', 0, 0), body('a1', 1, 0), body('a2', 1, 1)] },
      ]),
      history('隣', [
        { year: 1000, features: [n], vertices: [body('s', 0, 0), body('n1', -1, 0), body('n2', -1, 1)] },
      ]),
    ]);
    const moved = [body('s', 5, 5), body('a1', 6, 5), body('a2', 6, 6)];
    const after = applyEditProposal(
      before,
      createEditProposal(fid('A'), T, buildSnapshot({ feature: a, vertices: moved })),
      calendar,
    );
    expect(coordinateIn(after, '隣', 1000, 's')).toEqual(coord(5, 5));
    expect(coordinateIn(after, '隣', 1000, 'a1')).toBeUndefined();
    expect(coordinateIn(after, '隣', 1000, 'a2')).toBeUndefined();
  });
});

describe('集約地物の移動と付け替え対応（頂点不変化を集約移動へ拡大）', () => {
  /** 提案の動く頂点に、旧番号→新番号の対応を載せ直す（地物の記録は旧番号のまま）。 */
  function withRenames(
    proposal: ReturnType<typeof proposalOf>,
    renames: ReadonlyMap<string, string>,
  ) {
    return createEditProposal(
      proposal.featureId,
      proposal.anchorTime,
      buildSnapshot({
        feature: proposal.snapshot.feature,
        vertices: proposal.snapshot.vertices.map((v) => {
          const to = renames.get(String(v.id));
          return to === undefined ? v : body(to, v.coordinate.lon, v.coordinate.lat);
        }),
        movedVertexRenames: new Map([...renames].map(([from, to]) => [vid(from), vid(to)])),
      }),
    );
  }

  function refsIn(root: DomainProject, owner: string, year: number) {
    const h = root.histories.find((x) => x.featureId === fid(owner))!;
    const r = resolveAt(h.series, timePointYear(year), calendar);
    if (r.kind !== 'present') throw new Error('居ない');
    return referencedVertexIds(r.entry.anchor.snapshot.features.find((f) => f.id === fid(owner))!);
  }

  it('動く頂点は新しい番号になり、下位領域どうしの共有相手も全部付け替わる。外と共有する頂点は番号を保つ', () => {
    const before = nestedProject();
    const proposal = proposalOf(before, '国', 10, 5);
    const renamed = withRenames(
      proposal,
      new Map([
        ['a0', 'a0-moved'],
        ['a1', 'a1-moved'],
        ['ab', 'ab-moved'],
        ['b1', 'b1-moved'],
      ]),
    );
    const after = applyEditProposal(before, renamed, calendar);
    // 編集年: 州 A も州 B も、新しい番号を引く。
    expect(refsIn(after, '州A', 1000)).toEqual([vid('a0-moved'), vid('a1-moved'), vid('ab-moved')]);
    expect(refsIn(after, '州B', 1000)).toEqual([vid('ab-moved'), vid('b1-moved'), vid('s')]);
    expect(coordinateIn(after, '州A', 1000, 'a0-moved')).toEqual(coord(10, 5));
    expect(coordinateIn(after, '州A', 1000, 'ab-moved')).toEqual(coord(11, 6));
    expect(coordinateIn(after, '州B', 1000, 'ab-moved')).toEqual(coord(11, 6));
    expect(coordinateIn(after, '州B', 1000, 'b1-moved')).toEqual(coord(12, 5));
    // 旧番号の体は編集年の写しに残らない。
    expect(coordinateIn(after, '州A', 1000, 'a0')).toBeUndefined();
    expect(coordinateIn(after, '州B', 1000, 'ab')).toBeUndefined();
    // 外の面と共有して動かない頂点は旧番号・旧座標のまま、隣の系列は同じ値のまま。
    expect(coordinateIn(after, '州B', 1000, 's')).toEqual(coord(2, 1));
    expect(after.histories.find((h) => h.featureId === fid('隣'))).toBe(
      before.histories.find((h) => h.featureId === fid('隣')),
    );
    // 付け替えごとに書き置きが残る（前の年でこの角へつないだ面が後追いできる）。
    expect(after.snapMarks).toEqual(
      ['a0', 'a1', 'ab', 'b1'].map((from) => ({
        at: T,
        from: vid(from),
        to: vid(`${from}-moved`),
        trackedBefore: null,
      })),
    );
    expect(checkVertexCoordinateInvariant(after.histories).divergences).toEqual([]);
  });

  it('後の錨へは付け替えが引き継がれ、予告の本数は付け替えなしと同じ', () => {
    const before = nestedProject();
    const proposal = proposalOf(before, '国', 10, 5);
    const renamed = withRenames(
      proposal,
      new Map([
        ['a0', 'a0-moved'],
        ['a1', 'a1-moved'],
        ['ab', 'ab-moved'],
        ['b1', 'b1-moved'],
      ]),
    );
    const after = applyEditProposal(before, renamed, calendar);
    expect(refsIn(after, '州A', 1500)).toEqual([vid('a0-moved'), vid('a1-moved'), vid('ab-moved')]);
    expect(refsIn(after, '州B', 1500)).toEqual([vid('ab-moved'), vid('b1-moved'), vid('s')]);
    expect(coordinateIn(after, '州A', 1500, 'a0-moved')).toEqual(coord(10, 5));
    expect(coordinateIn(after, '州B', 1500, 'b1-moved')).toEqual(coord(12, 5));
    expect(coordinateIn(after, '州B', 1500, 's')).toEqual(coord(2, 1));
    expect(checkVertexCoordinateInvariant(after.histories).divergences).toEqual([]);
    expect(reportVertexCarryForward(before, renamed, calendar)).toEqual(
      reportVertexCarryForward(before, proposal, calendar),
    );
  });

  it('後の年に本当に動いた頂点は、その年の記録を旧番号のまま壊さない', () => {
    const country = createAggregateFeature(fid('国'), ATTRS, COLOR);
    const a = leaf('州A', '国', ['a', 'b', 'c']);
    const before = project([
      history('国', [
        {
          year: 1000,
          features: [country, a],
          vertices: [body('a', 0, 0), body('b', 1, 0), body('c', 1, 1)],
        },
        {
          year: 1500,
          features: [country, a],
          vertices: [body('a', 0, -3), body('b', 1, 0), body('c', 1, 1)],
        },
      ]),
    ]);
    const renamed = withRenames(
      proposalOf(before, '国', 10, 5),
      new Map([
        ['a', 'a-moved'],
        ['b', 'b-moved'],
        ['c', 'c-moved'],
      ]),
    );
    const after = applyEditProposal(before, renamed, calendar);
    expect(refsIn(after, '州A', 1000)).toEqual([vid('a-moved'), vid('b-moved'), vid('c-moved')]);
    // 1500 年に本当に動く a は旧番号・記録の座標のまま、b・c は付け替えが引き継がれる。
    expect(refsIn(after, '州A', 1500)).toEqual([vid('a'), vid('b-moved'), vid('c-moved')]);
    expect(coordinateIn(after, '州A', 1500, 'a')).toEqual(coord(0, -3));
    expect(coordinateIn(after, '州A', 1500, 'b-moved')).toEqual(coord(11, 5));
    expect(checkVertexCoordinateInvariant(after.histories).divergences).toEqual([]);
  });

  it('使えない対応（新しい番号が編集年に既に別の点）は落として従来どおり同じ番号で動く', () => {
    const before = nestedProject();
    const proposal = proposalOf(before, '国', 10, 5);
    // n1 は隣の頂点で、編集年に別の点の体がある。
    const renamed = withRenames(proposal, new Map([['a0', 'n1']]));
    const after = applyEditProposal(before, renamed, calendar);
    expect(coordinateIn(after, '州A', 1000, 'a0')).toEqual(coord(10, 5));
    expect(coordinateIn(after, '隣', 1000, 'n1')).toEqual(coord(3, 0));
    expect(checkVertexCoordinateInvariant(after.histories).divergences).toEqual([]);
    expect(reportVertexCarryForward(before, renamed, calendar)).toEqual(
      reportVertexCarryForward(before, proposal, calendar),
    );
  });
});
