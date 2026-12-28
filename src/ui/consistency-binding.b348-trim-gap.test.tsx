// B348: 上位領域なしの面を、集約地物の 2 つの下位領域の境をまたいで集約地物の内側に描き、競合解決のダイアログで
// 描いた面を優先すると、下位領域が削られて、集約地物の外形の中に下位領域でない面が入る。
//
// この形は断らずに確定する（所有者の答え 2026-12-11。`docs/ui-redesign/README.md` の裁定一覧 A の、B-2 の仮決定 25 の行:
// 削られた所は重なりで残した側の地物の土地で、集約地物の中に囲まれた土地を隙間と数えない）。確定の前に同じ形を断って
// いた関門は外した。読み込みの検査も、囲まれた土地を隙間と数えない（問 6）ので、確定した形を開き直しても修復を聞かれない
// （問 19。読み込みの検査が何も言わないことを見る）。
//
//   npx vitest run src/ui/consistency-binding.b348-trim-gap.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import {
  PROCESS_STATUS,
  createEditProposal,
  type ConflictsPendingResult,
  type EditProposal,
  type ProcessResult,
} from '../domain/consistency/index';
import { createAggregateFeature, createLeafFeature, type Feature, type LeafFeature } from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/consistency';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../domain/vertex';
import { buildSnapshot } from '../domain/editing/edit-flow';
import { createLiveAddBinding, createLiveShapeEditBinding, type LiveConsistencyBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { featuresAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { applyToEnd } from '../test-support/apply-to-end';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const T = timePointYear(1000);

type Corner = readonly [lon: number, lat: number];
/** 座標で頂点の id を決める（隣どうしは角の頂点を共有する）。 */
const gridVertex = ([lon, lat]: Corner): Vertex => createVertex(asVertexId(`g${String(lon)}_${String(lat)}`), { lon, lat });
const box = (west: number, east: number, south: number, north: number): readonly Corner[] => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
];
const tile = (id: string, corners: readonly Corner[], parent?: string): { feature: LeafFeature; vertices: Vertex[] } => {
  const vertices = corners.map(gridVertex);
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`${id}の名`, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    parent === undefined ? {} : { parentId: asFeatureId(parent) },
  );
  return { feature, vertices };
};
type Record = { readonly year: number; readonly features: readonly Feature[]; readonly vertices: readonly Vertex[] };
const historyOf = (owner: string, records: readonly Record[]): FeatureHistory => ({
  featureId: asFeatureId(owner),
  series: {
    entries: records.map((r) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`a-${owner}-${String(r.year)}`), {
          features: r.features,
          vertices: createVertexStore(r.vertices),
        }),
        timePointYear(r.year),
      ),
    ),
  },
});
const history = (owner: string, features: readonly Feature[], vertices: readonly Vertex[]): FeatureHistory =>
  historyOf(owner, [{ year: 0, features, vertices }]);
const project = (histories: readonly FeatureHistory[]): DomainRoot => ({
  histories,
  settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  uiSettings: DEFAULT_UI_SETTINGS,
});

const FOUR: ReadonlyArray<readonly [string, readonly Corner[]]> = [
  ['A', box(0, 10, 0, 10)],
  ['B', box(10, 20, 0, 10)],
  ['D', box(0, 10, 10, 20)],
  ['E', box(10, 20, 10, 20)],
];
const aggregateP = () =>
  createAggregateFeature(
    asFeatureId('P'),
    createBasicAttributes('P', 0, 9999),
    COLOR,
  );

/**
 * 集約地物 P の下位領域 A(0..10,0..10)・B(10..20,0..10)・D(0..10,10..20)・E(10..20,10..20)。`extra` は
 * ほかの最上位の面。
 */
function aggregateOfFour(extra: readonly FeatureHistory[] = []): DomainRoot {
  const children = FOUR.map(([id, corners]) => tile(id, corners, 'P'));
  return project([
    history('P', [aggregateP()], []),
    ...children.map((c) => history(String(c.feature.id), [c.feature], c.vertices)),
    ...extra,
  ]);
}

/** A・B・D・E は 0 年から最上位で、1500 年から P の下位領域になる。 */
function aggregateFrom1500(): DomainRoot {
  return project([
    historyOf('P', [{ year: 1500, features: [aggregateP()], vertices: [] }]),
    ...FOUR.map(([id, corners]) => {
      const top = tile(id, corners);
      const child = tile(id, corners, 'P');
      return historyOf(id, [
        { year: 0, features: [top.feature], vertices: top.vertices },
        { year: 1500, features: [child.feature], vertices: child.vertices },
      ]);
    }),
  ]);
}

const access = (root: DomainRoot) => {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
  };
};
/** 上位領域なしの面 X を `corners` で描く提案。 */
function addTopLevel(corners: readonly Corner[]) {
  const vertices = corners.map(([lon, lat], i) => createVertex(asVertexId(`x${String(i)}`), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId('X'),
    createBasicAttributes('X', 1000, 1000),
    COLOR,
    createShape([createTerritoryRing(asRingId('r-X'), vertices.map((v) => v.id))]),
  );
  return createEditProposal(feature.id, T, { feature, vertices, sharedCandidateIds: new Map<never, never>() });
}
function paused(result: ProcessResult<DomainRoot>): ConflictsPendingResult<DomainRoot> {
  if (result.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`競合解決のダイアログが出ない: ${result.status}`);
  return result;
}
/** 描いて、出た競合をすべて `priority` を優先して解く。 */
function addResolving(root: DomainRoot, corners: readonly Corner[], priority: 'drawn' | 'children'): ProcessResult<DomainRoot> {
  return resolving(createLiveAddBinding(access(root)), addTopLevel(corners), priority);
}
/** 提案を確定にかけ、出た競合をすべて `priority`（提案の地物か、相手か）を優先して解く。 */
function resolving<Snapshot>(
  binding: LiveConsistencyBinding<Snapshot>,
  proposal: EditProposal<Snapshot>,
  priority: 'drawn' | 'children',
): ProcessResult<DomainRoot> {
  const first = paused(binding.startProcess(proposal));
  const drawn = proposal.featureId;
  return applyToEnd(binding, proposal)(
    first.conflicts.map((c) => {
      const other: FeatureId = c.a.featureId === drawn ? c.b.featureId : c.a.featureId;
      return priority === 'drawn'
        ? { conflictId: c.id, priorityFeatureId: drawn, adjustFeatureId: other }
        : { conflictId: c.id, priorityFeatureId: other, adjustFeatureId: drawn };
    }),
  );
}
const loadIssues = (root: DomainRoot): readonly string[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => `${i.kind}:${String(i.detail ?? '')}`);
/** その年の地物 `id` の、記録に書かれた上位領域。 */
const parentAt = (root: DomainRoot, id: string, year: number): string | undefined => {
  const feature = featuresAt(root, timePointYear(year)).find((f) => f.id === asFeatureId(id));
  return feature?.parentId === undefined ? undefined : String(feature.parentId);
};

describe('B348: 描いた面を優先して下位領域を削ると、集約地物の中に描いた面の土地が囲まれる形も確定する', () => {
  it('前提: 描く前は読み込みの検査が何も言わない', () => {
    expect(loadIssues(aggregateOfFour())).toEqual([]);
  });

  it('A・B の境をまたぎ、P の内側だけに描いた面を優先すると確定する（描いた面は最上位のまま、A・B は P の下位領域のまま）', () => {
    const result = addResolving(aggregateOfFour(), box(5, 15, 2, 8), 'drawn');
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    expect(parentAt(result.state, 'X', 1000)).toBeUndefined();
    expect(parentAt(result.state, 'A', 1000)).toBe('P');
    expect(parentAt(result.state, 'B', 1000)).toBe('P');
    expect(loadIssues(result.state)).toEqual([]);
  });

  it('下位領域の側を優先すると、描いた面は全部削れて存在しないまま確定する（B77 裁定: 優先されなかった側はその年で削られる）', () => {
    const result = addResolving(aggregateOfFour(), box(5, 15, 2, 8), 'children');
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    expect(featuresAt(result.state, timePointYear(1000)).some((f) => f.id === asFeatureId('X'))).toBe(false);
    expect(loadIssues(result.state)).toEqual([]);
  });

  it('描いた面を P の下位領域として描けば、削った所はその面が埋めるので、読み込みの検査は何も言わない', () => {
    const vertices = box(5, 15, 2, 8).map(([lon, lat], i) => createVertex(asVertexId(`x${String(i)}`), { lon, lat }));
    const feature = createLeafFeature(
      asFeatureId('X'),
      createBasicAttributes('X', 1000, 1000),
      COLOR,
      createShape([createTerritoryRing(asRingId('r-X'), vertices.map((v) => v.id))]),
      { parentId: asFeatureId('P') },
    );
    const proposal = createEditProposal(feature.id, T, { feature, vertices, sharedCandidateIds: new Map<never, never>() });
    const result = resolving(createLiveAddBinding(access(aggregateOfFour())), proposal, 'drawn');
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    expect(loadIssues(result.state)).toEqual([]);
  });

  it('押した年には P が無く、後の年から A・B が P の下に入る形でも確定する', () => {
    const root = aggregateFrom1500();
    expect(loadIssues(root)).toEqual([]);
    const result = addResolving(root, box(5, 15, 2, 8), 'drawn');
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    expect(parentAt(result.state, 'A', 1500)).toBe('P');
    expect(loadIssues(result.state)).toEqual([]);
  });

  it('最上位の面を A・B の境の上へ動かして、動かした面を優先しても確定する（同じ競合解決の経路）', () => {
    const x = tile('X', box(30, 40, 2, 8));
    const root = aggregateOfFour([history('X', [x.feature], x.vertices)]);
    expect(loadIssues(root)).toEqual([]);
    const moved = x.vertices.map((v) => createVertex(v.id, { lon: v.coordinate.lon - 25, lat: v.coordinate.lat }));
    const proposal = createEditProposal(x.feature.id, T, buildSnapshot({ feature: x.feature, vertices: moved }));
    const binding = createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.FeatureMove);
    const result = resolving(binding, proposal, 'drawn');
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    expect(loadIssues(result.state)).toEqual([]);
  });

  it('A の内側だけに描いた面を優先するのは確定する（A 自身の穴）', () => {
    const result = addResolving(aggregateOfFour(), box(2, 8, 2, 8), 'drawn');
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    expect(loadIssues(result.state)).toEqual([]);
  });

  it('A・B の境をまたいで P の外へ出る面を優先するのは確定する（削った所は P の外形の凹み）', () => {
    const result = addResolving(aggregateOfFour(), box(5, 15, -3, 8), 'drawn');
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    expect(loadIssues(result.state)).toEqual([]);
  });

  it('後の年に別の下位領域の形が変わって、描いた面の土地が囲まれる年があっても確定する', () => {
    // P の下位領域 A(0..10,0..10)・D・E。描く面 X(5..10,2..8) は A の東の縁に接して A だけに重なるので、描いた面を
    // 優先すると A の東に入り江ができる。1000 年には入り江の口（x=10、y=2..8）が P の外へ開いている。B は 1000 年には
    // 口をふさがない形（10..20,8..10）で、1500 年の B の記録で口がふさがり、そこから X の土地が P の中に囲まれる。
    const children = [tile('A', box(0, 10, 0, 10), 'P'), tile('D', box(0, 10, 10, 20), 'P'), tile('E', box(10, 20, 10, 20), 'P')];
    const early = tile('B', box(10, 20, 8, 10), 'P');
    const late = tile('B', box(10, 20, 0, 10), 'P');
    const p = createAggregateFeature(asFeatureId('P'), createBasicAttributes('P', 0, 9999), COLOR);
    const root = project([
      history('P', [p], []),
      ...children.map((c) => history(String(c.feature.id), [c.feature], c.vertices)),
      historyOf('B', [
        { year: 0, features: [early.feature], vertices: early.vertices },
        { year: 1500, features: [late.feature], vertices: late.vertices },
      ]),
    ]);
    expect(loadIssues(root)).toEqual([]);
    const result = addResolving(root, box(5, 10, 2, 8), 'drawn');
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    expect(loadIssues(result.state)).toEqual([]);
  });
});
