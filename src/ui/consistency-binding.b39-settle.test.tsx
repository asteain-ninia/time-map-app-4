// B39 — 面の中に下位領域を描いて確定したら、その場で上位領域を整える（2026-11-03 の所有者の裁定:
// 「直轄領を 1 つに保つ。2 つ目以降は既存の直轄領から削って作る」）。
//
// 追加の確定（`createLiveAddBinding`）だけを通して、確定した形を **読み込みと同じ検査**
// （`checkConsistency`）と保存 → 読み直しに掛ける。直す前は、確定しても上位領域が「形を持ったまま
// 子を持つ」末端のまま保存され、開き直すと修復を聞かれた。
//
// 存在期間は画面で描いたときと同じ［描いた年, 描いた年］にする。過去の検証が見落としたのは、
// 存在期間を広く取った面でしか当てていなかったため（docs/ui-redesign/審査/B39-手直し2-再検証Opus.md の 3-1）。
// 年をまたぐ 3 つの形（親と違う年に描く・さかのぼって描く・親の後ろの記録の先に描く）は、2 回目の
// 直しを戻させた形そのもの。
//
//   npx vitest run src/ui/consistency-binding.b39-settle.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry, resolveAt } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import {
  PROCESS_STATUS,
  createEditProposal,
  type ConflictsPendingResult,
  type ProcessResult,
} from '../domain/consistency/index';
import type { Command } from '../domain/command/command';
import {
  FEATURE_KIND,
  createAggregateFeature,
  createLeafFeature,
  createLineFeature,
  isDirectDomainLeaf,
  referencedVertexIds,
  type Feature,
  type LeafFeature,
} from '../domain/feature';
import { createGeoParams } from '../domain/geo/geo-params';
import { buildForest } from '../domain/hierarchy/forest';
import { resolveFeatureArea } from '../domain/hierarchy/resolve-shape';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import {
  applyRepair,
  checkConsistency,
  manifestToProject,
  repairOptionsFor,
  parseManifest,
  PARSE_OUTCOME,
  serialize,
  type FeatureHistory,
} from '../domain/persistence/index';
import { netLonLatArea } from '../domain/promotion/subtract-across-seam';
import { alignMultiPolygon } from '../domain/geo/index';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';

import { editFeatureInterval, endRunAt } from '../domain/affiliation/interval-edit';
import { createLiveAddBinding, type DomainRoot } from './consistency-binding';
import { featuresAt, verticesAt } from './live-lookup';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const Y = (y: number) => timePointYear(y);
const P = asFeatureId('P');

type Corner = readonly [lon: number, lat: number];
const box = (west: number, east: number, south: number, north: number): readonly Corner[] => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
];

interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

/** 画面で描いた面と同じ形（存在期間は［描いた年, 描いた年］）。 */
function face(id: string, corners: readonly Corner[], year: number, parent?: FeatureId): Face {
  const p = id.toLowerCase();
  const vertices = corners.map(([lon, lat], i) => createVertex(asVertexId(`${p}${String(i)}`), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, year, year),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    parent === undefined ? {} : { parentId: parent },
  );
  return { feature, vertices };
}

function history(owner: string, entries: ReadonlyArray<{ readonly year: number; readonly face: Face }>): FeatureHistory {
  return {
    featureId: asFeatureId(owner),
    series: {
      entries: entries.map((e) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}-${String(e.year)}`), {
            features: [e.face.feature],
            vertices: createVertexStore(e.face.vertices),
          }),
          Y(e.year),
        ),
      ),
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainRoot {
  return {
    histories,
    settings: {
      calendarId: 'gregorian',
      geo: createGeoParams(40000, 0.0034),
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

function access(root: DomainRoot) {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
  };
}

function proposalOf(added: Face, year: number) {
  return createEditProposal(added.feature.id, Y(year), {
    feature: added.feature,
    vertices: added.vertices,
    sharedCandidateIds: new Map<never, never>(),
  });
}

/** 板を出さずに確定する（出たら失敗）。 */
function add(root: DomainRoot, added: Face, year: number): { state: DomainRoot; command: Command<DomainRoot> } {
  const result = createLiveAddBinding(access(root)).startProcess(proposalOf(added, year));
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
  return { state: result.state, command: result.command };
}

function paused(result: ProcessResult<DomainRoot>): ConflictsPendingResult<DomainRoot> {
  if (result.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${result.status}`);
  return result;
}

const loadIssues = (root: DomainRoot): readonly string[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`);

/** 保存して読み直したものを読み込みの検査に掛ける。 */
function reloadIssues(root: DomainRoot): readonly string[] {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return loadIssues(manifestToProject(parsed.manifest));
}

function at(root: DomainRoot, year: number): readonly Feature[] {
  return featuresAt(root, Y(year));
}
function kindAt(root: DomainRoot, id: FeatureId, year: number): string | undefined {
  return at(root, year).find((f) => f.id === id)?.kind;
}
/** その年の上位領域 P の下に居る地物の名前（並びは問わない）。 */
function childrenOfAt(root: DomainRoot, parent: FeatureId, year: number): readonly string[] {
  return at(root, year)
    .filter((f) => f.parentId === parent)
    .map((f) => f.attributes.name)
    .sort();
}
/** 全部の年で、印のある分け残しの id。 */
function directDomainIds(root: DomainRoot): ReadonlySet<FeatureId> {
  const out = new Set<FeatureId>();
  for (const h of root.histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) if (isDirectDomainLeaf(f)) out.add(f.id);
    }
  }
  return out;
}
function areaAt(root: DomainRoot, id: FeatureId, year: number): number {
  const features = at(root, year);
  const r = resolveFeatureArea(buildForest(features), verticesAt(root, Y(year)), id);
  if (r.status !== 'ok') throw new Error(`形が解けない: ${String(id)}`);
  return netLonLatArea(alignMultiPolygon(r.area));
}

const PARENT_BOX = box(0, 40, 0, 40); // 1600
const C1_BOX = box(5, 15, 5, 15); // 100
const C2_BOX = box(25, 35, 5, 15); // 100

describe('B39 — 面の中に下位領域を描いて確定すると、その場で上位領域が整う', () => {
  it('同じ年に 1 人目 → 親は集約地物になり［子1, 親 直轄領］。2 人目は直轄領から削り［子1, 子2, 親 直轄領］のまま。検査も読み直しも何も言わない', () => {
    const root0 = project([history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }])]);
    expect(loadIssues(root0)).toEqual([]);

    const one = add(root0, face('C1', C1_BOX, 1000, P), 1000).state;
    expect(kindAt(one, P, 1000)).toBe(FEATURE_KIND.Aggregate);
    expect(childrenOfAt(one, P, 1000)).toEqual(['C1', 'P 直轄領'].sort());
    expect(loadIssues(one)).toEqual([]);
    expect(reloadIssues(one)).toEqual([]);
    expect(areaAt(one, P, 1000)).toBeCloseTo(1600, 6);

    const two = add(one, face('C2', C2_BOX, 1000, P), 1000).state;
    expect(childrenOfAt(two, P, 1000)).toEqual(['C1', 'C2', 'P 直轄領'].sort());
    expect(directDomainIds(two).size).toBe(1);
    // 直轄領の下に入れ子を作らない（「直轄領 直轄領」の鎖が無い）。
    expect(at(two, 1000).some((f) => f.attributes.name.includes('直轄領 直轄領'))).toBe(false);
    const dd = [...directDomainIds(two)][0]!;
    expect(areaAt(two, dd, 1000)).toBeCloseTo(1600 - 200, 6);
    expect(areaAt(two, P, 1000)).toBeCloseTo(1600, 6);
    expect(loadIssues(two)).toEqual([]);
    expect(reloadIssues(two)).toEqual([]);
  });

  it('取り消し 1 回で、足す前の状態に戻る', () => {
    const root0 = project([history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }])]);
    const one = add(root0, face('C1', C1_BOX, 1000, P), 1000);
    // 取り消す 1 回の中に後始末（親の集約化）も入っている（直す前は親が末端のままだった）。
    expect(kindAt(one.state, P, 1000)).toBe(FEATURE_KIND.Aggregate);
    const back = one.command.undo(one.state);
    expect(back.state).toBe(root0);
    expect(kindAt(back.state, P, 1000)).toBe(FEATURE_KIND.Leaf);
    const two = add(one.state, face('C2', C2_BOX, 1000, P), 1000);
    expect(two.command.undo(two.state).state).toBe(one.state);
  });

  it('親を描いた年と違う年に 1 人目（1000 年に親・1100 年に子）: 1050 年の親は末端のまま、1100 年から集約地物。検査は何も言わない（再検証 3-1）', () => {
    const root0 = project([history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }])]);
    const one = add(root0, face('C1', C1_BOX, 1100, P), 1100).state;
    expect(kindAt(one, P, 1050)).toBe(FEATURE_KIND.Leaf);
    expect(kindAt(one, P, 1100)).toBe(FEATURE_KIND.Aggregate);
    expect(childrenOfAt(one, P, 1100)).toEqual(['C1', 'P 直轄領'].sort());
    expect(loadIssues(one)).toEqual([]);
    expect(reloadIssues(one)).toEqual([]);
    const two = add(one, face('C2', C2_BOX, 1200, P), 1200).state;
    expect(childrenOfAt(two, P, 1150)).toEqual(['C1', 'P 直轄領'].sort());
    expect(childrenOfAt(two, P, 1200)).toEqual(['C1', 'C2', 'P 直轄領'].sort());
    expect(directDomainIds(two).size).toBe(1);
    expect(loadIssues(two)).toEqual([]);
    expect(reloadIssues(two)).toEqual([]);
  });

  it('さかのぼって描く（100 年に子1、そのあと 50 年に子2）: 50 年から［子2, 直轄領］、100 年から［子1, 子2, 直轄領］。誰も消えず、直轄領は 1 つ（再検証 3-2）', () => {
    const root0 = project([history('P', [{ year: 0, face: face('P', PARENT_BOX, 0) }])]);
    const one = add(root0, face('C1', C1_BOX, 100, P), 100).state;
    const two = add(one, face('C2', C2_BOX, 50, P), 50).state;
    expect(kindAt(two, P, 10)).toBe(FEATURE_KIND.Leaf);
    expect(childrenOfAt(two, P, 50)).toEqual(['C2', 'P 直轄領'].sort());
    expect(childrenOfAt(two, P, 100)).toEqual(['C1', 'C2', 'P 直轄領'].sort());
    expect(directDomainIds(two).size).toBe(1);
    const dd = [...directDomainIds(two)][0]!;
    expect(areaAt(two, dd, 50)).toBeCloseTo(1500, 6);
    expect(areaAt(two, dd, 100)).toBeCloseTo(1400, 6);
    expect(areaAt(two, P, 100)).toBeCloseTo(1600, 6);
    expect(loadIssues(two)).toEqual([]);
    expect(reloadIssues(two)).toEqual([]);
  });

  it('親の後ろの記録の先に描く（親が 0 年と 500 年に記録・100 年に子1・550 年に子2）: どの年も整い、検査は何も言わない（再検証 3-3）', () => {
    // 500 年に親は東の帯（x 40〜50）を足している。
    const root0 = project([
      history('P', [
        { year: 0, face: face('P', PARENT_BOX, 0) },
        { year: 500, face: face('P', box(0, 50, 0, 40), 0) },
      ]),
    ]);
    const one = add(root0, face('C1', C1_BOX, 100, P), 100).state;
    expect(kindAt(one, P, 300)).toBe(FEATURE_KIND.Aggregate);
    expect(kindAt(one, P, 600)).toBe(FEATURE_KIND.Aggregate);
    expect(areaAt(one, P, 300)).toBeCloseTo(1600, 6);
    expect(areaAt(one, P, 600)).toBeCloseTo(2000, 6);
    expect(loadIssues(one)).toEqual([]);
    const two = add(one, face('C2', C2_BOX, 550, P), 550).state;
    expect(childrenOfAt(two, P, 520)).toEqual(['C1', 'P 直轄領'].sort());
    expect(childrenOfAt(two, P, 600)).toEqual(['C1', 'C2', 'P 直轄領'].sort());
    expect(areaAt(two, P, 600)).toBeCloseTo(2000, 6);
    expect(directDomainIds(two).size).toBe(1);
    expect(loadIssues(two)).toEqual([]);
    expect(reloadIssues(two)).toEqual([]);
  });

  it('2 人目が直轄領の外（1 人目の中）にもかかる: 板に出るのは 2 人目 × 1 人目だけ。1 人目を残すと直轄領は 2 人目のぶんだけ削られ、親の面積は変わらない', () => {
    const root0 = project([history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }])]);
    const one = add(root0, face('C1', C1_BOX, 1000, P), 1000).state;
    const c2 = face('C2', box(10, 20, 5, 15), 1000, P); // 半分（50）が 1 人目に重なる。
    const proposal = proposalOf(c2, 1000);
    const binding = createLiveAddBinding(access(one));
    const first = paused(binding.startProcess(proposal));
    expect(first.conflicts).toHaveLength(1);
    const ids = [first.conflicts[0]!.a.featureId, first.conflicts[0]!.b.featureId].map(String).sort();
    expect(ids).toEqual(['C1', 'C2']);
    const result = binding.applyResolutionsFor(proposal)(
      first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: asFeatureId('C1'), adjustFeatureId: c2.feature.id })),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const two = result.state;
    const dd = [...directDomainIds(two)][0]!;
    expect(directDomainIds(two).size).toBe(1);
    expect(areaAt(two, dd, 1000)).toBeCloseTo(1600 - 100 - 50, 6);
    expect(areaAt(two, P, 1000)).toBeCloseTo(1600, 6);
    expect(loadIssues(two)).toEqual([]);
    expect(reloadIssues(two)).toEqual([]);
  });

  it('直轄領を覆い尽くす子: その年から直轄領が無くなり、親は［子1, 子2］', () => {
    const root0 = project([history('P', [{ year: 1000, face: face('P', box(0, 20, 0, 10), 1000) }])]);
    const one = add(root0, face('C1', box(0, 10, 0, 10), 1000, P), 1000).state;
    expect(childrenOfAt(one, P, 1000)).toEqual(['C1', 'P 直轄領'].sort());
    const two = add(one, face('C2', box(10, 20, 0, 10), 1100, P), 1100).state;
    expect(childrenOfAt(two, P, 1050)).toEqual(['C1', 'P 直轄領'].sort());
    expect(childrenOfAt(two, P, 1100)).toEqual(['C1', 'C2']);
    expect(loadIssues(two)).toEqual([]);
    expect(reloadIssues(two)).toEqual([]);
  });

  it('新しい面が直轄領に重ならない（親の外に描いた 2 人目）: 直轄領の錨は増えない（審査の 3(b)）', () => {
    const root0 = project([history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }])]);
    const one = add(root0, face('C1', C1_BOX, 1000, P), 1000).state;
    const dd = [...directDomainIds(one)][0]!;
    const ddBefore = one.histories.find((h) => h.featureId === dd)!;
    expect(ddBefore.series.entries.map((e) => e.start.year)).toEqual([1000]);
    // 1100 年に、親の外（重ならない所）へ上位領域を P にして描く。直轄領からは何も削れない。
    const two = add(one, face('C2', box(50, 60, 10, 20), 1100, P), 1100).state;
    const ddAfter = two.histories.find((h) => h.featureId === dd)!;
    // 直す前は、割っただけの中身の同じ錨が 1100 年に 1 本増えていた（[1000, 1100]）。
    expect(ddAfter.series.entries.map((e) => e.start.year)).toEqual([1000]);
    expect(ddAfter).toBe(ddBefore);
    expect(areaAt(two, dd, 1100)).toBeCloseTo(1500, 6);
    expect(loadIssues(two)).toEqual([]);
  });

  it('ごく小さい 2 人目（0.001×0.001 度）でも直轄領から削り、板は出ない（GPT の審査 2）', () => {
    const root0 = project([history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }])]);
    const one = add(root0, face('C1', C1_BOX, 1000, P), 1000).state;
    // 直す前は、面積の差が許容差の中に入って「重ならない」と見なされ、削らずに重なりの板が出た。
    const two = add(one, face('C2', box(30, 30.001, 30, 30.001), 1100, P), 1100).state;
    expect(childrenOfAt(two, P, 1100)).toEqual(['C1', 'C2', 'P 直轄領'].sort());
    const dd = [...directDomainIds(two)][0]!;
    expect(areaAt(two, dd, 1100)).toBeLessThan(1500);
    expect(areaAt(two, P, 1100)).toBeCloseTo(1600, 6);
    expect(loadIssues(two)).toEqual([]);
    expect(reloadIssues(two)).toEqual([]);
  });

  it('直轄領が後の年に別の上位領域へ移っている形: その直轄領は使い回さず、別の上位領域の下の記録を残す（GPT の審査 1）', () => {
    // 1000 年の親 P（0〜40）、1100〜1500 年に子 C1 と直轄領 D（簡単のため東半分 20〜40 を直轄領とする形）。
    // D は 1400 年に別の集約地物 Q の下へ移り、2000 年まで続く。P は 1500 年から離れた所（100〜140）の末端。
    const Q = asFeatureId('Q');
    const D = asFeatureId('D');
    const C1 = asFeatureId('C1');
    const pA = face('P', PARENT_BOX, 1000);
    const pB = face('P', box(100, 140, 0, 40), 1000);
    const c1 = face('C1', box(5, 15, 5, 15), 1100, P);
    const dShape = createShape([
      createTerritoryRing(asRingId('r-D'), ['d0', 'd1', 'd2', 'd3'].map((v) => asVertexId(v))),
    ]);
    const dVertices = box(20, 40, 0, 40).map(([lon, lat], i) => createVertex(asVertexId(`d${String(i)}`), { lon, lat }));
    const dUnder = (parent: FeatureId) =>
      createLeafFeature(D, createBasicAttributes('P 直轄領', 1100, 1100), COLOR, dShape, { parentId: parent, directDomain: true });
    const pAgg = (children: readonly FeatureId[]) =>
      createAggregateFeature(P, createBasicAttributes('P', 1000, 1000), COLOR, children);
    const qAgg = createAggregateFeature(Q, createBasicAttributes('Q', 1400, 1400), COLOR, [D]);
    const ent = (owner: string, year: number, features: readonly Feature[], vertices: readonly Vertex[], end?: number) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`a-${owner}-${String(year)}`), { features, vertices: createVertexStore(vertices) }),
        Y(year),
        end === undefined ? null : Y(end),
      );
    const root0 = project([
      {
        featureId: P,
        series: {
          entries: [
            ent('P', 1000, [pA.feature], pA.vertices, 1100),
            ent('P', 1100, [pAgg([C1, D])], [], 1400),
            ent('P', 1400, [pAgg([C1])], [], 1500),
            ent('P', 1500, [pB.feature], pB.vertices),
          ],
        },
      },
      { featureId: C1, series: { entries: [ent('C1', 1100, [c1.feature], c1.vertices, 1500)] } },
      {
        featureId: D,
        series: { entries: [ent('D', 1100, [dUnder(P)], dVertices, 1400), ent('D', 1400, [dUnder(Q)], dVertices, 2000)] },
      },
      { featureId: Q, series: { entries: [ent('Q', 1400, [qAgg], [], 2000)] } },
    ]);
    expect(loadIssues(root0)).toEqual([]);
    const dBefore = root0.histories.find((h) => h.featureId === D)!;
    const one = add(root0, face('C2', box(110, 120, 10, 20), 1600, P), 1600).state;
    // D の記録は触られない（直す前は 1600 年から P の直轄領として上書きされ、Q の下の 1600〜2000 年の記録が消えた）。
    expect(one.histories.find((h) => h.featureId === D)).toBe(dBefore);
    expect(at(one, 1700).find((f) => f.id === D)?.parentId).toBe(Q);
    expect(childrenOfAt(one, Q, 1700)).toEqual(['P 直轄領']);
    // P は 1600 年から別の id の直轄領を持つ。
    expect(kindAt(one, P, 1600)).toBe(FEATURE_KIND.Aggregate);
    expect(childrenOfAt(one, P, 1600)).toEqual(['C2', 'P 直轄領'].sort());
    expect(directDomainIds(one).size).toBe(2);
    expect(areaAt(one, P, 1600)).toBeCloseTo(1600, 6);
    expect(loadIssues(one)).toEqual([]);
    expect(reloadIssues(one)).toEqual([]);
  });

  it('上位領域を直轄領にして足しても（画面の候補には出ないが）、直轄領の上位領域の下へ付け替え、鎖を作らない', () => {
    const root0 = project([history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }])]);
    const one = add(root0, face('C1', C1_BOX, 1000, P), 1000).state;
    const dd = [...directDomainIds(one)][0]!;
    const two = add(one, face('C2', C2_BOX, 1000, dd), 1000).state;
    expect(at(two, 1000).find((f) => f.id === asFeatureId('C2'))?.parentId).toBe(P);
    expect(childrenOfAt(two, P, 1000)).toEqual(['C1', 'C2', 'P 直轄領'].sort());
    expect(directDomainIds(two).size).toBe(1);
    expect(loadIssues(two)).toEqual([]);
  });

  it('自分の系列を持たない（集約地物の錨に居候している）末端の中に描く: 実データの州の形。検査は何も言わない', () => {
    const G = asFeatureId('G');
    const p = face('P', PARENT_BOX, 0, G);
    const g = createAggregateFeature(G, createBasicAttributes('G', 0, 0), COLOR, [P]);
    const root0 = project([
      {
        featureId: G,
        series: {
          entries: [
            createAnchorEntry(
              createAnchor(asAnchorId('a-G-0'), { features: [g, p.feature], vertices: createVertexStore(p.vertices) }),
              Y(0),
            ),
          ],
        },
      },
    ]);
    expect(loadIssues(root0)).toEqual([]);
    const one = add(root0, face('C1', C1_BOX, 100, P), 100).state;
    expect(kindAt(one, P, 50)).toBe(FEATURE_KIND.Leaf);
    expect(childrenOfAt(one, P, 100)).toEqual(['C1', 'P 直轄領'].sort());
    expect(childrenOfAt(one, G, 100)).toEqual(['P']);
    expect(loadIssues(one)).toEqual([]);
    const two = add(one, face('C2', C2_BOX, 100, P), 100).state;
    expect(childrenOfAt(two, P, 100)).toEqual(['C1', 'C2', 'P 直轄領'].sort());
    expect(loadIssues(two)).toEqual([]);
    expect(reloadIssues(two)).toEqual([]);
  });

  it('同じ形を「足しただけ」で保存して読み込みの修復を勧められるまま当てた結果と、親と直轄領の面積が年ごとに同じ', () => {
    const root0 = project([
      history('P', [
        { year: 0, face: face('P', PARENT_BOX, 0) },
        { year: 500, face: face('P', box(0, 50, 0, 40), 0) },
      ]),
    ]);
    const c1 = face('C1', C1_BOX, 100, P);
    const settled = add(root0, c1, 100).state;
    // 後始末をしない形（直す前に保存されていた形）。
    const naive: DomainRoot = project([
      ...root0.histories,
      history('C1', [{ year: 100, face: c1 }]),
    ]);
    let repaired = naive;
    for (let round = 0; round < 3; round += 1) {
      for (const inc of checkConsistency(repaired, calendar).inconsistencies) {
        const first = repairOptionsFor(inc)[0];
        if (first !== undefined) repaired = applyRepair(repaired, inc, first.id, calendar);
      }
    }
    expect(loadIssues(repaired)).toEqual([]);
    const ddOf = (root: DomainRoot) => [...directDomainIds(root)][0]!;
    for (const year of [50, 100, 300, 500, 700]) {
      expect(areaAt(settled, P, year)).toBeCloseTo(areaAt(repaired, P, year), 6);
      if (year >= 100) expect(areaAt(settled, ddOf(settled), year)).toBeCloseTo(areaAt(repaired, ddOf(repaired), year), 6);
    }
  });

  it('終わりのある上位領域（1000〜1500 年）の中に 1100 年に描く: 1500 年からは最上位。検査は何も言わない', () => {
    const p = face('P', PARENT_BOX, 1000);
    const root0 = project([
      {
        featureId: P,
        series: {
          entries: [
            createAnchorEntry(
              createAnchor(asAnchorId('a-P-1000'), { features: [p.feature], vertices: createVertexStore(p.vertices) }),
              Y(1000),
              Y(1500),
            ),
          ],
        },
      },
    ]);
    expect(loadIssues(root0)).toEqual([]);
    const one = add(root0, face('C1', C1_BOX, 1100, P), 1100).state;
    expect(childrenOfAt(one, P, 1200)).toEqual(['C1', 'P 直轄領'].sort());
    expect(at(one, 1600).find((f) => f.id === asFeatureId('C1'))?.parentId).toBeUndefined();
    expect(at(one, 1600).some((f) => isDirectDomainLeaf(f))).toBe(false);
    expect(loadIssues(one)).toEqual([]);
    expect(reloadIssues(one)).toEqual([]);
  });

  // B152（所有者の裁定 2026-11-08 昼「穴が残ってもよいので直しを入れる」で受け入れた動き。`docs/現状.md`）:
  // 子を途中の年で終わらせると、直轄領は子のぶんの穴を持ったまま残り、親の土地が減る（直す前は親が末端の
  // ままで、元の形が残っていた）。開き直しても検査は何も言わない（直す前は修復を聞かれ、既定の修復で元の形に
  // 戻った）。この動きを変えるのは所有者が改めて決めたときだけなので、ここで固定する。
  it('B152 の裁定どおりの動き: 1100 年に描いた子を 1200 年で終わらせると、1300 年の親は［直轄領］だけで 1600 → 1500。検査は何も言わない', () => {
    const root0 = project([history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }])]);
    const one = add(root0, face('C1', C1_BOX, 1100, P), 1100).state;
    const c1 = one.histories.find((h) => h.featureId === asFeatureId('C1'))!;
    const ended = editFeatureInterval(
      one.histories,
      asFeatureId('C1'),
      (series) => endRunAt(series, asFeatureId('C1'), c1.series.entries[0]!.anchor.id, Y(1200), calendar),
      calendar,
    );
    if (!ended.ok) throw new Error('終わらせられない');
    const after: DomainRoot = { ...one, histories: ended.histories };
    expect(childrenOfAt(after, P, 1150)).toEqual(['C1', 'P 直轄領'].sort());
    expect(childrenOfAt(after, P, 1300)).toEqual(['P 直轄領']);
    expect(areaAt(after, P, 1150)).toBeCloseTo(1600, 6);
    expect(areaAt(after, P, 1300)).toBeCloseTo(1500, 6);
    expect(loadIssues(after)).toEqual([]);
    expect(reloadIssues(after)).toEqual([]);
  });
});

// --- 本体の変更との組み合わせ（2026-11-08 の取り込み） -------------------------------------------------
//
// 追加の確定は、吸着した頂点の吸着先が後の年に動くとき、その年で新しい面の錨を割る（B154。`applyAddProposal`）。
// B39 の後始末はその後に走るので、割れた錨ごとに親を整える。ここでは「親の面の中に、後の年に動く頂点へ吸着して
// 子を描く」4 つの形で、記録が食い違わない（読み込みの検査と保存 → 読み直しが空）・親の面積が年ごとに保たれる・
// 取り消し 1 回で元に戻る、を見る。
//
// 親の記録の形: 子の錨が動く年で割れると、親（末端）の錨もその年で割れ（読み込みの修復と同じ帳簿の割り方。
// どの年の姿も変えない）、直轄領も区間ごとに錨を持つ。1 本目と 3 本目で親と直轄領の錨の始まりを見る。

type IdCorner = readonly [id: string, lon: number, lat: number];

/** 頂点の id を指定して描く面（吸着した角は既存の頂点の id をそのまま持つ）。 */
function faceWithIds(id: string, corners: readonly IdCorner[], year: number, parent?: FeatureId): Face {
  const vertices = corners.map(([vid, lon, lat]) => createVertex(asVertexId(vid), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, year, year),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    parent === undefined ? {} : { parentId: parent },
  );
  return { feature, vertices };
}

/** 吸着した頂点（id → 吸着先の地物）を添えた追加の提案。 */
function snappedProposalOf(added: Face, year: number, shared: ReadonlyArray<readonly [string, string]>) {
  return createEditProposal(added.feature.id, Y(year), {
    feature: added.feature,
    vertices: added.vertices,
    sharedCandidateIds: new Map(shared.map(([v, f]) => [asVertexId(v), asFeatureId(f)] as const)),
  });
}

function addSnapped(root: DomainRoot, added: Face, year: number, shared: ReadonlyArray<readonly [string, string]>) {
  const result = createLiveAddBinding(access(root)).startProcess(snappedProposalOf(added, year, shared));
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
  return { state: result.state, command: result.command };
}

/** 地物の自分の系列の錨の始まりの年。 */
const startsOf = (root: DomainRoot, id: FeatureId): readonly number[] =>
  root.histories.find((h) => h.featureId === id)!.series.entries.map((e) => e.start.year);

/** その年にその地物が引いている頂点の id。 */
function citedAt(root: DomainRoot, id: FeatureId, year: number): readonly string[] {
  const h = root.histories.find((x) => x.featureId === id)!;
  const r = resolveAt(h.series, Y(year), calendar);
  if (r.kind !== 'present') return [];
  const f = r.entry.anchor.snapshot.features.find((x) => x.id === id)!;
  return referencedVertexIds(f).map(String);
}

const bodyAt = (root: DomainRoot, year: number, id: string) =>
  getVertex(verticesAt(root, Y(year)), asVertexId(id))?.coordinate;

describe('B39 — 本体の変更との組み合わせ: 吸着先が後の年に動く頂点へ吸着して、面の中に子を描く（B154 と同時）', () => {
  const C = asFeatureId('C');
  const L = asFeatureId('L');

  /** 親 P（1000 年）の中に線 L。L の端 l1 は 1100 年に (20,20) → (18,18) へ動く。 */
  function parentWithMovingLine(): DomainRoot {
    const line = (l1: readonly [number, number]) => ({
      feature: createLineFeature(L, createBasicAttributes('L', 1000, 1000), COLOR, [asVertexId('l0'), asVertexId('l1')]),
      vertices: [createVertex(asVertexId('l0'), { lon: 10, lat: 25 }), createVertex(asVertexId('l1'), { lon: l1[0], lat: l1[1] })],
    });
    const a = line([20, 20]);
    const b = line([18, 18]);
    return project([
      history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }]),
      {
        featureId: L,
        series: {
          entries: [
            createAnchorEntry(createAnchor(asAnchorId('a-L-1000'), { features: [a.feature], vertices: createVertexStore(a.vertices) }), Y(1000)),
            createAnchorEntry(createAnchor(asAnchorId('a-L-1100'), { features: [b.feature], vertices: createVertexStore(b.vertices) }), Y(1100)),
          ],
        },
      },
    ]);
  }

  it('1 人目を線の端へ吸着: 子の錨は動く年で割れ、親は両方の年で集約地物 ＋ 直轄領、面積は 1600 のまま。検査は何も言わず、取り消し 1 回で戻る', () => {
    const root0 = parentWithMovingLine();
    expect(loadIssues(root0)).toEqual([]);
    const c = faceWithIds('C', [['l1', 20, 20], ['c1', 30, 20], ['c2', 30, 30], ['c3', 20, 30]], 1000, P);
    const one = addSnapped(root0, c, 1000, [['l1', 'L']]);
    const s = one.state;
    // B154: 動く年で割れ、その年から先は自分の頂点。線の端は動いたまま。
    expect(startsOf(s, C)).toEqual([1000, 1100]);
    expect(citedAt(s, C, 1000)).toContain('l1');
    expect(citedAt(s, C, 1100)).not.toContain('l1');
    expect(bodyAt(s, 1100, 'l1')).toEqual({ lon: 18, lat: 18 });
    // B39: 両方の年で整い、親の面積は保たれる。直轄領は 1 つの id で、子の錨に合わせて区間ごとの錨を持つ。
    for (const year of [1000, 1100, 1200]) {
      expect(kindAt(s, P, year)).toBe(FEATURE_KIND.Aggregate);
      expect(childrenOfAt(s, P, year)).toEqual(['C', 'P 直轄領'].sort());
      expect(areaAt(s, P, year)).toBeCloseTo(1600, 6);
    }
    expect(directDomainIds(s).size).toBe(1);
    const dd = [...directDomainIds(s)][0]!;
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1500, 6);
    expect(startsOf(s, P)).toEqual([1000, 1100]);
    expect(startsOf(s, dd)).toEqual([1000, 1100]);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
    expect(one.command.undo(s).state).toBe(root0);
  });

  it('2 人目を線の端へ吸着（直轄領から削る側）: 直轄領は子の居る年の全部の錨で削られ、検査は何も言わず、取り消し 1 回で 1 人目の後に戻る', () => {
    const root0 = parentWithMovingLine();
    const one = add(root0, face('C1', C1_BOX, 1000, P), 1000).state;
    const c = faceWithIds('C', [['l1', 20, 20], ['c1', 30, 20], ['c2', 30, 30], ['c3', 20, 30]], 1000, P);
    const two = addSnapped(one, c, 1000, [['l1', 'L']]);
    const s = two.state;
    expect(startsOf(s, C)).toEqual([1000, 1100]);
    for (const year of [1000, 1100, 1200]) {
      expect(childrenOfAt(s, P, year)).toEqual(['C', 'C1', 'P 直轄領'].sort());
      expect(areaAt(s, P, year)).toBeCloseTo(1600, 6);
      expect(areaAt(s, [...directDomainIds(s)][0]!, year)).toBeCloseTo(1400, 6);
    }
    expect(directDomainIds(s).size).toBe(1);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
    expect(two.command.undo(s).state).toBe(one);
  });

  it('1 人目を親の角へ吸着し、親の角は後の年に動く（親の後ろの記録）: 子の錨は動く年で割れ、親は両方の年で元の形の面積を保つ', () => {
    // 親 P: 1000 年は 40×40。1100 年に南西の角 p0 を (0,0) → (-5,-5) へ動かす（面積 1800）。
    const p = (sw: readonly [number, number]) =>
      faceWithIds('P', [['p0', sw[0], sw[1]], ['p1', 40, 0], ['p2', 40, 40], ['p3', 0, 40]], 1000);
    const root0 = project([
      history('P', [
        { year: 1000, face: p([0, 0]) },
        { year: 1100, face: p([-5, -5]) },
      ]),
    ]);
    expect(loadIssues(root0)).toEqual([]);
    expect(areaAt(root0, P, 1100)).toBeCloseTo(1800, 6);
    // 子 C は親の南西の角 p0 を共有する。
    const c = faceWithIds('C', [['p0', 0, 0], ['c1', 10, 0], ['c2', 10, 10], ['c3', 0, 10]], 1000, P);
    const one = addSnapped(root0, c, 1000, [['p0', 'P']]);
    const s = one.state;
    expect(startsOf(s, C)).toEqual([1000, 1100]);
    expect(citedAt(s, C, 1000)).toContain('p0');
    expect(citedAt(s, C, 1100)).not.toContain('p0');
    expect(bodyAt(s, 1100, 'p0')).toEqual({ lon: -5, lat: -5 });
    expect(kindAt(s, P, 1000)).toBe(FEATURE_KIND.Aggregate);
    expect(kindAt(s, P, 1100)).toBe(FEATURE_KIND.Aggregate);
    expect(childrenOfAt(s, P, 1000)).toEqual(['C', 'P 直轄領'].sort());
    expect(childrenOfAt(s, P, 1100)).toEqual(['C', 'P 直轄領'].sort());
    expect(areaAt(s, P, 1000)).toBeCloseTo(1600, 6);
    expect(areaAt(s, P, 1100)).toBeCloseTo(1800, 6);
    expect(directDomainIds(s).size).toBe(1);
    // 親の錨は所有者が書いた 2 本のまま（子の割れる年と同じ年なので増えない）。
    expect(startsOf(s, P)).toEqual([1000, 1100]);
    expect(startsOf(s, [...directDomainIds(s)][0]!)).toEqual([1000, 1100]);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
    expect(one.command.undo(s).state).toBe(root0);
  });

  it('2 人目を 1 人目の角へ吸着し、1 人目の角は後の年に内側へ動く: 記録は食い違わない（親に残る穴は B152 の裁定どおり）', () => {
    const root0 = project([history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }])]);
    const c1 = face('C1', C1_BOX, 1000, P); // 角は c10 (5,5)、c11 (15,5)、c12 (15,15)、c13 (5,15)
    const one = add(root0, c1, 1000).state;
    // 1100 年に 1 人目の北東の角 c12 を (15,15) → (12,12) へ動かす（「頂点」の道具が作る記録の形）。
    const movedVertices = c1.vertices.map((v) => (v.id === asVertexId('c12') ? createVertex(v.id, { lon: 12, lat: 12 }) : v));
    const histories = one.histories.map((h) =>
      h.featureId !== asFeatureId('C1')
        ? h
        : {
            featureId: h.featureId,
            series: {
              entries: [
                ...h.series.entries,
                createAnchorEntry(
                  createAnchor(asAnchorId('a-C1-1100'), {
                    features: h.series.entries[0]!.anchor.snapshot.features,
                    vertices: createVertexStore(movedVertices),
                  }),
                  Y(1100),
                ),
              ],
            },
          },
    );
    const moved: DomainRoot = { ...one, histories };
    expect(loadIssues(moved)).toEqual([]);
    const c2 = faceWithIds('C', [['c12', 15, 15], ['d1', 25, 15], ['d2', 25, 25], ['d3', 15, 25]], 1000, P);
    const two = addSnapped(moved, c2, 1000, [['c12', 'C1']]);
    const s = two.state;
    expect(startsOf(s, C)).toEqual([1000, 1100]);
    expect(citedAt(s, C, 1100)).not.toContain('c12');
    expect(bodyAt(s, 1100, 'c12')).toEqual({ lon: 12, lat: 12 });
    expect(childrenOfAt(s, P, 1000)).toEqual(['C', 'C1', 'P 直轄領'].sort());
    expect(childrenOfAt(s, P, 1100)).toEqual(['C', 'C1', 'P 直轄領'].sort());
    expect(directDomainIds(s).size).toBe(1);
    const dd = [...directDomainIds(s)][0]!;
    expect(areaAt(s, dd, 1000)).toBeCloseTo(1400, 6);
    expect(areaAt(s, P, 1000)).toBeCloseTo(1600, 6);
    // 1100 年: 1 人目が縮んだ 30 は直轄領に戻らない（B152。所有者の裁定で受け入れた動き）。
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1400, 6);
    expect(areaAt(s, P, 1100)).toBeCloseTo(1570, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
    expect(two.command.undo(s).state).toBe(moved);
  });
});
