// 重なりの解決で削った面の形は、重なりの終わる年で元の形に戻る（`docs/現状.md` の B153）。
//
// 直す前は、解決の削り（`applyResolutionAt`）が、重なりを見つけた年から削る面の次の錨まで削った形を効かせ、
// 確定の検査が見つけた重なりの終わり（`ConflictSpan.until`）で止めなかった。だから、重なりが途中の年で終わる
// 形では、もう重ならない後の年まで削れたままだった。存続期間の編集・追加・面の移動の 3 つの経路で見る。
// どの形も、板で解いた結果を保存して開き直すと読み込みの検査が何も言わず、取り消し 1 回で元に戻る。
//
//   npx vitest run src/ui/consistency-binding.trim-until.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import {
  PROCESS_STATUS,
  createEditProposal,
  CONFLICT_KIND,
  conflictIdFor,
  type Conflict,
  type EditProposal,
  type ProcessResult,
  type Resolution,
} from '../domain/consistency/index';
import { buildSnapshot } from '../domain/editing/edit-flow';
import { moveVertexSet, planAggregateMove } from '../domain/editing/move';
import {
  FEATURE_KIND,
  createAggregateFeature,
  createLeafFeature,
  referencedVertexIds,
  type Feature,
  type LeafFeature,
} from '../domain/feature';
import { eachInOwnSeries } from '../domain/deletion/fixtures';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/consistency';
import { PARSE_OUTCOME, parseManifest } from '../domain/persistence/boundary';
import { manifestToProject, projectsEqual, serialize, type FeatureHistory } from '../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../domain/ring';
import { resolveLeafShape } from '../domain/hierarchy/resolve-shape';
import { detectTerminalOverlaps } from '../domain/spatial/overlap';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';
import { createLiveAddBinding, createLiveShapeEditBinding } from './consistency-binding';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import type { DomainRoot } from './consistency-context';
import { applyResolutionAt } from './consistency-resolution';
import { buildChangeStartIntent, buildDeleteAnchorIntent, type AnchorIntervalEditIntent } from './property/index';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { featuresAt, verticesAt } from './live-lookup';
import { applyToEnd, type ApplyingBinding } from '../test-support/apply-to-end';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const T = timePointYear(1000);

type Corner = readonly [lon: number, lat: number];
const box = (west: number, east: number, south = 0, north = 10): readonly Corner[] => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
];
const bodies = (p: string, corners: readonly Corner[]): readonly Vertex[] =>
  corners.map(([lon, lat], i) => createVertex(asVertexId(`${p}${String(i)}`), { lon, lat }));
const leaf = (id: string, parent?: string, corner = id.toLowerCase()): LeafFeature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`${id}の名`, 0, 9999),
    COLOR,
    createShape([
      createTerritoryRing(
        asRingId(`r-${id}`),
        [0, 1, 2, 3].map((i) => asVertexId(`${corner}${String(i)}`)),
      ),
    ]),
    parent === undefined ? {} : { parentId: asFeatureId(parent) },
  );
interface EntrySpec {
  /** 角の名前の頭。省けば地物の名前（どの年も同じ角）。 */
  readonly corner?: string;
  readonly year: number;
  readonly end?: number;
  /** 経度の幅 [西, 東]（緯度は 0〜10）。 */
  readonly lon: readonly [number, number];
  /** 緯度の幅 [南, 北]（省略は 0〜10）。 */
  readonly lat?: readonly [number, number];
}
const history = (owner: string, entries: readonly EntrySpec[]): FeatureHistory => ({
  featureId: asFeatureId(owner),
  series: {
    entries: entries.map((e) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`a-${owner}-${String(e.year)}`), {
          features: [leaf(owner, undefined, e.corner)] as readonly Feature[],
          vertices: createVertexStore(bodies(e.corner ?? owner.toLowerCase(), box(e.lon[0], e.lon[1], e.lat?.[0], e.lat?.[1]))),
        }),
        timePointYear(e.year),
        e.end === undefined ? null : timePointYear(e.end),
      ),
    ),
  },
});
const project = (histories: readonly FeatureHistory[]): DomainRoot => ({
  histories,
  settings: {
    calendarId: 'gregorian',
    gridSpacingDeg: 10,
    snapDistancePx: 50,
    autoColorDefault: true,
  },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  uiSettings: DEFAULT_UI_SETTINGS,
});
const access = (root: DomainRoot) => {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
  };
};
const loadIssues = (root: DomainRoot): readonly string[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => i.kind);

function reopened(root: DomainRoot): DomainRoot {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return manifestToProject(parsed.manifest);
}
/** その年のその地物の経度の幅（`西,東`）。存在しなければ空。 */
function lonAt(root: DomainRoot, id: string, year: number): string {
  const f = featuresAt(root, timePointYear(year)).find((x) => x.id === asFeatureId(id));
  if (f === undefined) return '';
  const store = verticesAt(root, timePointYear(year));
  const lons = referencedVertexIds(f).map((v) => getVertex(store, v)!.coordinate.lon);
  return `${String(Math.min(...lons))},${String(Math.max(...lons))}`;
}
const anchorYears = (root: DomainRoot, owner: string): readonly number[] =>
  root.histories.find((h) => h.featureId === asFeatureId(owner))!.series.entries.map((e) => e.start.year);

interface Binding<S> {
  readonly startProcess: (p: EditProposal<S>) => ProcessResult<DomainRoot>;
  readonly applyResolutionsWithProgressFor: ApplyingBinding<EditProposal<S>>['applyResolutionsWithProgressFor'];
}

/** 全部の組で `adjust` を削り、相手を残す方針。 */
const trimming = (conflicts: readonly Conflict[], adjust: string): readonly Resolution[] =>
  conflicts.map((c) => ({
    conflictId: c.id,
    priorityFeatureId: c.a.featureId === asFeatureId(adjust) ? c.b.featureId : c.a.featureId,
    adjustFeatureId: asFeatureId(adjust),
  }));

/** 板で `adjust` を削って確定し、開き直しと取り消し 1 回を確かめる。 */
function resolveTrimming<S>(
  root: DomainRoot,
  binding: Binding<S>,
  proposal: EditProposal<S>,
  adjust: string,
): DomainRoot {
  const first = binding.startProcess(proposal);
  if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${first.status}`);
  return checkedCommit(root, applyToEnd(binding, proposal)(trimming(first.conflicts, adjust)));
}
function checkedCommit(root: DomainRoot, done: ProcessResult<DomainRoot>): DomainRoot {
  if (done.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${done.status}`);
  expect(loadIssues(done.state)).toEqual([]);
  expect(loadIssues(reopened(done.state))).toEqual([]);
  const executed = done.command.execute(root).state;
  expect(executed).toBe(done.state);
  expect(projectsEqual(done.command.undo(executed).state, root)).toBe(true);
  return done.state;
}
function resolveInterval(root: DomainRoot, intent: AnchorIntervalEditIntent, adjust: string): DomainRoot {
  const binding = createLiveIntervalBinding(access(root));
  const begun = binding.start(intent);
  if (!begun.ok) throw new Error('組み立てが断った');
  if (begun.result.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${begun.result.status}`);
  return checkedCommit(root, applyToEnd(binding, begun.proposal)(trimming(begun.result.conflicts, adjust)));
}

function moveFace(root: DomainRoot, id: string, dLon: number) {
  const feature = featuresAt(root, T).find((f) => f.id === asFeatureId(id))!;
  const moved = moveVertexSet(new Set(referencedVertexIds(feature)), verticesAt(root, T), { dLon, dLat: 0 });
  return createEditProposal(feature.id, T, buildSnapshot({ feature, vertices: moved }));
}
function moveAggregate(root: DomainRoot, id: string, dLon: number) {
  const features = featuresAt(root, T);
  const plan = planAggregateMove(asFeatureId(id), features);
  const moved = moveVertexSet(plan.movingVertexIds, verticesAt(root, T), { dLon, dLat: 0 });
  const feature = features.find((f) => f.id === asFeatureId(id))!;
  return createEditProposal(feature.id, T, buildSnapshot({ feature, vertices: moved }));
}
const shapeBinding = (root: DomainRoot) => createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.FeatureMove);

describe('存続期間の編集: 削った面は、重なりの終わる年で元の形に戻る', () => {
  it('A の 1500 年の錨を消して 1500〜1800 年だけ B と重なる。A を残して B を削ると、B は 1800 年から元の形', () => {
    // `docs/現状.md` の B153 の手順の例。
    const root = project([
      history('A', [
        { year: 1000, lon: [0, 10] },
        { year: 1500, lon: [0, 4] },
        { year: 1800, lon: [0, 4] },
      ]),
      history('B', [{ year: 1500, lon: [5, 15] }]),
    ]);
    expect(loadIssues(root)).toEqual([]);
    const after = resolveInterval(root, buildDeleteAnchorIntent(asFeatureId('A'), asAnchorId('a-A-1500')), 'B');
    expect(lonAt(after, 'B', 1500)).toBe('10,15');
    expect(lonAt(after, 'B', 1700)).toBe('10,15');
    expect(lonAt(after, 'B', 1800)).toBe('5,15');
    expect(lonAt(after, 'B', 1900)).toBe('5,15');
    expect(anchorYears(after, 'B')).toEqual([1500, 1800]);
  });

  it('開始を 1100 年へ前へ動かし、相手が 1200 年で終わる。動かした面を削っても、1200 年からは元の形', () => {
    const root = project([
      history('B', [{ year: 1000, end: 1200, lon: [5, 15] }]),
      history('A', [{ year: 1500, lon: [0, 10] }]),
    ]);
    const intent = buildChangeStartIntent(asFeatureId('A'), asAnchorId('a-A-1500'), timePointYear(1100));
    const after = resolveInterval(root, intent, 'A');
    expect(lonAt(after, 'A', 1100)).toBe('0,5');
    expect(lonAt(after, 'A', 1200)).toBe('0,10');
    expect(lonAt(after, 'A', 1300)).toBe('0,10');
    expect(lonAt(after, 'A', 1600)).toBe('0,10');
    // 割るのは重なりの終わりの 1 か所だけ（元の開始の 1500 年に、同じ中身の錨を余計に挿さない）。
    expect(anchorYears(after, 'A')).toEqual([1100, 1200]);
  });
});

describe('追加: 削った面は、重なりの終わる年で元の形に戻る', () => {
  it('1500〜1700 年に居る X に重なる面を 1000 年に足し、足した面を削ると、1700 年からは足した形', () => {
    const root = project([history('X', [{ year: 1500, end: 1700, lon: [10, 20] }])]);
    const a = leaf('A');
    const proposal = createEditProposal(a.id, T, {
      feature: a,
      vertices: bodies('a', box(5, 15)),
      sharedCandidateIds: new Map<never, never>(),
    });
    const after = resolveTrimming(root, createLiveAddBinding(access(root)), proposal, 'A');
    expect(lonAt(after, 'A', 1000)).toBe('5,15');
    expect(lonAt(after, 'A', 1500)).toBe('5,10');
    expect(lonAt(after, 'A', 1700)).toBe('5,15');
    expect(lonAt(after, 'A', 1900)).toBe('5,15');
    expect(anchorYears(after, 'A')).toEqual([1000, 1500, 1700]);
  });
});

describe('全部覆われて存在しなくなった面は、残した面が縮む年から、覆われていない所で戻る（B661）', () => {
  // K は 1000 年に経度 0〜40、1300 年から 0〜30、1500 年から 0〜25。
  const shrinking = history('K', [
    { year: 1000, lon: [0, 40] },
    { year: 1300, lon: [0, 30] },
    { year: 1500, lon: [0, 25] },
  ]);

  it('追加: K の中に描いた面は、1300 年から経度 30〜35 で、1500 年から描いた形で存在する', () => {
    const root = project([shrinking]);
    const a = leaf('A');
    const proposal = createEditProposal(a.id, T, {
      feature: a,
      vertices: bodies('a', box(25, 35)),
      sharedCandidateIds: new Map<never, never>(),
    });
    const after = resolveTrimming(root, createLiveAddBinding(access(root)), proposal, 'A');
    expect(lonAt(after, 'A', 1000)).toBe('');
    expect(lonAt(after, 'A', 1299)).toBe('');
    expect(lonAt(after, 'A', 1300)).toBe('30,35');
    expect(lonAt(after, 'A', 1500)).toBe('25,35');
    expect(anchorYears(after, 'A')).toEqual([1300, 1500]);
  });

  it('存続期間の編集: 開始年を K に全部覆われる年へ変更した面は、1300 年から経度 30〜35 で存在する', () => {
    const root = project([shrinking, history('B', [{ year: 1500, lon: [25, 35] }])]);
    expect(loadIssues(root)).toEqual([]);
    const intent = buildChangeStartIntent(asFeatureId('B'), asAnchorId('a-B-1500'), timePointYear(1100));
    const after = resolveInterval(root, intent, 'B');
    expect(lonAt(after, 'B', 1100)).toBe('');
    expect(lonAt(after, 'B', 1299)).toBe('');
    expect(lonAt(after, 'B', 1300)).toBe('30,35');
    expect(lonAt(after, 'B', 1500)).toBe('25,35');
    expect(anchorYears(after, 'B')).toEqual([1300, 1500]);
  });

  it('面の移動: K の中へ動かした面は、1300 年から経度 30〜35 で、1500 年から動かした形で存在する', () => {
    const root = project([shrinking, history('B', [{ year: 1000, lon: [125, 135] }])]);
    const after = resolveTrimming(root, shapeBinding(root), moveFace(root, 'B', -100), 'B');
    expect(lonAt(after, 'B', 1000)).toBe('');
    expect(lonAt(after, 'B', 1300)).toBe('30,35');
    expect(lonAt(after, 'B', 1500)).toBe('25,35');
    expect(anchorYears(after, 'B')).toEqual([1300, 1500]);
  });
});

describe('多くの相手の重なりが、別々の年に終わる（B153 の GPT の審査）', () => {
  it('1 回の解決で収まる: 9 つの相手が 1600〜2400 年に順に終わっても、確定できて、それぞれの終わりで削りが止まる', () => {
    // A1〜A9 は 1500 年に始まり、1600〜2400 年に順に終わる。Ai は経度 [2i−1, 2i]・緯度 5〜15。1000 年に経度 0〜
    // 20・緯度 0〜10 の Z を足し、全部の組で Ai を残して Z を削る。修正前は、1 つ目の解決が 1600 年に挿入した
    // 戻しの錨で後の解決の削りが途切れ、検出のやり直しのたびに 1 つずつしか進まず、上限に達して拒否されていた。
    const partners = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) =>
      history(`A${String(i)}`, [{ year: 1500, end: 1500 + 100 * i, lon: [2 * i - 1, 2 * i], lat: [5, 15] }]),
    );
    const root = project(partners);
    expect(loadIssues(root)).toEqual([]);
    const z = leaf('Z');
    const proposal = createEditProposal(z.id, T, {
      feature: z,
      vertices: bodies('z', box(0, 20)),
      sharedCandidateIds: new Map<never, never>(),
    });
    const after = resolveTrimming(root, createLiveAddBinding(access(root)), proposal, 'Z');
    const vertexCount = (year: number): number =>
      referencedVertexIds(featuresAt(after, timePointYear(year)).find((f) => f.id === asFeatureId('Z'))!).length;
    expect(vertexCount(1000)).toBe(4);
    // 1500 年は 9 つの切り欠き（1 つに 4 頂点ずつ増える）。i 番目が終わるたびに 1 つずつ減る。
    for (let i = 0; i <= 9; i += 1) expect(vertexCount(1550 + 100 * i)).toBe(4 + 4 * (9 - i));
  });
});

describe('面の移動: 削った面は、重なりの終わる年で元の形に戻る', () => {
  it('動かした面を削る: 相手が 1700 年で終わるなら、1700 年からは動かした形', () => {
    const root = project([
      history('A', [{ year: 1000, lon: [0, 5] }]),
      history('X', [{ year: 1500, end: 1700, lon: [10, 15] }]),
    ]);
    const after = resolveTrimming(root, shapeBinding(root), moveFace(root, 'A', 8), 'A');
    expect(lonAt(after, 'A', 1000)).toBe('8,13');
    expect(lonAt(after, 'A', 1500)).toBe('8,10');
    expect(lonAt(after, 'A', 1700)).toBe('8,13');
    expect(anchorYears(after, 'A')).toEqual([1000, 1500, 1700]);
  });

  it('相手を削る: 動かした面が 1700 年の自分の錨で遠くへ移るなら、相手は 1700 年から元の形', () => {
    const root = project([
      history('A', [
        { year: 1000, lon: [0, 5] },
        { year: 1700, lon: [-60, -55] },
      ]),
      history('X', [{ year: 1500, lon: [10, 15] }]),
    ]);
    const after = resolveTrimming(root, shapeBinding(root), moveFace(root, 'A', 8), 'X');
    expect(lonAt(after, 'X', 1500)).toBe('13,15');
    expect(lonAt(after, 'X', 1700)).toBe('10,15');
    expect(lonAt(after, 'X', 2000)).toBe('10,15');
    expect(anchorYears(after, 'X')).toEqual([1500, 1700]);
  });

  it('重なりが途切れてまた始まる: 期間ごとに削り、どちらの期間の終わりでも元の形に戻る', () => {
    // X は 1000 年に A の動く先、1200 年に遠く、1500 年にまた動く先、1800 年にまた遠く。
    const root = project([
      history('A', [{ year: 1000, lon: [0, 5] }]),
      history('X', [
        { year: 1000, lon: [10, 15] },
        { year: 1200, lon: [100, 105] },
        { year: 1500, lon: [10, 15] },
        { year: 1800, lon: [100, 105] },
      ]),
    ]);
    const after = resolveTrimming(root, shapeBinding(root), moveFace(root, 'A', 8), 'A');
    expect(lonAt(after, 'A', 1000)).toBe('8,10');
    expect(lonAt(after, 'A', 1200)).toBe('8,13');
    expect(lonAt(after, 'A', 1500)).toBe('8,10');
    expect(lonAt(after, 'A', 1800)).toBe('8,13');
    expect(anchorYears(after, 'A')).toEqual([1000, 1200, 1500, 1800]);
  });

  it('集約地物の下位領域を削る: 下位領域の系列を重なりの終わる年で割り、その年からは動かした形', () => {
    const g = createAggregateFeature(asFeatureId('G'), createBasicAttributes('Gの名', 0, 9999), COLOR);
    // G の錨に A を並べて書き、A の自分の歴史の錨へ写す（ファイルを開いた後の形。B58）。
    const root = project(eachInOwnSeries([
      {
        featureId: asFeatureId('G'),
        series: {
          entries: [
            createAnchorEntry(
              createAnchor(asAnchorId('a-G-1000'), {
                features: [g, leaf('A', 'G')],
                vertices: createVertexStore(bodies('a', box(0, 5))),
              }),
              T,
              null,
            ),
          ],
        },
      },
      history('X', [{ year: 1500, end: 1700, lon: [10, 15] }]),
    ], calendar));
    expect(loadIssues(root)).toEqual([]);
    const after = resolveTrimming(root, shapeBinding(root), moveAggregate(root, 'G', 8), 'A');
    expect(lonAt(after, 'A', 1000)).toBe('8,13');
    expect(lonAt(after, 'A', 1500)).toBe('8,10');
    expect(lonAt(after, 'A', 1700)).toBe('8,13');
    expect(anchorYears(after, 'A')).toEqual([1000, 1500, 1700]);
    expect(anchorYears(after, 'G')).toEqual([1000]);
  });

  it('元の形に戻した年に別の相手が現れるなら、その年からはその相手で削る（戻した形を重なったまま確定しない）', () => {
    // X は 1500〜1700 年（10〜15）、Y は 1700 年から（12〜20）。動かした A（8〜13）はどちらにも重なる。
    const root = project([
      history('A', [{ year: 1000, lon: [0, 5] }]),
      history('X', [{ year: 1500, end: 1700, lon: [10, 15] }]),
      history('Y', [{ year: 1700, lon: [12, 20] }]),
    ]);
    expect(loadIssues(root)).toEqual([]);
    const after = resolveTrimming(root, shapeBinding(root), moveFace(root, 'A', 8), 'A');
    expect(lonAt(after, 'A', 1000)).toBe('8,13');
    expect(lonAt(after, 'A', 1500)).toBe('8,10');
    expect(lonAt(after, 'A', 1700)).toBe('8,12');
    expect(lonAt(after, 'A', 2000)).toBe('8,12');
  });

  it('同じ面を 2 つの相手で削り、終わる年が違う: どちらの順に削っても、それぞれの終わりで削りが止まる', () => {
    // 動かした A（8〜13）に、東の相手が 1500〜1800 年（11〜20）、西の相手が 1500〜1600 年（6〜9）で重なる。
    // 組は id の順に解くので、名前を入れ替えて、長く続く相手を先に削る順と後に削る順の両方を確認する。
    for (const [east, west] of [
      ['Y', 'Z'],
      ['Z', 'Y'],
    ] as const) {
      const longer = history(east, [{ year: 1500, end: 1800, lon: [11, 20] }]);
      const shorter = history(west, [{ year: 1500, end: 1600, lon: [6, 9] }]);
      // 系列の並びも名前の順に揃える（組を解く順が、名前と系列の並びのどちらで決まっても入れ替わる）。
      const root = project([
        history('A', [{ year: 1000, lon: [0, 5] }]),
        ...(east < west ? [longer, shorter] : [shorter, longer]),
      ]);
      expect(loadIssues(root)).toEqual([]);
      const binding = shapeBinding(root);
      const proposal = moveFace(root, 'A', 8);
      const first = binding.startProcess(proposal);
      if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(first.status);
      // 先に解く組が、長く続く相手か短い相手かを確かめる（この見本が両方の順を通ること）。
      expect(first.conflicts[0]!.id.endsWith(east < west ? east : west)).toBe(true);
      const after = resolveTrimming(root, binding, proposal, 'A');
      expect(lonAt(after, 'A', 1500)).toBe('9,11');
      expect(lonAt(after, 'A', 1600)).toBe('8,11');
      expect(lonAt(after, 'A', 1800)).toBe('8,13');
    }
  });
});

describe('板の 2 行をまとめて当てる: 残す側の面が別の行で削られるなら、先にその行を当てる（B481）', () => {
  /** その年のその地物の輪ごとの経度の幅（`西,東`。西から順）。 */
  const spansAt = (root: DomainRoot, id: string, year: number): readonly string[] => {
    const f = featuresAt(root, timePointYear(year)).find((x) => x.id === asFeatureId(id));
    if (f?.kind !== 'leaf') return [];
    const store = verticesAt(root, timePointYear(year));
    return f.shape.rings
      .map((ring) => ring.vertexIds.map((v) => getVertex(store, v)!.coordinate.lon))
      .map((lons): readonly [number, number] => [Math.min(...lons), Math.max(...lons)])
      .sort((a, b) => a[0] - b[0])
      .map(([west, east]) => `${String(west)},${String(east)}`);
  };
  const adding = (root: DomainRoot) => {
    const z = leaf('Z');
    const proposal = createEditProposal(z.id, timePointYear(1500), {
      feature: z,
      vertices: bodies('z', box(5, 20)),
      sharedCandidateIds: new Map<never, never>(),
    });
    const binding = createLiveAddBinding(access(root));
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${first.status}`);
    /** 組ごとに削る側の名前を選ぶ。 */
    return (adjustOf: (partner: string) => string): DomainRoot =>
      checkedCommit(
        root,
        applyToEnd(binding, proposal)(
          first.conflicts.map((c) => {
            const ids = [String(c.a.featureId), String(c.b.featureId)];
            const adjust = adjustOf(ids.find((id) => id !== 'Z')!);
            return {
              conflictId: c.id,
              adjustFeatureId: asFeatureId(adjust),
              priorityFeatureId: asFeatureId(ids.find((id) => id !== adjust)!),
            };
          }),
        ),
      );
  };

  // 西の面と東の面の境は 1000 年に経度 10、3000 年からは別の角で書いた 15。1500 年に、両方に重なる Z（5〜20）を描く。
  // 西の面とは Z を残し、東の面とは東の面を残す。組は id の順に並ぶので、名前を入れ替えて両方の順を確認する。
  it.each([
    ['A', 'B'],
    ['B', 'A'],
  ])('西の %s を Z で削り、Z を東の %s で削る: 3000 年に境が動いても、どの面のものでもない土地ができない', (west, east) => {
    const root = project([
      history(west, [{ year: 1000, end: 3000, lon: [0, 10] }, { year: 3000, lon: [0, 15], corner: 'west-late' }]),
      history(east, [{ year: 1000, end: 3000, lon: [10, 20] }, { year: 3000, lon: [15, 20], corner: 'east-late' }]),
    ]);
    expect(loadIssues(root)).toEqual([]);
    const after = adding(root)((partner) => (partner === west ? west : 'Z'));
    expect(spansAt(after, west, 1500)).toEqual(['0,5']);
    expect(spansAt(after, 'Z', 1500)).toEqual(['5,10']);
    expect(spansAt(after, east, 1500)).toEqual(['10,20']);
    // 直す前は、西の面が「東の面に削られる前の Z」の形で削られ、10〜15 が空いた。
    const covered = [west, 'Z', east].flatMap((id) => spansAt(after, id, 3000)).map((s) => s.split(',').map(Number));
    covered.sort((a, b) => a[0]! - b[0]!);
    expect(covered[0]![0]).toBe(0);
    expect(covered.at(-1)![1]).toBe(20);
    for (let i = 1; i < covered.length; i += 1) expect(covered[i]![0]).toBe(covered[i - 1]![1]);
  });

  it('1 つの年だけの行で、片どうしが 1 点で触れ合う面と重なるときも、飛ばさずに削る（B457）', () => {
    const shaped = (id: string, rings: readonly (readonly Corner[])[]): FeatureHistory => {
      const names = rings.map((_, i) => `${id.toLowerCase()}${String(i)}-`);
      const feature = createLeafFeature(
        asFeatureId(id),
        createBasicAttributes(`${id}の名`, 0, 9999),
        COLOR,
        createShape(rings.map((corners, i) =>
          createTerritoryRing(asRingId(`r-${id}${String(i)}`), bodies(names[i]!, corners).map((v) => v.id)))),
      );
      const vertices = createVertexStore(rings.flatMap((corners, i) => bodies(names[i]!, corners)));
      return {
        featureId: feature.id,
        series: { entries: [createAnchorEntry(createAnchor(asAnchorId(`a-${id}`), { features: [feature], vertices }), T, null)] },
      };
    };
    // A の西の片は B の中にある。A の 2 つの片は B の辺の上の 1 点で触れ合い、丸めた交わりには、そこで幅の無い片が出る。
    const crossing = 7.1428571;
    const root = project([
      shaped('A', [[[5, 0], [6, -2], [crossing, 0]], [[crossing, 0], [10, 0], [10, 5]]]),
      shaped('B', [[[6, -2], [10, 5], [10, 10], [0, 10], [5, 0]]]),
    ]);
    const conflict: Conflict = {
      id: conflictIdFor(asFeatureId('A'), asFeatureId('B')),
      kind: CONFLICT_KIND.TerminalOverlap,
      a: { featureId: asFeatureId('A'), displayName: 'Aの名' },
      b: { featureId: asFeatureId('B'), displayName: 'Bの名' },
      time: { kind: 'point', at: T },
      overlap: [],
    };
    const resolution = { conflictId: conflict.id, adjustFeatureId: asFeatureId('B'), priorityFeatureId: asFeatureId('A') };
    const next = applyResolutionAt(access(root), T)(root, conflict, resolution)!;
    const vertices = verticesAt(next, T);
    const shapes = featuresAt(next, T).flatMap((f) =>
      f.kind === FEATURE_KIND.Leaf ? [{ id: f.id, shape: resolveLeafShape(f.shape, vertices)! }] : []);
    expect(shapes).toHaveLength(2);
    expect(detectTerminalOverlaps(shapes)).toEqual([]);
  });
});
