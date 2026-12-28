// 存続期間の編集で、集約地物の延ばした期間を末端地物にする形（B74）を、確定の手続き（`createLiveIntervalBinding`）で
// 固定する。中核（`domain/affiliation/aggregate-leaf-period.ts`）の単体は形の作り方を見る。ここで見るのは、
//   - 確定の手続きが、吸着の書き置きが指す頂点 id を、末端地物の頂点に振らないこと（`snap-mark.ts` の約束。B213）、
//   - 末端地物にした区間（`leafPeriods`）を、画面の一番下の行のために返すこと、
//   - 末端地物にした区間がほかの末端地物と重なれば競合解決プロセスで止まり、解決の削りがその区間の中だけに効き、
//     取り消し 1 回で元に戻ること（B74-1 の審査が探針で確かめた形）。
//
//   npx vitest run src/ui/consistency-binding.b74-leaf-period.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry, resolveAt } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS } from '../domain/consistency/index';
import { FEATURE_KIND, createAggregateFeature, createLeafFeature, referencedVertexIds, type Feature } from '../domain/feature';
import { existenceIndexOf, existenceIntervals } from '../domain/hierarchy/existence';
import { asAnchorId, asFeatureId, asRingId, asVertexId, idToString } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/consistency';
import { PARSE_OUTCOME, parseManifest } from '../domain/persistence/boundary';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { manifestToProject, projectsEqual, serialize, type FeatureHistory } from '../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../domain/ring';
import type { SnapMark } from '../domain/snap-mark';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';
import { createLiveIntervalBinding, previewAnchorIntervalForRoot } from './consistency-interval-binding';
import type { DomainRoot } from './consistency-context';
import { buildChangeStartIntent, buildDeleteAnchorIntent, buildSetEndIntent, intervalRejectionMessage } from './property/index';
import { PROPERTY_STRINGS } from './property/messages';
import { formatTimePoint } from './timeline/time-display';
import { applyToEnd } from '../test-support/apply-to-end';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const Y = timePointYear;

type Corner = readonly [lon: number, lat: number];
const box = (west: number, east: number, south: number, north: number): readonly Corner[] => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
];
const bodies = (ids: readonly string[], corners: readonly Corner[]): readonly Vertex[] =>
  corners.map(([lon, lat], i) => createVertex(asVertexId(ids[i]!), { lon, lat }));
const leaf = (id: string, vertexIds: readonly string[], parent?: string): Feature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`${id}の名`, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertexIds.map(asVertexId))]),
    parent === undefined ? {} : { parentId: asFeatureId(parent) },
  );
interface EntrySpec {
  readonly year: number;
  readonly end?: number;
  readonly features: readonly Feature[];
  readonly vertices: readonly Vertex[];
}
const history = (owner: string, entries: readonly EntrySpec[]): FeatureHistory => ({
  featureId: asFeatureId(owner),
  series: {
    entries: entries.map((e) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`a-${owner}-${String(e.year)}`), {
          features: e.features,
          vertices: createVertexStore(e.vertices),
        }),
        Y(e.year),
        e.end === undefined ? null : Y(e.end),
      ),
    ),
  },
});
const project = (histories: readonly FeatureHistory[], snapMarks?: readonly SnapMark[]): DomainRoot => ({
  histories,
  settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  uiSettings: DEFAULT_UI_SETTINGS,
  ...(snapMarks === undefined ? {} : { snapMarks }),
});
const loadIssues = (root: DomainRoot): readonly string[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => i.kind);
function reopened(root: DomainRoot): DomainRoot {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return manifestToProject(parsed.manifest);
}
function bindingOf(root: DomainRoot) {
  let n = 0;
  return createLiveIntervalBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
  });
}

/** その年の地物 `id`（どの系列に居ても）。 */
function featureAt(root: DomainRoot, id: string, year: number): Feature | undefined {
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === asFeatureId(id));
    if (f !== undefined) return f;
  }
  return undefined;
}
/** その年の地物 `id` の経度の幅（`西,東`）。末端地物でなければ空。 */
function lonExtentAt(root: DomainRoot, id: string, year: number): string {
  const h = root.histories.find((x) => x.featureId === asFeatureId(id))!;
  const r = resolveAt(h.series, Y(year), calendar);
  if (r.kind !== 'present') return '';
  const f = r.entry.anchor.snapshot.features.find((x) => x.id === asFeatureId(id));
  if (f?.kind !== FEATURE_KIND.Leaf) return '';
  const lons = referencedVertexIds(f).map((v) => getVertex(r.entry.anchor.snapshot.vertices, v)!.coordinate.lon);
  return `${String(Math.min(...lons))},${String(Math.max(...lons))}`;
}
const leafVertexIds = (feature: Feature | undefined): readonly string[] => {
  if (feature?.kind !== FEATURE_KIND.Leaf) throw new Error('末端地物でない');
  return feature.shape.rings.flatMap((r) => r.vertexIds.map(idToString));
};

/**
 * 0 年に作った集約地物 F（ローマ帝国）と、0 年から F の下にある下位領域 a（経度 0〜10）・b（10〜20）。a と b は境の
 * 2 頂点を共有する。`extra` はほかの系列（重なる相手）。
 */
function federation(extra: readonly FeatureHistory[] = [], snapMarks?: readonly SnapMark[]): DomainRoot {
  const aIds = ['p0', 'p1', 'p2', 'p3'];
  const bIds = ['p1', 'p4', 'p5', 'p2'];
  return project(
    [
      history('F', [
        {
          year: 0,
          features: [
            createAggregateFeature(asFeatureId('F'), createBasicAttributes('ローマ帝国', 0, 9999), COLOR),
          ],
          vertices: [],
        },
      ]),
      history('a', [{ year: 0, features: [leaf('a', aIds, 'F')], vertices: bodies(aIds, box(0, 10, 0, 10)) }]),
      history('b', [{ year: 0, features: [leaf('b', bIds, 'F')], vertices: bodies(bIds, box(10, 20, 0, 10)) }]),
      ...extra,
    ],
    snapMarks,
  );
}
const moveFStartTo = (year: number) => buildChangeStartIntent(asFeatureId('F'), asAnchorId('a-F-0'), Y(year));

describe('確定の手続きは、末端地物の頂点に吸着の書き置きが指す id を振らない（B213 の約束。B74-2）', () => {
  it('書き置きの無い根で振られる id を書き置きに入れておくと、同じ編集はそれを避けて別の id を振る', () => {
    const plain = bindingOf(federation()).start(moveFStartTo(-100));
    if (!plain.ok || plain.result.status !== PROCESS_STATUS.Committed) throw new Error('確定しない');
    const minted = leafVertexIds(featureAt(plain.result.state, 'F', -50));
    expect(minted.length).toBeGreaterThan(0);

    // 振られた id を指す吸着の書き置き（指す頂点はもう無い。記録の中の id ではない）。
    const marks: SnapMark[] = minted.slice(0, 2).map((id, k) => ({ at: Y(500), from: asVertexId(id), to: asVertexId(`gone-${String(k)}`) }));
    const root = federation([], marks);
    const begun = bindingOf(root).start(moveFStartTo(-100));
    if (!begun.ok || begun.result.status !== PROCESS_STATUS.Committed) throw new Error('確定しない');
    const ids = leafVertexIds(featureAt(begun.result.state, 'F', -50));
    const marked = new Set(marks.flatMap((m) => [idToString(m.from), idToString(m.to)]));
    expect(ids.filter((id) => marked.has(id))).toEqual([]);
    expect(loadIssues(begun.result.state)).toEqual([]);
  });
});

describe('確定の手続きは、末端地物にした区間を返す（画面の一番下の行の材料。B74-2）', () => {
  it('開始を -100 年へ動かすと、-100〜0 年を 0 年の形の末端地物にしたと返し、確定は取り消し 1 回で戻る', () => {
    const root = federation();
    const begun = bindingOf(root).start(moveFStartTo(-100));
    if (!begun.ok) throw new Error('断った');
    expect(begun.result.status).toBe(PROCESS_STATUS.Committed);
    if (begun.result.status !== PROCESS_STATUS.Committed) return;
    expect(
      begun.leafPeriods.map((p) => [String(p.featureId), p.interval.start.year, p.interval.end?.year ?? null, p.source, p.shapeAt.year]),
    ).toEqual([['F', -100, 0, 'following', 0]]);
    const after = begun.result.state;
    expect(featureAt(after, 'F', -50)?.kind).toBe(FEATURE_KIND.Leaf);
    expect(featureAt(after, 'F', 50)?.kind).toBe(FEATURE_KIND.Aggregate);
    expect(lonExtentAt(after, 'F', -50)).toBe('0,20');
    expect(checkBeforeSave(after, calendar)).toEqual([]);
    expect(loadIssues(reopened(after))).toEqual([]);
    expect(begun.result.command.undo(after).state).toBe(root);
  });
});

describe('末端地物にした区間がほかの末端地物と重なると、競合解決プロセスで止まる（B74-2）', () => {
  // x は -500〜0 年の、経度 15〜25 の末端地物（F の下位領域ではない）。F の開始を -100 年へ動かすと、-100〜0 年の
  // F の末端地物（0〜20）と 15〜20 で重なる。
  const xIds = ['x0', 'x1', 'x2', 'x3'];
  const withX = (): DomainRoot =>
    federation([history('x', [{ year: -500, end: 0, features: [leaf('x', xIds)], vertices: bodies(xIds, box(15, 25, 0, 10)) }])]);

  /**
   * ダイアログで `priority` を残し `adjust` を削って確定したルート。開き直しても検査で何も指摘されず、取り消し 1 回で
   * 戻ることも確認する。
   */
  function resolvedKeeping(priority: string, adjust: string): { readonly root: DomainRoot; readonly after: DomainRoot } {
    const root = withX();
    expect(loadIssues(root)).toEqual([]);
    const binding = bindingOf(root);
    const begun = binding.start(moveFStartTo(-100));
    if (!begun.ok) throw new Error(`断った: ${begun.reason.code}`);
    expect(begun.result.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (begun.result.status !== PROCESS_STATUS.ConflictsPending) throw new Error('板が出ない');
    expect(begun.result.conflicts.map((c) => c.id)).toEqual(['F__x']);
    expect(begun.leafPeriods.map((p) => p.interval.start.year)).toEqual([-100]);
    const done = applyToEnd(binding, begun.proposal)(
      begun.result.conflicts.map((c) => ({
        conflictId: c.id,
        priorityFeatureId: asFeatureId(priority),
        adjustFeatureId: asFeatureId(adjust),
      })),
    );
    if (done.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${done.status}`);
    expect(loadIssues(done.state)).toEqual([]);
    expect(checkBeforeSave(done.state, calendar)).toEqual([]);
    expect(loadIssues(reopened(done.state))).toEqual([]);
    expect(projectsEqual(done.command.undo(done.state).state, root)).toBe(true);
    return { root, after: done.state };
  }

  it('F を残すと、x は末端地物にした区間（-100〜0 年）の中だけ削られ、それより前の年の x は変わらない', () => {
    const { after } = resolvedKeeping('F', 'x');
    expect(lonExtentAt(after, 'x', -200)).toBe('15,25');
    expect(lonExtentAt(after, 'x', -50)).toBe('20,25');
    expect(lonExtentAt(after, 'F', -50)).toBe('0,20');
    expect(featureAt(after, 'F', 50)?.kind).toBe(FEATURE_KIND.Aggregate);
  });

  it('x を残すと、F の末端地物だけが削られ、0 年からの F（集約地物）と下位領域 a・b は変わらない', () => {
    const { root, after } = resolvedKeeping('x', 'F');
    expect(lonExtentAt(after, 'F', -50)).toBe('0,15');
    expect(lonExtentAt(after, 'x', -50)).toBe('15,25');
    expect(lonExtentAt(after, 'x', -200)).toBe('15,25');
    expect(featureAt(after, 'F', 50)?.kind).toBe(FEATURE_KIND.Aggregate);
    for (const id of ['a', 'b']) {
      expect(after.histories.find((h) => h.featureId === asFeatureId(id))).toBe(
        root.histories.find((h) => h.featureId === asFeatureId(id)),
      );
    }
  });
});

describe('末端地物にした区間へ集約地物の歴史の錨を広げる編集は、確定の手続きが断り、理由の文で年を言う（B74 の直し残し 6-d）', () => {
  // 最初の操作（開始年を -100 年へ動かす）で -100〜0 年が末端地物になった後、すぐ次の操作で、0 年からの
  // 集約地物の歴史の錨の開始年を -50 年へ動かす。修正前は確定し、-50〜0 年が下位領域の無い
  // 集約地物になっていた。
  it('集約地物の歴史の錨の開始を -50 年へ動かすと断り、記録は変わらない', () => {
    const first = bindingOf(federation()).start(moveFStartTo(-100));
    if (!first.ok || first.result.status !== PROCESS_STATUS.Committed) throw new Error('確定しない');
    const after1 = first.result.state;
    const fHistory = after1.histories.find((h) => h.featureId === asFeatureId('F'))!;
    const aggregateAnchor = fHistory.series.entries.find((e) =>
      e.anchor.snapshot.features.some((f) => f.id === asFeatureId('F') && f.kind === FEATURE_KIND.Aggregate),
    )!;
    expect(aggregateAnchor.start.year).toBe(0);
    const second = bindingOf(after1).start(buildChangeStartIntent(asFeatureId('F'), aggregateAnchor.anchor.id, Y(-50)));
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.reason).toEqual({ code: 'aggregateWithoutChildren', from: Y(-50) });
    expect(intervalRejectionMessage(second.reason)).toBe(
      `${PROPERTY_STRINGS.intervalEditFailedPrefix}${PROPERTY_STRINGS.intervalAggregateWithoutChildren(formatTimePoint(Y(-50)), 'その年')}`,
    );
    // 最初の一手の後の記録は、保存の前の確認も開き直しの検査も何も言わないまま。
    expect(checkBeforeSave(after1, calendar)).toEqual([]);
    expect(loadIssues(reopened(after1))).toEqual([]);
  });
  it('終わりの側: 末端地物にした区間（500 年から）の歴史の錨を消すと、確定し、500 年から存在しない（B259）', () => {
    // F（0 年からの集約地物）と a・b（0 年から 500 年まで F の下）。F の終わりを 900 年へ延ばすと 500 年から末端地物として続く。
    const aIds = ['p0', 'p1', 'p2', 'p3'];
    const bIds = ['p1', 'p4', 'p5', 'p2'];
    const root = project([
      history('F', [
        {
          year: 0,
          end: 500,
          features: [
            createAggregateFeature(asFeatureId('F'), createBasicAttributes('ローマ帝国', 0, 9999), COLOR),
          ],
          vertices: [],
        },
      ]),
      history('a', [{ year: 0, end: 500, features: [leaf('a', aIds, 'F')], vertices: bodies(aIds, box(0, 10, 0, 10)) }]),
      history('b', [{ year: 0, end: 500, features: [leaf('b', bIds, 'F')], vertices: bodies(bIds, box(10, 20, 0, 10)) }]),
    ]);
    const first = bindingOf(root).start(buildSetEndIntent(asFeatureId('F'), asAnchorId('a-F-0'), Y(900)));
    if (!first.ok || first.result.status !== PROCESS_STATUS.Committed) throw new Error('確定しない');
    const after1 = first.result.state;
    expect(featureAt(after1, 'F', 600)?.kind).toBe(FEATURE_KIND.Leaf);
    const leafAnchor = after1.histories
      .find((h) => h.featureId === asFeatureId('F'))!
      .series.entries.find((e) => e.start.year === 500)!;
    const intent = buildDeleteAnchorIntent(asFeatureId('F'), leafAnchor.anchor.id);
    expect(previewAnchorIntervalForRoot(after1, intent).ok).toBe(true);
    const second = bindingOf(after1).start(intent);
    if (!second.ok || second.result.status !== PROCESS_STATUS.Committed) throw new Error('確定しない');
    const after2 = second.result.state;
    expect(featureAt(after2, 'F', 499)?.kind).toBe(FEATURE_KIND.Aggregate);
    expect(existenceIntervals(existenceIndexOf(after2.histories, calendar), asFeatureId('F'))).toEqual([{ start: Y(0), end: Y(500) }]);
    expect(checkBeforeSave(after2, calendar)).toEqual([]);
    expect(loadIssues(reopened(after2))).toEqual([]);
  });
});

it('V3: 終了を延ばすと、新しくできた末端地物の期間の中だけ競合を解く', () => {
  const ids = ['x0', 'x1', 'x2', 'x3'];
  const original = federation();
  const x = history('x', [
    { year: 500, end: 900, features: [leaf('x', ids)], vertices: bodies(ids, box(15, 25, 0, 10)) },
  ]);
  const root = {
    ...original,
    histories: [...original.histories.map((h) => ({
      ...h,
      series: { ...h.series, entries: h.series.entries.map((e) => ({ ...e, end: Y(500) })) },
    })), x],
  };
  expect(loadIssues(root)).toEqual([]);
  const binding = bindingOf(root);
  const before = reopened(root);
  const intent = buildSetEndIntent(asFeatureId('F'), asAnchorId('a-F-0'), Y(700));
  const begun = binding.start(intent);
  if (!begun.ok || begun.result.status !== PROCESS_STATUS.ConflictsPending) throw new Error('板が出ない');
  expect(begun.result.conflicts.map((c) => c.id)).toEqual(['F__x']);
  expect(begun.leafPeriods.map((p) => [p.interval.start.year, p.interval.end?.year])).toEqual([[500, 700]]);
  // Cancel (do not apply): the pending proposal alone cannot modify the loaded state.
  expect(projectsEqual(root, before)).toBe(true);
  const done = applyToEnd(binding, begun.proposal)([{
    conflictId: begun.result.conflicts[0]!.id,
    priorityFeatureId: asFeatureId('F'),
    adjustFeatureId: asFeatureId('x'),
  }]);
  if (done.status !== PROCESS_STATUS.Committed) throw new Error('確定しない');
  const after = reopened(done.state);
  expect(loadIssues(after)).toEqual([]);
  expect(checkBeforeSave(done.state, calendar)).toEqual([]);
  expect(featureAt(after, 'F', 499)?.kind).toBe(FEATURE_KIND.Aggregate);
  expect(lonExtentAt(after, 'F', 500)).toBe('0,20');
  expect(lonExtentAt(after, 'F', 699)).toBe('0,20');
  expect(featureAt(after, 'F', 700)).toBeUndefined();
  expect(lonExtentAt(after, 'x', 500)).toBe('20,25');
  expect(lonExtentAt(after, 'x', 699)).toBe('20,25');
  expect(lonExtentAt(after, 'x', 700)).toBe('15,25');
  expect(lonExtentAt(after, 'x', 899)).toBe('15,25');
  for (const id of ['a', 'b']) {
    expect(done.state.histories.find((h) => h.featureId === asFeatureId(id))).toBe(
      root.histories.find((h) => h.featureId === asFeatureId(id)),
    );
  }
  expect(projectsEqual(done.command.undo(done.state).state, root)).toBe(true);
});
