// B39 — 面の中に下位領域を描いて確定したら、その場で上位領域を整える（2026-11-03 の所有者の裁定:
// 「直轄領を 1 つに保つ。2 つ目以降は既存の直轄領から削って作る」）。
//
// 追加の確定（`createLiveAddBinding`）だけを通して、確定した形を **読み込みと同じ検査**
// （`checkConsistency`）と保存 → 読み直しに掛ける。直す前は、確定しても上位領域が「形を持ったまま
// 子を持つ」末端のまま保存され、開き直すと修復を聞かれた。
//
// 存在期間は画面で描いたときと同じ［描いた年, 描いた年］にする。過去の検証が見落としたのは、
// 存在期間を広く取った面でしか当てていなかったため。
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
  withLeafShape,
  type Feature,
  type LeafFeature,
} from '../domain/feature';
import { buildForest } from '../domain/hierarchy/forest';
import { resolveFeatureArea } from '../domain/hierarchy/resolve-shape';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import {
  applyRepair,
  checkConsistency,
  detectUnsharedSeamInconsistencies,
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

import { msgAffiliationCommitYearDirectDomain, msgAffiliationLaterDirectDomain } from '../domain/affiliation/messages';
import { editFeatureInterval } from '../domain/affiliation/interval-edit';
import { endRunAt } from '../domain/affiliation/series-intervals';
import { createLiveAddBinding, createLiveEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { featuresAt, verticesAt } from './live-lookup';
import { applyToEnd } from '../test-support/apply-to-end';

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
function face(id: string, corners: readonly Corner[], year: number, parent?: FeatureId, name: string = id): Face {
  const p = id.toLowerCase();
  const vertices = corners.map(([lon, lat], i) => createVertex(asVertexId(`${p}${String(i)}`), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, year, year),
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

/** 保存して読み直したもの。 */
function reopenedOf(root: DomainRoot): DomainRoot {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return manifestToProject(parsed.manifest);
}

/** 保存して読み直したものを読み込みの検査に掛ける。 */
function reloadIssues(root: DomainRoot): readonly string[] {
  return loadIssues(reopenedOf(root));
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
    const result = applyToEnd(binding, proposal)(
      first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: asFeatureId('C1'), adjustFeatureId: c2.feature.id })),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const two = result.state;
    const dd = [...directDomainIds(two)][0]!;
    expect(directDomainIds(two).size).toBe(1);
    expect(areaAt(two, dd, 1000)).toBeCloseTo(1600 - 100 - 50, 6);
    expect(areaAt(two, P, 1000)).toBeCloseTo(1600, 6);
    // 面積だけでなく、直轄領・1 人目・削った 2 人目が同じ座標の頂点を同じ id で引く（削った角 (15,5)・(15,15) は 1 人目の角。B198）。
    expect(unsharedUnder(two, P, 1000)).toEqual([]);
    // 直轄領に、削られる前の 2 人目の角 (10,5)・(10,15) が 1 人目の辺の途中に残らない（B324 の C-2）。
    expect(detectUnsharedSeamInconsistencies(two.histories, calendar)).toEqual([]);
    expect(loadIssues(two)).toEqual([]);
    expect(reloadIssues(two)).toEqual([]);
  });

  it('上位領域の形が解けない年から、重なりの解決で子が居なくなる: 残った年では上位領域を整える（B930）', () => {
    // 1200 年からの P は、別の場所の四角と、ほぼ一直線の細い輪を持つ。子が細い輪を横切ると、合わせた形を計算できない。
    const home = box(-170, -150, 0, 20);
    const sliver = face('S', [[-167.241, 10.5016364], [-164.5, 11], [-159, 12]], 1200);
    const moved = face('P', box(-100, -80, 0, 20), 1200);
    const withSliver: Face = {
      feature: withLeafShape(moved.feature, createShape([...moved.feature.shape.rings, ...sliver.feature.shape.rings])),
      vertices: [...moved.vertices, ...sliver.vertices],
    };
    const root0 = project([
      history('P', [{ year: 1000, face: face('P', home, 1000) }, { year: 1200, face: withSliver }]),
      history('E', [{ year: 1200, face: face('E', home, 1200) }]),
    ]);
    const c1 = face('C1', [[-164.071, 10], [-160, 5.6205], [-160, 14.754], [-164.071, 14.387]], 1000, P);
    const proposal = proposalOf(c1, 1000);
    const binding = createLiveAddBinding(access(root0));
    const first = paused(binding.startProcess(proposal));
    const result = applyToEnd(binding, proposal)(
      first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: asFeatureId('E'), adjustFeatureId: c1.feature.id })),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    expect(at(result.state, 1200).map((f) => String(f.id)).sort()).toEqual(['E', 'P']);
    expect(kindAt(result.state, P, 1000)).toBe(FEATURE_KIND.Aggregate);
    expect(childrenOfAt(result.state, P, 1000)).toEqual(['C1', 'P 直轄領'].sort());
    expect(areaAt(result.state, P, 1000)).toBeCloseTo(400, 6);
    expect(loadIssues(result.state)).toEqual([]);
    expect(reloadIssues(result.state)).toEqual([]);
    expect(result.command.undo(result.state).state).toBe(root0);
  });

  it('より新しい年の上位領域の形が解けないなら、追加を確定せず、その年と上位領域の名前を言う（原則 10）', () => {
    const sliver = face('S', [[-167.241, 10.5016364], [-164.5, 11], [-159, 12]], 1200);
    const moved = face('P', box(-100, -80, 0, 20), 1200);
    const withSliver: Face = {
      feature: withLeafShape(moved.feature, createShape([...moved.feature.shape.rings, ...sliver.feature.shape.rings])),
      vertices: [...moved.vertices, ...sliver.vertices],
    };
    const c1 = face('C1', [[-164.071, 10], [-160, 5.6205], [-160, 14.754], [-164.071, 14.387]], 1000, P);
    const root0 = project([
      history('P', [{ year: 1000, face: face('P', box(-170, -150, 0, 20), 1000) }, { year: 1200, face: withSliver }]),
    ]);
    const refused = createLiveAddBinding(access(root0)).startProcess(proposalOf(c1, 1000));
    if (refused.status !== PROCESS_STATUS.Rejected) throw new Error(refused.status);
    expect(refused.message).toBe(msgAffiliationLaterDirectDomain('1200年', 'P', '追加'));
    // 描いた年の形が解けないときは、年を言わない（画面に出ている年なので）。
    const now = createLiveAddBinding(access(project([history('P', [{ year: 1000, face: withSliver }])]))).startProcess(
      proposalOf(c1, 1000),
    );
    if (now.status !== PROCESS_STATUS.Rejected) throw new Error(now.status);
    expect(now.message).toBe(msgAffiliationCommitYearDirectDomain('P', '追加'));
  });

  it('年の間で改名した上位領域では、断る文の年に効いている名前を言う', () => {
    const sliver = face('S', [[-167.241, 10.5016364], [-164.5, 11], [-159, 12]], 1200);
    const moved = face('P', box(-100, -80, 0, 20), 1200, undefined, '新国');
    const withSliver: Face = {
      feature: withLeafShape(moved.feature, createShape([...moved.feature.shape.rings, ...sliver.feature.shape.rings])),
      vertices: [...moved.vertices, ...sliver.vertices],
    };
    const c1 = face('C1', [[-164.071, 10], [-160, 5.6205], [-160, 14.754], [-164.071, 14.387]], 1000, P);
    // 整っていない最初の年は 1000 年（旧国）、形を計算できない年は 1200 年（新国）。
    const root0 = project([
      history('P', [
        { year: 1000, face: face('P', box(-170, -150, 0, 20), 1000, undefined, '旧国') },
        { year: 1100, face: face('P', box(-170, -150, 0, 20), 1100, undefined, '次国') },
        { year: 1200, face: withSliver },
        { year: 1300, face: face('P', box(-170, -150, 0, 20), 1300, undefined, '末国') },
      ]),
    ]);
    const refused = createLiveAddBinding(access(root0)).startProcess(proposalOf(c1, 1000));
    if (refused.status !== PROCESS_STATUS.Rejected) throw new Error(refused.status);
    expect(refused.message).toBe(msgAffiliationLaterDirectDomain('1200年', '新国', '追加'));
  });

  it('上位領域が前から形を持ったまま下位領域を持つ記録（修復で「そのまま残す」を選んだファイル）には、いままでどおり足せる', () => {
    const sliver = face('S', [[-167.241, 10.5016364], [-164.5, 11], [-159, 12]], 1000);
    const home = face('P', box(-100, -80, 0, 20), 1000);
    const parent: Face = {
      feature: withLeafShape(home.feature, createShape([...home.feature.shape.rings, ...sliver.feature.shape.rings])),
      vertices: [...home.vertices, ...sliver.vertices],
    };
    const c1 = face('C1', [[-164.071, 10], [-160, 5.6205], [-160, 14.754], [-164.071, 14.387]], 1000, P);
    const kept = project([history('P', [{ year: 1000, face: parent }]), history('C1', [{ year: 1000, face: c1 }])]);
    expect(kindAt(kept, P, 1000)).toBe(FEATURE_KIND.Leaf);
    const c2 = face('C2', box(50, 60, 0, 10), 1000, P);
    const { state } = add(kept, c2, 1000);
    expect(childrenOfAt(state, P, 1000)).toEqual(['C1', 'C2']);
  });

  it('直轄領を覆い尽くす子: その年から直轄領が無くなり、親は［子1, 子2］', () => {
    const root0 = project([history('P', [{ year: 1000, face: face('P', box(0, 20, 0, 10), 1000) }])]);
    const one = add(root0, face('C1', box(0, 10, 0, 10), 1000, P), 1000).state;
    expect(childrenOfAt(one, P, 1000)).toEqual(['C1', 'P 直轄領'].sort());
    // 2 人目は 1 人目の東の辺の 2 頂点 c11・c12 へ吸着して描く（境を共有頂点でつなぐ）。
    const c2 = faceWithIds('C2', [['c11', 10, 0], ['c21', 20, 0], ['c22', 20, 10], ['c12', 10, 10]], 1100, P);
    const two = addSnapped(one, c2, 1100, [['c11', 'C1'], ['c12', 'C1']]).state;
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
    const pAgg = () =>
      createAggregateFeature(P, createBasicAttributes('P', 1000, 1000), COLOR);
    const qAgg = createAggregateFeature(Q, createBasicAttributes('Q', 1400, 1400), COLOR);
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
            ent('P', 1100, [pAgg()], [], 1400),
            ent('P', 1400, [pAgg()], [], 1500),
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

  it('上位領域の下に居る末端の中に描く（上位領域も末端も自分の歴史の錨を持つ。開いた後の実データの州の形）。検査は何も言わない', () => {
    const G = asFeatureId('G');
    const p = face('P', PARENT_BOX, 0, G);
    const g = createAggregateFeature(G, createBasicAttributes('G', 0, 0), COLOR);
    const root0 = project([
      {
        featureId: G,
        series: { entries: [createAnchorEntry(createAnchor(asAnchorId('a-G-0'), { features: [g], vertices: createVertexStore([]) }), Y(0))] },
      },
      {
        featureId: P,
        series: {
          entries: [
            createAnchorEntry(createAnchor(asAnchorId('a-P-0'), { features: [p.feature], vertices: createVertexStore(p.vertices) }), Y(0)),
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
    expect(loadIssues(reopenedOf(two))).toEqual([]);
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

  it('終わりのある上位領域（1000〜1500 年）の中に 1100 年に描く: 1500 年からは最上位と読む（所属は P のまま、錨は増えない。B191）。検査は何も言わない', () => {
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
    const c1At1600 = at(one, 1600).find((f) => f.id === asFeatureId('C1'));
    expect(c1At1600?.parentId).toBe(P);
    expect(at(one, 1600).some((f) => f.id === P)).toBe(false);
    expect(one.histories.find((h) => h.featureId === asFeatureId('C1'))?.series.entries.map((e) => e.start.year)).toEqual([1100]);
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
// 吸着した頂点は、吸着先が後の年に動けば **その年から一緒に動く**（所有者の裁定 2026-11-08。`applyAddProposal` の
// `followReusedVertices`。B154）: 子はその年からも吸着先の id を引き続け、動いた先の座標で持つ。子の錨は動く年で
// 割れる。B39 の後始末はその後に走るので、割れた錨ごとに親を整える。
//   - 1 人目（集約化 `materializeDirectDomainOverTime`）: 子を持つ錨の始まりごとに親（末端）の錨を割り、その年の
//     親の形から子を引いて直轄領を作るので、動いた年の子の形がそのまま効く。
//   - 2 人目以降（直轄領から削る `carveDirectDomains`）: 直轄領を子の居る年の境目だけで割っていたので、動いた年も
//     描いた年の形で削られたままになり、広がったぶんが直轄領と重なって板が出た（取り込みの直後に赤）。子の形が
//     変わる年でも割るようにした。
// ここでは「親の面の中に、後の年に動く頂点へ吸着して子を描く」いくつかの形で、子が後の年も吸着先の頂点を動いた先の
// 座標で共有する・親はどの年も集約地物 ＋ 直轄領・直轄領 ＋ 子の面積の和が親の面積（重なりも隙間も無い）・
// 読み込みの検査と保存 → 読み直しが空・取り消し 1 回で元に戻る、を見る。
//
// 親の記録の形: 子の錨が動く年で割れると、親（末端）の錨もその年で割れ（読み込みの修復と同じ帳簿の割り方。
// どの年の姿も変えない。`docs/現状.md` の B190）、直轄領も区間ごとに錨を持つ。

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
  if (result.status !== PROCESS_STATUS.Committed) {
    const why = result.status === PROCESS_STATUS.Rejected ? ` ${result.kind} ${result.message}` : '';
    throw new Error(`確定しない: ${result.status}${why}`);
  }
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

/** その年に `a` と `b` が同じ座標で別の id を引いている頂点（共有が切れている所）。 */
function unsharedCoincident(root: DomainRoot, a: FeatureId, b: FeatureId, year: number): readonly string[] {
  const store = verticesAt(root, Y(year));
  const bodies = (id: FeatureId) =>
    citedAt(root, id, year).map((vid) => getVertex(store, asVertexId(vid))!);
  const out: string[] = [];
  for (const va of bodies(a)) {
    for (const vb of bodies(b)) {
      if (va.id !== vb.id && va.coordinate.lon === vb.coordinate.lon && va.coordinate.lat === vb.coordinate.lat) {
        out.push(`${String(va.id)}/${String(vb.id)}@${String(va.coordinate.lon)},${String(va.coordinate.lat)}`);
      }
    }
  }
  return out;
}

/** その年に `id` が座標 (lon, lat) で引く頂点の id（引かなければ undefined）。 */
function idAtCoord(root: DomainRoot, id: FeatureId, year: number, lon: number, lat: number): string | undefined {
  const store = verticesAt(root, Y(year));
  return citedAt(root, id, year).find((vid) => {
    const c = getVertex(store, asVertexId(vid))?.coordinate;
    return c !== undefined && c.lon === lon && c.lat === lat;
  });
}

/** その年に上位領域 `parent` の下に居る地物（直轄領を含む）のどの 2 つの間でも、共有が切れている所。 */
function unsharedUnder(root: DomainRoot, parent: FeatureId, year: number): readonly string[] {
  const ids = at(root, year)
    .filter((f) => f.parentId === parent)
    .map((f) => f.id)
    .sort((a, b) => String(a).localeCompare(String(b)));
  const out: string[] = [];
  ids.forEach((a, i) => {
    for (const b of ids.slice(i + 1)) out.push(...unsharedCoincident(root, a, b, year));
  });
  return out;
}

const bodyAt = (root: DomainRoot, year: number, id: string) =>
  getVertex(verticesAt(root, Y(year)), asVertexId(id))?.coordinate;

/** その年の上位領域の下に居る地物（直轄領を含む）の面積の和。親の面積と同じなら、重なりも隙間も無い。 */
function childrenAreaSumAt(root: DomainRoot, parent: FeatureId, year: number): number {
  return at(root, year)
    .filter((f) => f.parentId === parent)
    .reduce((sum, f) => sum + areaAt(root, f.id, year), 0);
}

describe('B39 — 本体の変更との組み合わせ: 吸着先が後の年に動く頂点へ吸着して、面の中に子を描く（B154 と同時）', () => {
  const C = asFeatureId('C');
  it('2 人目が親の外へはみ出し、外の角だけを後の年に動く外の面の角へ吸着: 直轄領から削る形は 1000 年も 1100 年も同じなので、直轄領の錨は 1000 年の 1 本のまま（B208）', () => {
    // 面 M は親の外の三角。西の角 m1 は 1100 年に (50,15) → (52,15) へ動く（どちらも親の東の辺 lon=40 の外）。
    const M = asFeatureId('M');
    const faceM = (lon: number) =>
      faceWithIds('M', [['m1', lon, 15], ['m0', 60, 10], ['m2', 60, 20]], 1000);
    const mHistory: FeatureHistory = {
      featureId: M,
      series: {
        entries: [
          [1000, 50],
          [1100, 52],
        ].map(([year, lon]) => {
          const piece = faceM(lon!);
          return createAnchorEntry(
            createAnchor(asAnchorId(`a-M-${String(year)}`), { features: [piece.feature], vertices: createVertexStore(piece.vertices) }),
            Y(year!),
          );
        }),
      },
    };
    const root0 = project([history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }]), mHistory]);
    const one = add(root0, face('C1', C1_BOX, 1000, P), 1000).state;
    const dd = [...directDomainIds(one)][0]!;
    expect(startsOf(one, dd)).toEqual([1000]);
    // 2 人目 C は親の東の辺をまたぐ (35..45)×(10..20) に、外の角 m1 を足した五角形。親の中の部分 (35..40)×(10..20) は
    // どの年も同じで、変わるのは親の外の角だけ。
    const c = faceWithIds('C', [['c0', 35, 10], ['c1', 45, 10], ['m1', 50, 15], ['c2', 45, 20], ['c3', 35, 20]], 1000, P);
    const two = addSnapped(one, c, 1000, [['m1', 'M']]);
    const s = two.state;
    // 2 人目は吸着先と一緒に動く（1100 年で割れる）。
    expect(startsOf(s, C)).toEqual([1000, 1100]);
    expect(bodyAt(s, 1100, 'm1')).toEqual({ lon: 52, lat: 15 });
    // 直轄領から削る形は変わらない（1600 − 100 − 50）。錨を増やさない。
    expect(areaAt(s, dd, 1000)).toBeCloseTo(1450, 6);
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1450, 6);
    expect(startsOf(s, dd)).toEqual([1000]);
    expect(startsOf(s, P)).toEqual([1000]);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
    // 直轄領を削って新しく振った交点 (40,10)・(40,20) は、2 人目の辺にも入る（B324 の C-1。検出はデータ整合性チェックに
    // まだつないでいないので、直接呼ぶ）。
    expect(detectUnsharedSeamInconsistencies(s.histories, calendar)).toEqual([]);
    expect(two.command.undo(s).state).toBe(one);
  });

  it('1 人目を親の角へ吸着し、親の角は後の年に動く（親の後ろの記録）: 子は 1100 年からも親の角を動いた先で共有し、親は両方の年で元の形の面積（1600・1800）を保つ', () => {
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
    // 子 C は親の南西の角 p0 を共有する 10×10。1100 年には (-5,-5)(10,0)(10,10)(0,10) の 150 になり、親の中に収まる。
    const c = faceWithIds('C', [['p0', 0, 0], ['c1', 10, 0], ['c2', 10, 10], ['c3', 0, 10]], 1000, P);
    const one = addSnapped(root0, c, 1000, [['p0', 'P']]);
    const s = one.state;
    expect(startsOf(s, C)).toEqual([1000, 1100]);
    expect(citedAt(s, C, 1000)).toContain('p0');
    expect(citedAt(s, C, 1100)).toContain('p0');
    expect(bodyAt(s, 1100, 'p0')).toEqual({ lon: -5, lat: -5 });
    expect(areaAt(s, C, 1000)).toBeCloseTo(100, 6);
    expect(areaAt(s, C, 1100)).toBeCloseTo(150, 6);
    expect(directDomainIds(s).size).toBe(1);
    const dd = [...directDomainIds(s)][0]!;
    for (const [year, parentArea] of [
      [1000, 1600],
      [1100, 1800],
      [1200, 1800],
    ] as const) {
      expect(kindAt(s, P, year)).toBe(FEATURE_KIND.Aggregate);
      expect(childrenOfAt(s, P, year)).toEqual(['C', 'P 直轄領'].sort());
      expect(areaAt(s, P, year)).toBeCloseTo(parentArea, 6);
      expect(childrenAreaSumAt(s, P, year)).toBeCloseTo(parentArea, 6);
    }
    expect(areaAt(s, dd, 1000)).toBeCloseTo(1500, 6);
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1800 - 150, 6);
    // 親の錨は所有者が書いた 2 本のまま（子の割れる年と同じ年なので増えない）。
    expect(startsOf(s, P)).toEqual([1000, 1100]);
    expect(startsOf(s, dd)).toEqual([1000, 1100]);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
    expect(one.command.undo(s).state).toBe(root0);
  });

  it('2 人目を 1 人目の角へ吸着し、1 人目の角は後の年に内側へ動く: 直轄領は 1 人目の角を共有して一緒に広がり（穴は残らない。B192）、2 人目はその年から一緒に広がって直轄領から削られる。記録は食い違わない', () => {
    const root0 = project([history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }])]);
    const c1 = face('C1', C1_BOX, 1000, P); // 角は c10 (5,5)、c11 (15,5)、c12 (15,15)、c13 (5,15)
    const one = add(root0, c1, 1000).state;
    // 1100 年に 1 人目の北東の角 c12 を (15,15) → (12,12) へ「頂点」の道具で動かす（本物の確定）。1 人目は 100 → 70。
    // 直轄領の穴の角も c12 そのもの（B192 で共有）なので、直轄領も 1100 年で割れて一緒に広がる（1500 → 1530）。
    // 親は 1600 のまま（B152 の「縮めると穴が残る」は、境の頂点を共有する形では起きない）。
    const moveResult = createLiveEditBinding(access(one), UI_COMMAND_LABEL.VertexMove).startProcess(
      createEditProposal(asFeatureId('C1'), Y(1100), {
        feature: c1.feature,
        vertices: [createVertex(asVertexId('c12'), { lon: 12, lat: 12 })],
      }),
    );
    if (moveResult.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${moveResult.status}`);
    const moved: DomainRoot = moveResult.state;
    expect(loadIssues(moved)).toEqual([]);
    expect(reloadIssues(moved)).toEqual([]);
    {
      const dd1 = [...directDomainIds(moved)][0]!;
      expect(citedAt(moved, dd1, 1000)).toContain('c12');
      expect(startsOf(moved, dd1)).toEqual([1000, 1100]);
      expect(areaAt(moved, dd1, 1100)).toBeCloseTo(1530, 6);
      expect(areaAt(moved, asFeatureId('C1'), 1100)).toBeCloseTo(70, 6);
      expect(areaAt(moved, P, 1100)).toBeCloseTo(1600, 6);
      expect(childrenAreaSumAt(moved, P, 1100)).toBeCloseTo(1600, 6);
    }
    // 2 人目 C は c12 を南西の角にする 10×10。1100 年には (12,12)(25,15)(25,25)(15,25) の 130 になる。直轄領は 1100 年には
    // 1 人目の縮んだ形で空いているので、広がった 30 は全部直轄領から削られる（穴に入るぶんは無い）。
    const c2 = faceWithIds('C', [['c12', 15, 15], ['d1', 25, 15], ['d2', 25, 25], ['d3', 15, 25]], 1000, P);
    const two = addSnapped(moved, c2, 1000, [['c12', 'C1']]);
    const s = two.state;
    expect(startsOf(s, C)).toEqual([1000, 1100]);
    expect(citedAt(s, C, 1100)).toContain('c12');
    expect(bodyAt(s, 1100, 'c12')).toEqual({ lon: 12, lat: 12 });
    expect(areaAt(s, C, 1100)).toBeCloseTo(130, 6);
    expect(areaAt(s, asFeatureId('C1'), 1100)).toBeCloseTo(70, 6);
    expect(childrenOfAt(s, P, 1000)).toEqual(['C', 'C1', 'P 直轄領'].sort());
    expect(childrenOfAt(s, P, 1100)).toEqual(['C', 'C1', 'P 直轄領'].sort());
    expect(directDomainIds(s).size).toBe(1);
    const dd = [...directDomainIds(s)][0]!;
    expect(startsOf(s, dd)).toEqual([1000, 1100]);
    expect(areaAt(s, dd, 1000)).toBeCloseTo(1400, 6);
    expect(areaAt(s, P, 1000)).toBeCloseTo(1600, 6);
    expect(childrenAreaSumAt(s, P, 1000)).toBeCloseTo(1600, 6);
    // 1100 年: 直轄領 1530 から 2 人目の 130 が削られて 1400。親は 1600 のまま。直轄領 ＋ 子 ＝ 親（重なりも穴も無い）。
    expect(areaAt(s, dd, 1100)).toBeCloseTo(1400, 6);
    expect(areaAt(s, P, 1100)).toBeCloseTo(1600, 6);
    expect(childrenAreaSumAt(s, P, 1100)).toBeCloseTo(1600, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
    expect(two.command.undo(s).state).toBe(moved);
  });

  // --- 吸着先が後の年に別の頂点へ吸着し直される（B205・B208） ---------------------------------------------
  //
  // 親 P の東の外に面 G（40〜50 × 25〜35 の四角。南西の角 g は P の東の辺の上 (40,25)）と、G の南西に角 1 点で
  // 接する細い三角の面 H（角 h は g と同じ座標の別の頂点）。1100 年に「頂点」の道具で G の g を H の h へ吸着し直す
  // （本物の確定。吸着したことの記録が残る。B213）。子 C は P の東の辺に沿う 10×10（30〜40 × 15〜25）で、北東の
  // 角を g へ吸着して描く。G は P の下に居ないので、C を描く前の直轄領は g を引かない（直轄領を割るのは、C を足す
  // 確定の後始末だけ）。
  //   - B205: 1 人目の C を吸着し直しの後で足す。C は 1100 年から h を引き、C の形から作る直轄領も 1100 年で割れて
  //     h を引く（座標は変わらず id だけが変わる年でも割る）。
  //   - B208: 2 人目の C を同じように足す。直轄領から削った結果の id が g → h へ変わる 1100 年で、直轄領は割れて h を
  //     引く（削った結果の id も見る）。
  //   - 年の順（C を描いてから吸着し直す）と、C を最後に足す形が同じ記録になる（技術方針 §6.13 の範囲）。
  describe('吸着先が後の年に別の頂点へ吸着し直される（B205・B208。面情報どうし）', () => {
    const G = asFeatureId('G');
    const gFace = () => faceWithIds('G', [['g', 40, 25], ['g1', 50, 25], ['g2', 50, 35], ['g3', 40, 35]], 1000);
    const hFace = () => faceWithIds('H', [['h', 40, 25], ['h1', 50, 22], ['h2', 50, 24]], 1000);
    const child = () => faceWithIds('C', [['c0', 30, 15], ['c1', 40, 15], ['g', 40, 25], ['c3', 30, 25]], 1000, P);
    const base = (): DomainRoot =>
      project([
        history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }]),
        history('G', [{ year: 1000, face: gFace() }]),
        history('H', [{ year: 1000, face: hFace() }]),
      ]);

    /** 「頂点」の道具で 1100 年に G の g を H の h へ吸着し直す確定（離した所は h と同じ座標）。 */
    function reSnapAt1100(root: DomainRoot): DomainRoot {
      const result = createLiveEditBinding(access(root), UI_COMMAND_LABEL.VertexMove).startProcess(
        createEditProposal(G, Y(1100), {
          feature: gFace().feature,
          vertices: [createVertex(asVertexId('g'), { lon: 40, lat: 25 })],
          sharePair: { dragged: asVertexId('g'), target: asVertexId('h') },
        }),
      );
      if (result.status !== PROCESS_STATUS.Committed) throw new Error(`吸着し直しが確定しない: ${result.status}`);
      return result.state;
    }

    /** 吸着し直しの確定は G だけを 1100 年から h へ付け替え、記録を 1 つ残す（P の下の地物には触らない）。 */
    function resnappedBase(): DomainRoot {
      const root = reSnapAt1100(base());
      expect(citedAt(root, G, 1000)).toContain('g');
      expect(citedAt(root, G, 1100)).toContain('h');
      expect(root.snapMarks).toEqual([{ at: Y(1100), from: asVertexId('g'), to: asVertexId('h') }]);
      expect(loadIssues(root)).toEqual([]);
      return root;
    }

    /** 年ごとの、C・直轄領・G が引く頂点と面積、錨の始まりの年。2 つの順番で比べる。 */
    function recordOf(root: DomainRoot) {
      const dd = [...directDomainIds(root)][0]!;
      return [1000, 1100, 1200].map((year) => ({
        year,
        parts: [C, dd, G].map((id) => ({
          who: id === dd ? '直轄領' : String(id),
          cited: [...citedAt(root, id, year)].sort(),
          area: Number(areaAt(root, id, year).toFixed(6)),
        })),
        starts: { C: startsOf(root, C), dd: startsOf(root, dd), P: startsOf(root, P) },
      }));
    }

    it('1 人目を吸着し直しの後で足す: C は 1100 年から h を引き、C の形から作る直轄領も 1100 年で割れて h を引く（B205）', () => {
      const s = addSnapped(resnappedBase(), child(), 1000, [['g', 'G']]).state;
      expect(startsOf(s, C)).toEqual([1000, 1100]);
      expect(citedAt(s, C, 1000)).toContain('g');
      expect(citedAt(s, C, 1100)).toContain('h');
      expect(citedAt(s, C, 1100)).not.toContain('g');
      expect(directDomainIds(s).size).toBe(1);
      const dd = [...directDomainIds(s)][0]!;
      expect(areaAt(s, dd, 1000)).toBeCloseTo(1500, 6);
      expect(areaAt(s, dd, 1100)).toBeCloseTo(1500, 6);
      expect(startsOf(s, dd)).toEqual([1000, 1100]);
      expect(citedAt(s, dd, 1000)).toContain('g');
      expect(citedAt(s, dd, 1100)).toContain('h');
      expect(citedAt(s, dd, 1100)).not.toContain('g');
      for (const year of [1000, 1100, 1200]) expect(unsharedUnder(s, P, year)).toEqual([]);
      expect(loadIssues(s)).toEqual([]);
      expect(reloadIssues(s)).toEqual([]);
    });

    it('2 人目を吸着し直しの後で足す（直轄領から削る側）: 削った結果の id が g → h へ変わる 1100 年で直轄領は割れ、その年から h を引く（B208）', () => {
      const one = add(resnappedBase(), face('C1', C1_BOX, 1000, P), 1000).state;
      const dd = [...directDomainIds(one)][0]!;
      expect(startsOf(one, dd)).toEqual([1000]);
      expect(citedAt(one, dd, 1000)).not.toContain('g');
      const s = addSnapped(one, child(), 1000, [['g', 'G']]).state;
      expect(startsOf(s, C)).toEqual([1000, 1100]);
      expect(citedAt(s, C, 1100)).toContain('h');
      expect([...directDomainIds(s)]).toEqual([dd]);
      // 削った形の座標は同じ（1600 − 100 − 100）で、引く id だけが変わる。
      expect(areaAt(s, dd, 1000)).toBeCloseTo(1400, 6);
      expect(areaAt(s, dd, 1100)).toBeCloseTo(1400, 6);
      expect(startsOf(s, dd)).toEqual([1000, 1100]);
      expect(citedAt(s, dd, 1000)).toContain('g');
      expect(citedAt(s, dd, 1100)).toContain('h');
      expect(citedAt(s, dd, 1100)).not.toContain('g');
      for (const year of [1000, 1100, 1200]) expect(unsharedUnder(s, P, year)).toEqual([]);
      expect(loadIssues(s)).toEqual([]);
      expect(reloadIssues(s)).toEqual([]);
    });

    it('年の順（C を描いてから吸着し直す）と、C を最後に足す形が同じ記録になる', () => {
      const drawnFirst = reSnapAt1100(addSnapped(base(), child(), 1000, [['g', 'G']]).state);
      const drawnLast = addSnapped(reSnapAt1100(base()), child(), 1000, [['g', 'G']]).state;
      expect(recordOf(drawnLast)).toEqual(recordOf(drawnFirst));
      expect(loadIssues(drawnFirst)).toEqual([]);
    });
  });

  // --- 操作の順番 ------------------------------------------------------------------------------------
  //
  // 順番 A: 先に 2 人目を描いて 1 人目の角 c12 へ吸着し、そのあと「頂点」の道具で 1100 年に 1 人目の角を動かす。
  // 順番 B: 先に 1100 年に 1 人目の角を動かしておき、そのあと 2 人目を描いて吸着する（上の 2 人目の検査と同じ）。
  //
  // 2 人目の記録（錨の割れる年・引く頂点の id・座標）と直轄領は、2 つの順番で同じになる（吸着先と一緒に動く決まりの
  // 狙い。直轄領の穴の角は c12 そのものなので、順番 A では動かす確定が直轄領も 1100 年で割って一緒に動かす。B192）。
  describe('操作の順番によらない（吸着と、吸着先を後の年に動かすこと）', () => {
    const C1 = asFeatureId('C1');
    const c1Face = () => face('C1', C1_BOX, 1000, P); // 角は c10 (5,5)、c11 (15,5)、c12 (15,15)、c13 (5,15)
    const withC1 = (): DomainRoot =>
      add(project([history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }])]), c1Face(), 1000).state;
    // 2 人目 C は c12 を南西の角にする 10×10。
    const second = () => faceWithIds('C', [['c12', 15, 15], ['d1', 25, 15], ['d2', 25, 25], ['d3', 15, 25]], 1000, P);

    /** 「頂点」の道具で 1 人目の角 c12 を 1100 年に `to` へ動かす確定（本物の束ね）。板が出たら確定せず、ここで落ちる。 */
    function moveC1CornerAt1100(root: DomainRoot, to: readonly [number, number]): DomainRoot {
      const binding = createLiveEditBinding(access(root), UI_COMMAND_LABEL.VertexMove);
      const proposal = createEditProposal(C1, Y(1100), {
        feature: c1Face().feature,
        vertices: [createVertex(asVertexId('c12'), { lon: to[0], lat: to[1] })],
      });
      const result = binding.startProcess(proposal);
      if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
      return result.state;
    }

    /** 年ごとの姿（種別・子の名前・親と各子の面積・共有の切れた頂点）。順番 A と B で比べる。 */
    function shapesOf(root: DomainRoot) {
      return [1000, 1100, 1200].map((year) => ({
        year,
        kind: kindAt(root, P, year),
        children: childrenOfAt(root, P, year),
        parent: Number(areaAt(root, P, year).toFixed(6)),
        parts: at(root, year)
          .filter((f) => f.parentId === P)
          .map((f) => [f.attributes.name, Number(areaAt(root, f.id, year).toFixed(6))] as const)
          .sort(),
        // 面積が同じでも、同じ座標の頂点を別の id で引いていれば、あとで動かすと付いてこない（お手紙の検査の穴）。
        unshared: unsharedUnder(root, P, year),
      }));
    }

    for (const [label, to] of [
      ['1 人目が縮み 2 人目が広がる向き（c12 を (12,12) へ）', [12, 12]],
      ['1 人目が広がり 2 人目が縮む向き（c12 を (17,17) へ）', [17, 17]],
    ] as const) {
      it(`${label}: 2 つの順番で、どの年も親・直轄領・子の形が同じになり、順番 A にも板は出ない`, () => {
        const b = addSnapped(moveC1CornerAt1100(withC1(), to), second(), 1000, [['c12', 'C1']]).state;
        const drawn = addSnapped(withC1(), second(), 1000, [['c12', 'C1']]).state;
        expect(startsOf(drawn, C)).toEqual([1000]);
        const a = moveC1CornerAt1100(drawn, to);
        for (const s of [a, b]) {
          expect(startsOf(s, C)).toEqual([1000, 1100]);
          expect(citedAt(s, C, 1100)).toContain('c12');
          expect(bodyAt(s, 1100, 'c12')).toEqual({ lon: to[0], lat: to[1] });
          expect(loadIssues(s)).toEqual([]);
          expect(reloadIssues(s)).toEqual([]);
          // 親の錨は 1000 年の 1 本のまま（B190）。
          expect(startsOf(s, P)).toEqual([1000]);
        }
        expect(shapesOf(a)).toEqual(shapesOf(b));
        expect(shapesOf(a).flatMap((y) => y.unshared)).toEqual([]);
      });
    }
  });
});

// --- B198: 2 人目が 1 人目に重なり、板で 2 人目を削る -------------------------------------------------------------
//
// 2 人目 C2（経度 10〜20 × 緯度 8〜12）は 1 人目 C1（5〜15 の四角）の東の辺をまたぐ。交点 (15,8)・(15,12) は C1 の
// 頂点に重ならない（C1 の辺の途中）。追加の後始末は削る前の C2 で直轄領を削るので、直轄領の切り欠きの角
// (15,8)・(15,12) は直轄領が自分で採番する。板で C1 を残して C2 を削ると、C2 の新しい角も同じ座標に生まれる。
// 直す前は、2 つが別の id だった（B192 で塞いだ穴と同じ型）。あとで C2 の角を動かすと直轄領が付いてこず、外へ
// 動かすと「C2 × 直轄領」の板、内へ動かすと直轄領と C2 の間に穴ができた。
// 板の削りは、C2 の角が乗る C1 の辺にも同じ頂点を入れる（B198 の残り）。直す前は C1 の東の辺が (15,8)・(15,12) に
// 頂点を持たず（T 字）、C2 の角を動かすと C1 の辺は動かずに、誰の土地でもない三角形ができて親が 1593 に減った。
describe('B198 — 2 人目が 1 人目に重なり、板で 2 人目を削っても、直轄領は削った角を 2 人目と共有する', () => {
  const C1 = asFeatureId('C1');
  const C2 = asFeatureId('C2');

  /** 1000 年に P の中に C1 を描き、C2 を描いて板で C1 を残して C2 を削る（優先・削る側は引数）。 */
  function drawOverlapping(priority: FeatureId, adjust: FeatureId): DomainRoot {
    const root0 = project([history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }])]);
    const one = add(root0, face('C1', C1_BOX, 1000, P), 1000).state;
    const c2 = face('C2', box(10, 20, 8, 12), 1000, P);
    const proposal = proposalOf(c2, 1000);
    const binding = createLiveAddBinding(access(one));
    const first = paused(binding.startProcess(proposal));
    const result = applyToEnd(binding, proposal)(
      first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: priority, adjustFeatureId: adjust })),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    return result.state;
  }

  /** C2 の (15,8) の角を 1000 年に `to` へ「頂点」の道具で動かす。 */
  function moveC2CornerAt1000(root: DomainRoot, to: readonly [number, number]): ProcessResult<DomainRoot> {
    const c2 = at(root, 1000).find((f) => f.id === C2)!;
    const store = verticesAt(root, Y(1000));
    const corner = citedAt(root, C2, 1000)
      .map((vid) => getVertex(store, asVertexId(vid))!)
      .find((v) => v.coordinate.lon === 15 && v.coordinate.lat === 8)!;
    return createLiveEditBinding(access(root), UI_COMMAND_LABEL.VertexMove).startProcess(
      createEditProposal(C2, Y(1000), { feature: c2, vertices: [createVertex(corner.id, { lon: to[0], lat: to[1] })] }),
    );
  }

  it('C1 を残して C2 を削る: 直轄領・C2・C1 は (15,8)・(15,12) を同じ id で引く。検査も読み直しも何も言わない', () => {
    const s = drawOverlapping(C1, C2);
    const dd = [...directDomainIds(s)][0]!;
    // 削った角を 3 つとも引き、同じ id である（「食い違いが無い」だけでは、どれかが引いていなくても通る）。C1 は
    // 東の辺の途中にその角を頂点として持つ（T 字にしない。B198 の残り）。
    for (const [lon, lat] of [[15, 8], [15, 12]] as const) {
      const shared = idAtCoord(s, C2, 1000, lon, lat);
      expect(shared).toBeDefined();
      expect(idAtCoord(s, dd, 1000, lon, lat)).toBe(shared);
      expect(idAtCoord(s, C1, 1000, lon, lat)).toBe(shared);
    }
    expect(unsharedCoincident(s, dd, C2, 1000)).toEqual([]);
    expect(unsharedCoincident(s, dd, C1, 1000)).toEqual([]);
    expect(unsharedCoincident(s, C1, C2, 1000)).toEqual([]);
    expect(areaAt(s, P, 1000)).toBeCloseTo(1600, 6);
    expect(childrenAreaSumAt(s, P, 1000)).toBeCloseTo(1600, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });

  it('C2 を残して C1 を削る（逆の向き）: 直轄領・C1・C2 も同じ座標の頂点を同じ id で引く', () => {
    const s = drawOverlapping(C2, C1);
    const dd = [...directDomainIds(s)][0]!;
    // C1 の切り欠きの角 (15,8)・(15,12) は C2 の南と北の辺の途中に乗るので、C2 もその頂点を持つ。
    for (const [lon, lat] of [[15, 8], [15, 12]] as const) {
      const shared = idAtCoord(s, C1, 1000, lon, lat);
      expect(shared).toBeDefined();
      expect(idAtCoord(s, dd, 1000, lon, lat)).toBe(shared);
      expect(idAtCoord(s, C2, 1000, lon, lat)).toBe(shared);
    }
    expect(unsharedCoincident(s, dd, C1, 1000)).toEqual([]);
    expect(unsharedCoincident(s, dd, C2, 1000)).toEqual([]);
    expect(unsharedCoincident(s, C1, C2, 1000)).toEqual([]);
    expect(areaAt(s, P, 1000)).toBeCloseTo(1600, 6);
    expect(loadIssues(s)).toEqual([]);
  });

  // 削った角は C1 の東の辺にも頂点として入っている（上の注記）ので、C2 の角を動かすと C1・直轄領も一緒に動き、
  // 親は 1600 のまま（直す前は (15,5)・動かした角・(15,12) の三角形 7 が誰の土地でもなくなり、1593 だった）。
  it('削った C2 の角 (15,8) を外の (17,6) へ動かしても、「C2 × 直轄領」の板は出ない。C1 と直轄領も一緒に動き、親は 1600 のまま', () => {
    const s = drawOverlapping(C1, C2);
    const moved = moveC2CornerAt1000(s, [17, 6]);
    if (moved.status !== PROCESS_STATUS.Committed) throw new Error(moved.status);
    const m = moved.state;
    const dd = [...directDomainIds(m)][0]!;
    expect(unsharedCoincident(m, dd, C2, 1000)).toEqual([]);
    expect(unsharedCoincident(m, C1, C2, 1000)).toEqual([]);
    expect(idAtCoord(m, C1, 1000, 17, 6)).toBe(idAtCoord(m, C2, 1000, 17, 6));
    // 直轄領 ＋ 子 ＝ 親（重なりも隙間も無い）。
    expect(childrenAreaSumAt(m, P, 1000)).toBeCloseTo(areaAt(m, P, 1000), 6);
    expect(areaAt(m, P, 1000)).toBeCloseTo(1600, 6);
    expect(loadIssues(m)).toEqual([]);
    expect(reloadIssues(m)).toEqual([]);
  });

  it('削った C2 の角 (15,8) を内の (17,9) へ動かす: C1 と直轄領が一緒に動き、穴はできない（直す前は直轄領が残り 1593.5、親は 1593）', () => {
    const s = drawOverlapping(C1, C2);
    const moved = moveC2CornerAt1000(s, [17, 9]);
    if (moved.status !== PROCESS_STATUS.Committed) throw new Error(moved.status);
    const m = moved.state;
    const dd = [...directDomainIds(m)][0]!;
    expect(unsharedCoincident(m, dd, C2, 1000)).toEqual([]);
    expect(unsharedCoincident(m, C1, C2, 1000)).toEqual([]);
    expect(areaAt(m, C2, 1000)).toBeCloseTo(13.5, 6);
    // 直轄領は C2 の角を追って 1480 → 1479.5。C1 は東の辺が角を追って 7 増える。
    expect(areaAt(m, dd, 1000)).toBeCloseTo(1479.5, 6);
    expect(childrenAreaSumAt(m, P, 1000)).toBeCloseTo(areaAt(m, P, 1000), 6);
    expect(areaAt(m, P, 1000)).toBeCloseTo(1600, 6);
    expect(loadIssues(m)).toEqual([]);
    expect(reloadIssues(m)).toEqual([]);
  });

  it('親の後ろの記録の先でも共有する（親が 0 年と 500 年に記録、100 年に C1、100 年に C2 を板で削る）: 100 年も 600 年も直轄領と C2 は同じ id。検査は何も言わない', () => {
    const root0 = project([
      history('P', [
        { year: 0, face: face('P', PARENT_BOX, 0) },
        { year: 500, face: face('P', box(0, 50, 0, 40), 0) },
      ]),
    ]);
    const one = add(root0, face('C1', C1_BOX, 100, P), 100).state;
    const c2 = face('C2', box(10, 20, 8, 12), 100, P);
    const proposal = proposalOf(c2, 100);
    const binding = createLiveAddBinding(access(one));
    const first = paused(binding.startProcess(proposal));
    const result = applyToEnd(binding, proposal)(
      first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: C1, adjustFeatureId: C2 })),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const s = result.state;
    const dd = [...directDomainIds(s)][0]!;
    for (const year of [100, 600]) {
      expect(childrenOfAt(s, P, year)).toEqual(['C1', 'C2', 'P 直轄領'].sort());
      for (const [lon, lat] of [[15, 8], [15, 12]] as const) {
        const shared = idAtCoord(s, C2, year, lon, lat);
        expect(shared).toBeDefined();
        expect(idAtCoord(s, dd, year, lon, lat)).toBe(shared);
      }
      expect(unsharedCoincident(s, dd, C2, year)).toEqual([]);
      expect(unsharedCoincident(s, dd, C1, year)).toEqual([]);
      expect(childrenAreaSumAt(s, P, year)).toBeCloseTo(areaAt(s, P, year), 6);
    }
    expect(areaAt(s, P, 100)).toBeCloseTo(1600, 6);
    expect(areaAt(s, P, 600)).toBeCloseTo(2000, 6);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });
});

// B324 の C-2: 2 人目の角が 1 人目の辺の上に乗る形で食い込み、板で片方を削る。追加の後始末は削る前の 2 人目で
// 直轄領を削るので、2 人目の角 (10,5)・(10,15) が直轄領の切り欠きの辺に入る。そのあと板が 2 人目（または 1 人目）を
// 削ると、削られた面が引かなくなった頂点を直轄領だけが引き、残った面の辺の途中に乗る（T 字）。直す前は、残った面の
// 角を後の年に動かすと、直轄領の辺がその点で折れたまま残り、親の中に重なりか隙間ができた。
describe('B324 の C-2 — 板で削られた面の角が、直轄領だけに残らない', () => {
  const C1 = asFeatureId('C1');
  const C2 = asFeatureId('C2');

  /** 1000 年に P の中に C1 を描き、C1 の南と北の辺の上に角を持つ C2 を描いて、板で片方を削る。 */
  function drawOnEdges(priority: FeatureId, adjust: FeatureId): DomainRoot {
    const root0 = project([history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }])]);
    const one = add(root0, face('C1', C1_BOX, 1000, P), 1000).state;
    const c2 = face('C2', box(10, 20, 5, 15), 1000, P);
    const proposal = proposalOf(c2, 1000);
    const binding = createLiveAddBinding(access(one));
    const first = paused(binding.startProcess(proposal));
    const result = applyToEnd(binding, proposal)(
      first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: priority, adjustFeatureId: adjust })),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    return result.state;
  }

  /** `id` の (from) の角を `year` 年に `to` へ「頂点」の道具で動かす。 */
  function moveCorner(
    root: DomainRoot,
    id: FeatureId,
    year: number,
    from: readonly [number, number],
    to: readonly [number, number],
  ): DomainRoot {
    const feature = at(root, year).find((f) => f.id === id)!;
    const vid = idAtCoord(root, id, year, from[0], from[1]);
    if (vid === undefined) throw new Error(`角が無い: ${String(id)} ${from.join(',')}`);
    const moved = createLiveEditBinding(access(root), UI_COMMAND_LABEL.VertexMove).startProcess(
      createEditProposal(id, Y(year), {
        feature,
        vertices: [createVertex(asVertexId(vid), { lon: to[0], lat: to[1] })],
      }),
    );
    if (moved.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${moved.status}`);
    return moved.state;
  }

  it('C1 を残して C2 を削る: 直轄領は (10,5)・(10,15) を引かず、継ぎ目の検出も検査も何も言わない', () => {
    const s = drawOnEdges(C1, C2);
    const dd = [...directDomainIds(s)][0]!;
    for (const [lon, lat] of [[10, 5], [10, 15]] as const) {
      expect(idAtCoord(s, dd, 1000, lon, lat)).toBeUndefined();
    }
    expect(areaAt(s, dd, 1000)).toBeCloseTo(1450, 6);
    expect(childrenAreaSumAt(s, P, 1000)).toBeCloseTo(1600, 6);
    expect(detectUnsharedSeamInconsistencies(s.histories, calendar)).toEqual([]);
    expect(loadIssues(s)).toEqual([]);
    expect(reloadIssues(s)).toEqual([]);
  });

  it('C2 を残して C1 を削る（逆の向き）: 直轄領は 1 人目の元の角 (15,5)・(15,15) を引かず、継ぎ目の検出も検査も何も言わない', () => {
    const s = drawOnEdges(C2, C1);
    const dd = [...directDomainIds(s)][0]!;
    for (const [lon, lat] of [[15, 5], [15, 15]] as const) {
      expect(idAtCoord(s, dd, 1000, lon, lat)).toBeUndefined();
    }
    expect(childrenAreaSumAt(s, P, 1000)).toBeCloseTo(1600, 6);
    expect(detectUnsharedSeamInconsistencies(s.histories, calendar)).toEqual([]);
    expect(loadIssues(s)).toEqual([]);
  });

  for (const to of [[15, 3], [15, 7]] as const) {
    it(`C1 を残したあと、1100 年に C1 の角 (15,5) を (${to.join(',')}) へ動かす: 直轄領が一緒に動き、親の中に重なりも隙間もできない`, () => {
      const m = moveCorner(drawOnEdges(C1, C2), C1, 1100, [15, 5], to);
      expect(childrenAreaSumAt(m, P, 1100)).toBeCloseTo(areaAt(m, P, 1100), 6);
      expect(areaAt(m, P, 1100)).toBeCloseTo(1600, 6);
      expect(detectUnsharedSeamInconsistencies(m.histories, calendar)).toEqual([]);
      expect(loadIssues(m)).toEqual([]);
    });
  }

  it('親が 0 年と 500 年に記録を持つ（100 年に C1、100 年に C2 を板で削る）: 100 年も 600 年も、直轄領は (10,5)・(10,15) を引かない', () => {
    const root0 = project([
      history('P', [
        { year: 0, face: face('P', PARENT_BOX, 0) },
        { year: 500, face: face('P', box(0, 50, 0, 40), 0) },
      ]),
    ]);
    const one = add(root0, face('C1', C1_BOX, 100, P), 100).state;
    const c2 = face('C2', box(10, 20, 5, 15), 100, P);
    const proposal = proposalOf(c2, 100);
    const binding = createLiveAddBinding(access(one));
    const first = paused(binding.startProcess(proposal));
    const result = applyToEnd(binding, proposal)(
      first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: C1, adjustFeatureId: C2 })),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const s = result.state;
    const dd = [...directDomainIds(s)][0]!;
    for (const year of [100, 600]) {
      for (const [lon, lat] of [[10, 5], [10, 15]] as const) expect(idAtCoord(s, dd, year, lon, lat)).toBeUndefined();
      expect(childrenAreaSumAt(s, P, year)).toBeCloseTo(areaAt(s, P, year), 6);
    }
    expect(detectUnsharedSeamInconsistencies(s.histories, calendar)).toEqual([]);
    expect(loadIssues(s)).toEqual([]);
  });

  it('C1 が 1500 年で終わる: 直轄領の錨を割らず、(10,5)・(10,15) を 1000 年は C1、1500 年からは C2 と共有する', () => {
    const root0 = project([history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }])]);
    const drawn = add(root0, face('C1', C1_BOX, 1000, P), 1000).state;
    const c1 = drawn.histories.find((h) => h.featureId === C1)!;
    const ended = editFeatureInterval(
      drawn.histories,
      C1,
      (series) => endRunAt(series, C1, c1.series.entries[0]!.anchor.id, Y(1500), calendar),
      calendar,
    );
    if (!ended.ok) throw new Error('終わらせられない');
    const one: DomainRoot = { ...drawn, histories: ended.histories };
    const c2 = face('C2', box(10, 20, 5, 15), 1000, P, 'C2国');
    const proposal = proposalOf(c2, 1000);
    const binding = createLiveAddBinding(access(one));
    const first = paused(binding.startProcess(proposal));
    const result = applyToEnd(binding, proposal)(
      first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: C1, adjustFeatureId: C2 })),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const s = result.state;
    const dd = [...directDomainIds(s)][0]!;
    for (const [lon, lat] of [[10, 5], [10, 15]] as const) {
      expect(idAtCoord(s, dd, 1000, lon, lat)).toBeDefined();
      expect(idAtCoord(s, dd, 1000, lon, lat)).toBe(idAtCoord(s, C1, 1000, lon, lat));
      expect(idAtCoord(s, dd, 1600, lon, lat)).toBe(idAtCoord(s, C2, 1600, lon, lat));
    }
    // 1500 年からの 1 行は別の形: 終わった C1 の元の角 (15,5)・(15,15) が直轄領に残り、元の形の C2 の辺の途中に乗る。
    // 板を通さずに、C1 が終わった後の 1500 年に C2 を描いても同じ行が出る（板の削りとは関係が無い）。
    expect(
      detectUnsharedSeamInconsistencies(s.histories, calendar).map(
        (i) => `${i.detail ?? ''}:${i.featureNames.join('|')}@${String(i.atTime?.year)}`,
      ),
    ).toEqual(['t-junction:C2国|P 直轄領@1500']);
  });

  it('対照: 上位領域の辺の途中に利用者が置いた頂点 (20,40) は、削りと関係が無いので直轄領に残る', () => {
    const corners: readonly Corner[] = [[0, 0], [40, 0], [40, 40], [20, 40], [0, 40]];
    const root0 = project([history('P', [{ year: 1000, face: face('P', corners, 1000) }])]);
    const one = add(root0, face('C1', C1_BOX, 1000, P), 1000).state;
    const c2 = face('C2', box(10, 20, 5, 15), 1000, P);
    const proposal = proposalOf(c2, 1000);
    const binding = createLiveAddBinding(access(one));
    const first = paused(binding.startProcess(proposal));
    const result = applyToEnd(binding, proposal)(
      first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: C1, adjustFeatureId: C2 })),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const s = result.state;
    const dd = [...directDomainIds(s)][0]!;
    expect(idAtCoord(s, dd, 1000, 20, 40)).toBe('p3');
    expect(idAtCoord(s, dd, 1000, 10, 5)).toBeUndefined();
  });

  it('線情報が (10,5) の頂点を使っている: 直轄領のほかにその頂点を使う地物があるので、直轄領から落とさない', () => {
    const root0 = project([history('P', [{ year: 1000, face: face('P', PARENT_BOX, 1000) }])]);
    const drawn = add(root0, face('C1', C1_BOX, 1000, P), 1000).state;
    // 2 人目の角 c20 と同じ頂点を使う線情報（画面では面情報と線情報は頂点を共有できないので、手で組む）。
    const lineVertices = [createVertex(asVertexId('c20'), { lon: 10, lat: 5 }), createVertex(asVertexId('l1'), { lon: 10, lat: -10 })];
    const line: FeatureHistory = {
      featureId: asFeatureId('L'),
      series: {
        entries: [
          createAnchorEntry(
            createAnchor(asAnchorId('a-L-1000'), {
              features: [createLineFeature(asFeatureId('L'), createBasicAttributes('L', 1000, 1000), COLOR, lineVertices.map((v) => v.id))],
              vertices: createVertexStore(lineVertices),
            }),
            Y(1000),
          ),
        ],
      },
    };
    const one: DomainRoot = { ...drawn, histories: [...drawn.histories, line] };
    const c2 = face('C2', box(10, 20, 5, 15), 1000, P);
    const proposal = proposalOf(c2, 1000);
    const binding = createLiveAddBinding(access(one));
    const first = paused(binding.startProcess(proposal));
    const result = applyToEnd(binding, proposal)(
      first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: C1, adjustFeatureId: C2 })),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const dd = [...directDomainIds(result.state)][0]!;
    expect(idAtCoord(result.state, dd, 1000, 10, 5)).toBe('c20');
    // 線情報の使わない (10,15) は、これまでどおり落とす。
    expect(idAtCoord(result.state, dd, 1000, 10, 15)).toBeUndefined();
  });

  it('C2 を残したあと、1100 年に C2 の角 (20,5) を (20,3) へ動かす: 直轄領が一緒に動き、親の中に重なりも隙間もできない', () => {
    const m = moveCorner(drawOnEdges(C2, C1), C2, 1100, [20, 5], [20, 3]);
    expect(childrenAreaSumAt(m, P, 1100)).toBeCloseTo(areaAt(m, P, 1100), 6);
    expect(areaAt(m, P, 1100)).toBeCloseTo(1600, 6);
    expect(detectUnsharedSeamInconsistencies(m.histories, calendar)).toEqual([]);
    expect(loadIssues(m)).toEqual([]);
  });
});
