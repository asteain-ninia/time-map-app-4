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
import { createAnchorEntry } from '../domain/anchor-series';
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
  isDirectDomainLeaf,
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
import { createVertex, createVertexStore, type Vertex } from '../domain/vertex';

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

  // B152（所有者の判断待ち）: いまの動きを固定する。判断が出たら書き換える。子を途中の年で終わらせると、
  // 直轄領は子のぶんの穴を持ったまま残り、親の土地が減る（直す前は親が末端のままで、元の形が残っていた）。
  // 開き直しても検査は何も言わない（直す前は修復を聞かれ、既定の修復で元の形に戻った）。
  it('B152 のいまの動き: 1100 年に描いた子を 1200 年で終わらせると、1300 年の親は［直轄領］だけで 1600 → 1500。検査は何も言わない', () => {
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
