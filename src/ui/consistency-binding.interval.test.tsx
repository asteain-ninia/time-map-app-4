// 存続期間の編集を、ほかの編集と同じ確定の手続きに通す（`docs/現状.md` の B131）。
//
// 存続期間の編集（終わりを外して伸ばす・開始を前へ動かす・後の錨を消して前の錨を伸ばす・終わりを後へ延ばす）は
// 形を書き換えないが、地物が存在する年が変わるので、その年に別の面と重なったり、同じ頂点 id を別の座標で持つ地物と
// 並んだりする。直す前は確定の手続きを通らず、そのまま確定して、開き直すと読み込みの検査が言っていた。
//
// 各形で、まず組み立てだけ（`previewAnchorIntervalForRoot`）だと読み込みの検査が言うことを確かめ
// （見本が本当にその形であることの確かめ）、次に確定の手続き（`createLiveIntervalBinding`）が
// 重なりなら板で止め、座標の食い違いなら断ることを見る。板で解いた結果は、保存して開き直しても検査が
// 何も言わず、取り消し 1 回で元に戻る。
//
//   npx vitest run src/ui/consistency-binding.interval.test.tsx

import { describe, expect, it } from 'vitest';

import { effectiveStateAt } from '../domain/promotion/materialize-over-time';
import { existingSliceAt, recordedSliceAt } from '../domain/hierarchy/existence';
import { effectiveParentId } from '../domain/hierarchy/effective-parent';
import { createAnchor } from '../domain/anchor';
import { createAnchorEntry, resolveAt } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { deriveSelectedColor } from '../domain/coloring/index';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import {
  createAggregateFeature,
  createLeafFeature,
  referencedVertexIds,
  isAreaFeature,
  type Feature,
  type LeafFeature,
} from '../domain/feature';
import { aggregate, eachInOwnSeries, leafTile } from '../domain/deletion/fixtures';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { checkConsistency, INCONSISTENCY } from '../domain/persistence/consistency';
import { PARSE_OUTCOME, parseManifest } from '../domain/persistence/boundary';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { manifestToProject, projectsEqual, serialize, type FeatureHistory } from '../domain/persistence/serialize';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear, timePointYearMonth, type TimePoint } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';
import { createLiveShapeEditBinding } from './consistency-binding';
import {
  createLiveIntervalBinding,
  previewAnchorIntervalForRoot,
  type RecordEditStep,
} from './consistency-interval-binding';
import { maybeComposeAutoRecolor } from './coloring/recolor-binding';
import type { DomainRoot } from './consistency-context';
import { UI_COMMAND_LABEL } from './shell/command-result';
import {
  buildChangeStartIntent,
  buildDeleteAnchorIntent,
  buildEndHereIntent,
  buildSetEndIntent,
  intervalRejectionMessage,
  type AnchorIntervalEditIntent,
  type PropertyEditValues,
} from './property/index';
import { valuesFromFeature } from './property/edit-intent';
import { featureByIdAt, featuresAt } from './live-lookup';
import { CONSISTENCY_BINDING_TEXT } from './strings';
import { applyToEnd } from '../test-support/apply-to-end';
import { childIdsIn } from '../domain/hierarchy/fixtures-existence';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

type Corner = readonly [lon: number, lat: number];
const box = (west: number, east: number, south: number, north: number): readonly Corner[] => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
];
/** 角の並びを頂点の体にする。`ids` を渡すとその id を使う（共有頂点を作るため）。 */
const bodies = (p: string, corners: readonly Corner[], ids?: readonly string[]): readonly Vertex[] =>
  corners.map(([lon, lat], i) => createVertex(asVertexId(ids?.[i] ?? `${p}${String(i)}`), { lon, lat }));
const leaf = (id: string, vertexIds: readonly string[], parent?: string): LeafFeature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`${id}の名`, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertexIds.map(asVertexId))]),
    parent === undefined ? {} : { parentId: asFeatureId(parent) },
  );
const ids4 = (p: string): readonly string[] => [0, 1, 2, 3].map((i) => `${p}${String(i)}`);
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
const anchorOf = (owner: string, year: number) => asAnchorId(`a-${owner}-${String(year)}`);
const loadIssues = (root: DomainRoot): readonly string[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => i.kind);

/** 保存して開き直した形（保存の形式を往復させる）。 */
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
/** 組み立てだけで確定した形（直す前の確定と同じ）。 */
function builtOnly(root: DomainRoot, intent: AnchorIntervalEditIntent): DomainRoot {
  const built = previewAnchorIntervalForRoot(root, intent);
  if (!built.ok) throw new Error(`組み立てが断った: ${built.reason.code}`);
  return built.finalState;
}
function started(root: DomainRoot, intent: AnchorIntervalEditIntent) {
  const started = bindingOf(root).start(intent);
  if (!started.ok) throw new Error(`組み立てが断った: ${started.reason.code}`);
  return started;
}
const yearsOf = (times: readonly TimePoint[] | undefined): readonly number[] => (times ?? []).map((t) => t.year);

// --- 見本 -------------------------------------------------------------------
// A は経度 0〜10、B は 5〜15 で、存在する年が重なれば重なる。

/** (1) A は 1000〜1200 年、B は 1500 年から。A の終わりを外すと 1500 年から重なる。 */
const extendRoot = (): DomainRoot =>
  project([
    history('A', [{ year: 1000, end: 1200, features: [leaf('A', ids4('a'))], vertices: bodies('a', box(0, 10, 0, 10)) }]),
    history('B', [{ year: 1500, features: [leaf('B', ids4('b'))], vertices: bodies('b', box(5, 15, 0, 10)) }]),
  ]);
const extendIntent = buildSetEndIntent(asFeatureId('A'), anchorOf('A', 1000), null);

/** (2) B は 1000〜1200 年、A は 1500 年から。A の開始を 1100 年へ動かすと 1100〜1200 年に重なる。 */
const earlierRoot = (): DomainRoot =>
  project([
    history('B', [{ year: 1000, end: 1200, features: [leaf('B', ids4('b'))], vertices: bodies('b', box(5, 15, 0, 10)) }]),
    history('A', [{ year: 1500, features: [leaf('A', ids4('a'))], vertices: bodies('a', box(0, 10, 0, 10)) }]),
  ]);
const earlierIntent = buildChangeStartIntent(asFeatureId('A'), anchorOf('A', 1500), timePointYear(1100));

/** (3) A は 1000 年に 0〜10、1500 年に 0〜4 へ縮む。B は 1500 年から。1500 年の錨を消すと 1000 年の形が続いて重なる。 */
const deleteLaterRoot = (): DomainRoot =>
  project([
    history('A', [
      { year: 1000, features: [leaf('A', ids4('a'))], vertices: bodies('a', box(0, 10, 0, 10)) },
      { year: 1500, features: [leaf('A', ids4('a'))], vertices: bodies('a', box(0, 4, 0, 10)) },
    ]),
    history('B', [{ year: 1500, features: [leaf('B', ids4('b'))], vertices: bodies('b', box(5, 15, 0, 10)) }]),
  ]);
const deleteLaterIntent = buildDeleteAnchorIntent(asFeatureId('A'), anchorOf('A', 1500));
/**
 * (3') (3) と同じだが、B は 1700 年から現れる。消した歴史の錨の年（1500 年）には重ならず、直前の歴史の錨が続いた
 * 先の 1700 年で重なる。直前の歴史の錨は、歴史の錨・開始・終わりの各欄は同じまま、次の歴史の錨が無くなって有効な
 * 区間だけが延びる。
 */
const deleteLaterFarRoot = (): DomainRoot =>
  project([
    history('A', [
      { year: 1000, features: [leaf('A', ids4('a'))], vertices: bodies('a', box(0, 10, 0, 10)) },
      { year: 1500, features: [leaf('A', ids4('a'))], vertices: bodies('a', box(0, 4, 0, 10)) },
    ]),
    history('B', [{ year: 1700, features: [leaf('B', ids4('b'))], vertices: bodies('b', box(5, 15, 0, 10)) }]),
  ]);

/**
 * (4) L（0〜10）と M（10〜20）は辺の頂点 p・q を共有する。L は 1000〜1400 年。M は 1500 年に p を
 * (10,0) から (12,0) へ動かす（重ならない向き）。L の終わりを 1700 年へ延ばすと、1500 年に同じ p を
 * L は (10,0)、M は (12,0) で持つ（`docs/現状.md` の B131 の 2026-11-08 の追記の形）。
 */
const L_IDS = ['l0', 'p', 'q', 'l3'];
const M_IDS = ['p', 'm1', 'm2', 'q'];
const divergeRoot = (): DomainRoot =>
  project([
    history('L', [{ year: 1000, end: 1400, features: [leaf('L', L_IDS)], vertices: bodies('l', box(0, 10, 0, 10), L_IDS) }]),
    history('M', [
      { year: 1000, features: [leaf('M', M_IDS)], vertices: bodies('m', box(10, 20, 0, 10), M_IDS) },
      {
        year: 1500,
        features: [leaf('M', M_IDS)],
        vertices: bodies('m', [[12, 0], [20, 0], [20, 10], [10, 10]], M_IDS),
      },
    ]),
  ]);
const divergeIntent = buildSetEndIntent(asFeatureId('L'), anchorOf('L', 1000), timePointYear(1700));

const OVERLAP_FORMS = [
  { name: '終わりを外して、後の年に現れる面まで伸ばす', root: extendRoot, intent: extendIntent, years: [1500] },
  { name: '開始を前へ動かして、別の面が存在する年へ入れる', root: earlierRoot, intent: earlierIntent, years: [1100] },
  { name: '後の錨を消して、前の錨を後の面の年まで伸ばす', root: deleteLaterRoot, intent: deleteLaterIntent, years: [1500] },
  {
    name: '後の錨を消して、前の錨を、もっと後に現れる面の年まで伸ばす',
    root: deleteLaterFarRoot,
    intent: deleteLaterIntent,
    years: [1700],
  },
] as const;

describe('B309: 後の年に戻る国は、連合の下位領域にも戻る', () => {
  it('全期間削除で空いた間だけ国が連合の下位領域に数えられず、後の所属変更を保つ', async () => {
    const { createDeleteFeatureCommandForRoot } = await import('./delete-feature-command');
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 20, 0, 10, 10, 'P');
    const e = leafTile('E', 40, 0, 10, 10, 'Q');
    const f = leafTile('F', 60, 0, 10, 10, 'Q');
    const aggregateUnder = (id: string, parentId: string) =>
      ({ ...aggregate(id), parentId: asFeatureId(parentId) });
    const seed = reopened(project([
      history('U', [
        { year: 1000, features: [aggregate('U')], vertices: [] },
        { year: 2600, features: [aggregate('U')], vertices: [] },
      ]),
      history('P', [
        { year: 1000, features: [aggregateUnder('P', 'U')], vertices: [] },
        { year: 2600, features: [aggregate('P')], vertices: [] },
      ]),
      history('Q', [{ year: 1000, features: [aggregateUnder('Q', 'U')], vertices: [] }]),
      ...[a, b, e, f].map(({ feature, vertices }) => history(feature.id, [{ year: 1000, features: [feature], vertices }])),
    ]));
    expect(loadIssues(seed)).toEqual([]);
    const shifted = started(seed, buildChangeStartIntent(asFeatureId('E'), anchorOf('E', 1000), timePointYear(2000)));
    if (shifted.result.status !== PROCESS_STATUS.Committed) throw new Error(shifted.result.status);
    const before = reopened(shifted.result.state);
    expect(loadIssues(before)).toEqual([]);
    const deletion = createDeleteFeatureCommandForRoot(before, asFeatureId('F'));
    if (deletion === null) throw new Error('削除できない');
    const after = deletion.execute(before).state;
    // 記録（U と Q の記録）は切らない。Q の存在しない年は、存在する地物の並びで見る。
    const liveAt = (id: string, year: number) =>
      featuresAt(after, timePointYear(year)).find((feature) => feature.id === asFeatureId(id));
    const liveChildrenOfU = (year: number) =>
      featuresAt(after, timePointYear(year)).filter((feature) => feature.parentId === asFeatureId('U')).map((feature) => String(feature.id)).sort();
    const recordedChildrenOfU = (year: number) =>
      childIdsIn(recordedSliceAt(after.histories, timePointYear(year), calendar).features, asFeatureId('U')).map(String).sort();
    expect(liveAt('Q', 1999)).toBeUndefined();
    expect(liveAt('Q', 2000)?.parentId).toBe(asFeatureId('U'));
    expect(liveChildrenOfU(1999)).toEqual(['P']);
    expect(liveChildrenOfU(2000)).toEqual(['P', 'Q']);
    expect(liveChildrenOfU(2600)).toEqual(['Q']);
    expect(recordedChildrenOfU(1999)).toEqual(['P', 'Q']);
    expect(recordedChildrenOfU(2000)).toEqual(['P', 'Q']);
    expect(recordedChildrenOfU(2600)).toEqual(['Q']);
    expect(loadIssues(reopened(after))).toEqual([]);
    expect(checkBeforeSave(after, calendar)).toEqual([]);
    const undone = deletion.undo(after).state;
    expect(projectsEqual(undone, before)).toBe(true);
    expect(projectsEqual(deletion.execute(undone).state, after)).toBe(true);
  });
});


describe('見本の確かめ: 組み立てだけでは、開き直すと読み込みの検査が言う（直す前の確定）', () => {
  for (const form of OVERLAP_FORMS) {
    it(`重なり: ${form.name}`, () => {
      const root = form.root();
      expect(loadIssues(root)).toEqual([]);
      expect(loadIssues(builtOnly(root, form.intent))).toContain(INCONSISTENCY.TerminalExclusion);
    });
  }
  it('座標の食い違い: 終わった地物の終わりを、隣が共有頂点を動かした年より後へ延ばす', () => {
    const root = divergeRoot();
    expect(loadIssues(root)).toEqual([]);
    expect(loadIssues(builtOnly(root, divergeIntent))).toContain(INCONSISTENCY.VertexCoordinateDivergence);
  });
});

describe('存続期間の編集は、後の年の重なりで板を出す（B131）', () => {
  for (const form of OVERLAP_FORMS) {
    it(`${form.name}: 重なりを見つけた年で止まる`, () => {
      const root = form.root();
      const { result } = started(root, form.intent);
      expect(result.status).toBe(PROCESS_STATUS.ConflictsPending);
      if (result.status !== PROCESS_STATUS.ConflictsPending) return;
      expect(result.conflicts.map((c) => c.id)).toEqual(['A__B']);
      expect(yearsOf(result.conflicts[0]!.slices)).toEqual(form.years);
    });
  }

  /** 画面で優先を選んで確定し、保存して開き直しても検査で何も検出されず、取り消し 1 回で戻ることを確認する。 */
  const resolveAndCheck = (
    root: DomainRoot,
    intent: AnchorIntervalEditIntent,
    priority: FeatureId,
    adjust: FeatureId,
  ): DomainRoot => {
    const binding = bindingOf(root);
    const begun = binding.start(intent);
    if (!begun.ok) throw new Error('組み立てが断った');
    const { result, proposal } = begun;
    if (result.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${result.status}`);
    const done: ProcessResult<DomainRoot> = applyToEnd(binding, proposal)(
      result.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: priority, adjustFeatureId: adjust })),
    );
    if (done.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${done.status}`);
    expect(loadIssues(done.state)).toEqual([]);
    expect(loadIssues(reopened(done.state))).toEqual([]);
    // 取り消し 1 回で元の根に戻る（1 つの取り消し単位）。
    const executed = done.command.execute(root).state;
    expect(executed).toBe(done.state);
    expect(projectsEqual(done.command.undo(executed).state, root)).toBe(true);
    return done.state;
  };

  for (const form of OVERLAP_FORMS) {
    it(`${form.name}: 伸ばした面を削っても、相手を削っても、開き直して検査が何も言わない`, () => {
      resolveAndCheck(form.root(), form.intent, asFeatureId('B'), asFeatureId('A'));
      resolveAndCheck(form.root(), form.intent, asFeatureId('A'), asFeatureId('B'));
    });
  }

  it('削りは重なりを見つけた年から効く: 伸ばした面の前の年の形は変わらない', () => {
    const after = resolveAndCheck(extendRoot(), extendIntent, asFeatureId('B'), asFeatureId('A'));
    const a = after.histories.find((h) => h.featureId === asFeatureId('A'))!;
    expect(a.series.entries.map((e) => [e.start.year, e.end?.year ?? null])).toEqual([
      [1000, null],
      [1500, null],
    ]);
    const at1200 = resolveAt(a.series, timePointYear(1200), calendar);
    expect(at1200.kind === 'present' && at1200.entry.anchor.id).toBe(anchorOf('A', 1000));
  });

  it('前から重なっている年の形は削らない: 前へ動かした分だけを削る', () => {
    const root = project([
      history('B', [{ year: 1000, features: [leaf('B', ids4('b'))], vertices: bodies('b', box(5, 15, 0, 10)) }]),
      history('A', [{ year: 1500, features: [leaf('A', ids4('a'))], vertices: bodies('a', box(0, 10, 0, 10)) }]),
    ]);
    const binding = bindingOf(root);
    const begun = binding.start(earlierIntent);
    if (!begun.ok || begun.result.status !== PROCESS_STATUS.ConflictsPending) throw new Error('板が出ない');
    const result = applyToEnd(binding, begun.proposal)(begun.result.conflicts.map((c) => ({
      conflictId: c.id, priorityFeatureId: asFeatureId('B'), adjustFeatureId: asFeatureId('A'),
    })));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
    const at = (year: number) => effectiveStateAt(result.state, timePointYear(year), calendar)
      .features.find((f) => f.id === asFeatureId('A'));
    expect(at(1500)).toEqual(effectiveStateAt(root, timePointYear(1500), calendar).features.find((f) => f.id === asFeatureId('A')));
    expect(at(1100)).not.toEqual(at(1500));
  });

  it('重ならない伸ばしは、板を出さずに確定する', () => {
    const root = project([
      history('A', [{ year: 1000, end: 1200, features: [leaf('A', ids4('a'))], vertices: bodies('a', box(0, 10, 0, 10)) }]),
      history('B', [{ year: 1500, features: [leaf('B', ids4('b'))], vertices: bodies('b', box(20, 30, 0, 10)) }]),
    ]);
    const { result } = started(root, extendIntent);
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    expect(loadIssues(reopened(result.state))).toEqual([]);
    expect(projectsEqual(result.command.undo(result.state).state, root)).toBe(true);
  });

  it('前からある別の組の重なりでは止めない', () => {
    // C と D は前から重なっている（A とは遠い）。A を伸ばしても、増えた重なりではないので止めない。
    const root = project([
      history('A', [{ year: 1000, end: 1200, features: [leaf('A', ids4('a'))], vertices: bodies('a', box(0, 10, 0, 10)) }]),
      history('C', [{ year: 1000, features: [leaf('C', ids4('c'))], vertices: bodies('c', box(50, 60, 0, 10)) }]),
      history('D', [{ year: 1000, features: [leaf('D', ids4('d'))], vertices: bodies('d', box(55, 65, 0, 10)) }]),
    ]);
    expect(started(root, extendIntent).result.status).toBe(PROCESS_STATUS.Committed);
  });

  it('終わらせる（「この年で終了する」）は、重なりを増やさないので板を出さない', () => {
    const root = deleteLaterRoot();
    const intent = buildEndHereIntent(asFeatureId('A'), anchorOf('A', 1000), timePointYear(1200));
    const { result } = started(root, intent);
    expect(result.status).toBe(PROCESS_STATUS.Committed);
  });
});

describe('B322: 存続期間の編集で持ち越した既存の折り返し', () => {
  const outside = {
    cross: [[0, 0], [25, 0], [25, 18], [0, 18], [-5, 5], [-5, 12]],
    spike: [[0, 0], [25, 0], [25, 18], [0, 18], [0, 8], [-5, 8], [0, 8]],
    hole: box(0, 25, 0, 18),
  } as const;
  const hole = bodies('hole', [[2, 2], [5, 5], [5, 2], [2, 5]]);
  const q = leaf('Q', ids4('Q'));
  const qv = bodies('Q', box(20, 40, 0, 20));

  it.each([
    { form: 'cross', start: false, gap: false, priority: 'Q', restored: 2800 },
    { form: 'spike', start: false, gap: false, priority: 'Q', restored: 2800 },
    { form: 'hole', start: false, gap: false, priority: 'Q', restored: 2800 },
    { form: 'cross', start: false, gap: true, priority: 'Q', restored: 2600 },
    { form: 'cross', start: true, gap: false, priority: 'Q', restored: 2300 },
    { form: 'cross', start: true, gap: false, priority: 'A', restored: 2300 },
  ] as const)('もとから傷のある輪は期間を動かしても確定する ($form, $start, $gap, $priority)', ({ form, start, gap, priority, restored }) => {
    const outer = bodies('A', outside[form]);
    const base = leaf('A', outer.map((v) => v.id));
    const af: LeafFeature = form !== 'hole' ? base : {
      ...base,
      shape: createShape([...base.shape.rings, createHoleRing(asRingId('hole'), hole.map((v) => v.id), asRingId('r-A'))]),
    };
    const legacy = form === 'hole' ? [...outer, ...hole] : outer;
    const aYear = start ? 2400 : 0;
    const before = reopened(project([
      history('A', [{ year: aYear, ...(!start && { end: 2400 }), features: [af], vertices: legacy }]),
      history('Q', start
        ? [{ year: 2100, end: 2300, features: [q], vertices: qv }]
        : gap
          ? [{ year: 2500, end: 2600, features: [q], vertices: qv }, { year: 2700, end: 2800, features: [q], vertices: qv }]
          : [{ year: 2500, end: 2800, features: [q], vertices: qv }]),
    ]));
    expect(loadIssues(before)).toEqual([]);
    const binding = bindingOf(before);
    const intent = start
      ? buildChangeStartIntent(asFeatureId('A'), anchorOf('A', aYear), timePointYear(2000))
      : buildSetEndIntent(asFeatureId('A'), anchorOf('A', aYear), null);
    const begun = binding.start(intent);
    if (!begun.ok || begun.result.status !== PROCESS_STATUS.ConflictsPending) throw new Error('競合の板が出ない');
    const adjust = asFeatureId(priority === 'Q' ? 'A' : 'Q');
    const result = applyToEnd(binding, begun.proposal)(begun.result.conflicts.map((c) => ({
      conflictId: c.id, priorityFeatureId: asFeatureId(priority), adjustFeatureId: adjust,
    })));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    const next = reopened(result.state);
    expect(loadIssues(next)).toEqual([]);
    const loaded = effectiveStateAt(next, timePointYear(restored), calendar);
    const restoredFace = loaded.features.find((f) => f.id === af.id);
    if (priority === 'Q') expect(restoredFace).toEqual(af);
    else {
      // A を優先すると共有点は増えうるが、元の角とその座標は変わらない。
      expect(restoredFace).toBeDefined();
      expect(referencedVertexIds(restoredFace!)).toEqual(expect.arrayContaining(outer.map((v) => v.id)));
    }
    for (const vertex of legacy) expect(getVertex(loaded.store, vertex.id)?.coordinate).toEqual(vertex.coordinate);
    const executed = result.command.execute(before).state;
    expect(executed).toBe(result.state);
    const undone = result.command.undo(executed).state;
    expect(projectsEqual(undone, before)).toBe(true);
    expect(projectsEqual(result.command.execute(undone).state, executed)).toBe(true);
  });
});

describe('存続期間の編集は、共有頂点の座標の食い違いを作らない（B131 の 2026-11-08 の追記）', () => {
  it('隣が共有頂点を動かした年より後へ延ばすと断り、どの地物のどの年かを言う', () => {
    const root = divergeRoot();
    const { result } = started(root, divergeIntent);
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    expect(result.message).toBe(
      CONSISTENCY_BINDING_TEXT.intervalVertexDivergence('Lの名', 'Mの名', '1500年'),
    );
  });

  it('錨を消すのを断るときは、存続期間を変えたときの文でなく、消す側の言い方で言う（バグ狩り 1-4）', () => {
    // L は 1000 年と 1500 年に錨を持ち、1500 年に p を (12,0) へ動かす。M も 1500 年に p を (12,0) へ動かす。
    // L の 1500 年の錨を消すと、1500 年から L は 1000 年の形（p は (10,0)）が続き、M の (12,0) と食い違う。
    const root = project([
      history('L', [
        { year: 1000, features: [leaf('L', L_IDS)], vertices: bodies('l', box(0, 10, 0, 10), L_IDS) },
        { year: 1500, features: [leaf('L', L_IDS)], vertices: bodies('l', [[0, 0], [12, 0], [10, 10], [0, 10]], L_IDS) },
      ]),
      history('M', [
        { year: 1000, features: [leaf('M', M_IDS)], vertices: bodies('m', box(10, 20, 0, 10), M_IDS) },
        { year: 1500, features: [leaf('M', M_IDS)], vertices: bodies('m', [[12, 0], [20, 0], [20, 10], [10, 10]], M_IDS) },
      ]),
    ]);
    expect(loadIssues(root)).toEqual([]);
    const { result } = started(root, buildDeleteAnchorIntent(asFeatureId('L'), anchorOf('L', 1500)));
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    expect(result.message).toBe(
      CONSISTENCY_BINDING_TEXT.anchorDeleteVertexDivergence('Lの名', 'Mの名', '1500年'),
    );
    expect(result.message).not.toContain('存在させると');
  });

  it('錨を消すのを断られたら、案内どおり共有の頂点を前の記録の位置へそろえれば消せる（GPT の審査 3）', () => {
    // 案内: 共有頂点を 1500 年でより古い記録の位置（L の 1000 年の (10,0)）へ動かしてそろえる。共有頂点は
    // 一緒に動くので、L・M の 1500 年の記録の p がどちらも (10,0) になる。
    const root = project([
      history('L', [
        { year: 1000, features: [leaf('L', L_IDS)], vertices: bodies('l', box(0, 10, 0, 10), L_IDS) },
        { year: 1500, features: [leaf('L', L_IDS)], vertices: bodies('l', box(0, 10, 0, 10), L_IDS) },
      ]),
      history('M', [
        { year: 1000, features: [leaf('M', M_IDS)], vertices: bodies('m', box(10, 20, 0, 10), M_IDS) },
        { year: 1500, features: [leaf('M', M_IDS)], vertices: bodies('m', box(10, 20, 0, 10), M_IDS) },
      ]),
    ]);
    expect(loadIssues(root)).toEqual([]);
    const { result } = started(root, buildDeleteAnchorIntent(asFeatureId('L'), anchorOf('L', 1500)));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    expect(loadIssues(reopened(result.state))).toEqual([]);
  });

  it('動かす前の年までなら延ばせる', () => {
    const root = divergeRoot();
    const { result } = started(root, buildSetEndIntent(asFeatureId('L'), anchorOf('L', 1000), timePointYear(1500)));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    expect(loadIssues(reopened(result.state))).toEqual([]);
  });
});

/** その年のその地物の経度の幅（`西,東`）。存在しなければ空。 */
function lonExtentAt(root: DomainRoot, owner: string, year: number): string {
  const h = root.histories.find((x) => x.featureId === asFeatureId(owner))!;
  const r = resolveAt(h.series, timePointYear(year), calendar);
  if (r.kind !== 'present') return '';
  const f = r.entry.anchor.snapshot.features.find((x) => x.id === asFeatureId(owner))!;
  const lons = referencedVertexIds(f).map((id) => getVertex(r.entry.anchor.snapshot.vertices, id)!.coordinate.lon);
  return `${String(Math.min(...lons))},${String(Math.max(...lons))}`;
}
/**
 * ダイアログで `priority` を残し `adjust` を削って確定したルート。開き直しても検査で何も指摘されず、取り消し 1 回で
 * 戻ることも確認する。
 */
function resolvedKeeping(root: DomainRoot, intent: AnchorIntervalEditIntent, priority: string, adjust: string): DomainRoot {
  const binding = bindingOf(root);
  const begun = binding.start(intent);
  if (!begun.ok) throw new Error('組み立てが断った');
  if (begun.result.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${begun.result.status}`);
  const done = applyToEnd(binding, begun.proposal)(
    begun.result.conflicts.map((c) => ({
      conflictId: c.id,
      priorityFeatureId: asFeatureId(priority),
      adjustFeatureId: asFeatureId(adjust),
    })),
  );
  if (done.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${done.status}`);
  expect(loadIssues(reopened(done.state))).toEqual([]);
  expect(projectsEqual(done.command.undo(done.state).state, root)).toBe(true);
  return done.state;
}

describe('B397・B398: 上位領域が実際に居なくなった区間を知らせる', () => {
  it.each([
    { later: false, move: false, until: null },
    { later: true, move: false, until: 4000 },
    { later: true, move: true, until: 3500 },
  ])('変更前から空の年を含めない ($later, $move)', ({ later, move, until }) => {
    const d = () => aggregate('D');
    const f = leaf('F', ids4('f'), 'D');
    const j = leaf('J', ids4('j'), 'D');
    const root = reopened(project([
      history('D', [
        { year: 2000, features: [d()], vertices: [] },
        { year: 3000, features: [d()], vertices: [] },
        ...(later ? [{ year: 4000, features: [d()], vertices: [] }] : []),
      ]),
      history('F', [
        { year: 1000, features: [leaf('F', ids4('f'))], vertices: bodies('f', box(0, 10, 0, 10)) },
        { year: 3000, ...(later ? { end: 4000 } : {}), features: [f], vertices: bodies('f', box(0, 10, 0, 10)) },
      ]),
      ...(later ? [history('J', [{ year: 4000, features: [j], vertices: bodies('j', box(20, 30, 0, 10)) }])] : []),
    ]));
    expect(loadIssues(root)).toEqual([]);
    const id = asFeatureId('F');
    const anchor = anchorOf('F', 3000);
    const intent = move ? buildChangeStartIntent(id, anchor, timePointYear(3500)) : buildDeleteAnchorIntent(id, anchor);
    const preview = previewAnchorIntervalForRoot(root, intent);
    const applied = started(root, intent);
    if (!preview.ok || applied.result.status !== PROCESS_STATUS.Committed) throw new Error(applied.result.status);
    expect(applied.cascaded).toEqual(preview.cascaded);
    expect(applied.cascaded.map((c) => [c.featureId, c.at.year, c.returnsAt?.year ?? null, c.whole]))
      .toEqual([['D', 3000, until, !later]]);
    const after = applied.result.state;
    expect(projectsEqual(after, preview.finalState)).toBe(true);
    expect(checkBeforeSave(after, calendar)).toEqual([]);
    expect(loadIssues(reopened(after))).toEqual([]);
    const undone = applied.result.command.undo(after).state;
    expect(projectsEqual(undone, root)).toBe(true);
    expect(projectsEqual(applied.result.command.execute(undone).state, after)).toBe(true);
  });
});


describe('削りは、その編集で新しく存在するようになった区間だけに効く（B131 の審査 1）', () => {
  it('開始を前へ動かして動かした面を削っても、元からあった年の形は変わらない', () => {
    const after = resolvedKeeping(earlierRoot(), earlierIntent, 'B', 'A');
    expect(lonExtentAt(after, 'A', 1100)).toBe('0,5');
    expect(lonExtentAt(after, 'A', 1500)).toBe('0,10');
    expect(lonExtentAt(after, 'A', 1600)).toBe('0,10');
  });

  it('2 本目の錨を前へ動かしても同じ（前の錨の年も、元からあった年も変わらない）', () => {
    const root = project([
      history('A', [
        { year: 1000, features: [leaf('A', ids4('a'))], vertices: bodies('a', box(0, 4, 0, 10)) },
        { year: 1500, features: [leaf('A', ids4('a'))], vertices: bodies('a', box(0, 10, 0, 10)) },
      ]),
      history('B', [{ year: 1200, end: 1400, features: [leaf('B', ids4('b'))], vertices: bodies('b', box(5, 15, 0, 10)) }]),
    ]);
    const intent = buildChangeStartIntent(asFeatureId('A'), anchorOf('A', 1500), timePointYear(1300));
    const after = resolvedKeeping(root, intent, 'B', 'A');
    expect(lonExtentAt(after, 'A', 1100)).toBe('0,4');
    expect(lonExtentAt(after, 'A', 1300)).toBe('0,5');
    // B は 1400 年に終わるので、削りはそこで止まる（B153）。
    expect(lonExtentAt(after, 'A', 1400)).toBe('0,10');
    expect(lonExtentAt(after, 'A', 1600)).toBe('0,10');
  });
});

describe('確定の手続きは、調べ始める年に依らない（B131 の審査 4）', () => {
  it('調べ始める年を最初に変わる年より前にしても、後の年の重なりを飛ばさない', () => {
    const root = extendRoot();
    const binding = bindingOf(root);
    const begun = binding.start(extendIntent);
    if (!begun.ok) throw new Error('組み立てが断った');
    // 終わりを外す編集が最初に変わるのは元の終わり（1200 年）。それより前の 1000 年から調べさせる。
    const early = { ...begun.proposal, anchorTime: timePointYear(1000) };
    const result = applyToEnd(binding, early)([]);
    expect(result.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (result.status !== PROCESS_STATUS.ConflictsPending) return;
    expect(yearsOf(result.conflicts[0]!.slices)).toEqual([1500]);
  });
});

describe('開始年の移動が共有頂点の食い違いで断られるときの文と、その案内', () => {
  // L（0〜10）と M（10〜20）は 1000 年からあり、1500 年に共有の頂点 p を (10,0) から (12,0) へ一緒に動かし、2000 年に終わる。
  const root = project([
    history('L', [
      { year: 1000, end: 1500, features: [leaf('L', L_IDS)], vertices: bodies('l', box(0, 10, 0, 10), L_IDS) },
      { year: 1500, end: 2000, features: [leaf('L', L_IDS)], vertices: bodies('l', [[0, 0], [12, 0], [10, 10], [0, 10]], L_IDS) },
    ]),
    history('M', [
      { year: 1000, end: 1500, features: [leaf('M', M_IDS)], vertices: bodies('m', box(10, 20, 0, 10), M_IDS) },
      { year: 1500, end: 2000, features: [leaf('M', M_IDS)], vertices: bodies('m', [[12, 0], [20, 0], [20, 10], [10, 10]], M_IDS) },
    ]),
  ]);
  /** 共有の頂点 p を `year` で `lon` へ動かす（地図の頂点の移動と同じ確定）。 */
  const dragP = (from: DomainRoot, year: number, lon: number): DomainRoot => {
    const at = timePointYear(year);
    const result = createLiveShapeEditBinding({
      getRoot: () => from,
      nextVertexId: () => asVertexId('new-v'),
      nextRingId: () => asRingId('new-r'),
    }, UI_COMMAND_LABEL.Edit).startProcess(createEditProposal(asFeatureId('L'), at, {
      feature: effectiveStateAt(from, at, calendar).features.find((f) => f.id === asFeatureId('L'))!,
      vertices: [createVertex(asVertexId('p'), { lon, lat: 0 })],
    }));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`頂点の移動が確定しない: ${result.status}`);
    return result.state;
  };
  const moveStart = (from: DomainRoot, newStart: number) => {
    return started(from, buildChangeStartIntent(asFeatureId('L'), anchorOf('L', 1500), timePointYear(newStart))).result;
  };
  const lonOfP = (from: DomainRoot, owner: string, year: number): number | undefined => {
    const r = resolveAt(from.histories.find((h) => h.featureId === asFeatureId(owner))!.series, timePointYear(year), calendar);
    return r.kind === 'present' ? getVertex(r.entry.anchor.snapshot.vertices, asVertexId('p'))?.coordinate.lon : undefined;
  };
  const finished = (result: ProcessResult<DomainRoot>): DomainRoot => {
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`開始年の移動が確定しない: ${result.status}`);
    expect(loadIssues(reopened(result.state))).toEqual([]);
    return result.state;
  };

  it('1600 年へ動かすと、1500 年に前の記録の形が続いて食い違うと言い、案内どおりにすれば境の動きを 1600 年へ移せる', () => {
    expect(loadIssues(root)).toEqual([]);
    const refused = moveStart(root, 1600);
    expect(refused).toMatchObject({
      status: PROCESS_STATUS.Rejected,
      message: CONSISTENCY_BINDING_TEXT.startMovePreviousShapeDivergence('Lの名', null, 'Mの名', '1500年', '1600年', '1500年'),
    });
    const moved = finished(moveStart(dragP(root, 1500, 10), 1600));
    const after = dragP(moved, 1600, 12);
    expect(loadIssues(reopened(after))).toEqual([]);
    for (const owner of ['L', 'M']) expect([1000, 1500, 1599, 1600, 1999].map((y) => lonOfP(after, owner, y))).toEqual([10, 10, 10, 12, 12]);
  });

  it('1300 年へ動かすと、1300 年の形が 1500 年の記録の形に替わって食い違うと言い、案内どおりにすれば動かせる', () => {
    const refused = moveStart(root, 1300);
    expect(refused).toMatchObject({
      status: PROCESS_STATUS.Rejected,
      message: CONSISTENCY_BINDING_TEXT.startMoveOwnShapeDivergence('Lの名', null, 'Mの名', '1300年', '1300年', '1500年'),
    });
    const after = dragP(finished(moveStart(dragP(root, 1500, 10), 1300)), 1300, 12);
    expect(loadIssues(reopened(after))).toEqual([]);
    for (const owner of ['L', 'M']) expect([1000, 1299, 1300, 1999].map((y) => lonOfP(after, owner, y))).toEqual([10, 10, 12, 12]);
    expect(after.histories[0]!.series.entries.map((e) => e.start.year)).toEqual([1000, 1300]);
  });

  // 食い違う年が、動かす歴史の錨の現在の開始年と異なるケース。食い違う年に頂点を動かすとその年に新しい
  // 歴史の錨ができ、もう一度移動させるとそれをまたぐ移動になる（FR-58）。案内では現在の開始年でそろえることを
  // 示す。
  it('M が 1550 年から居るとき、1600 年へ動かすと 1550 年の食い違いを言い、1500 年でそろえれば動かせる', () => {
    const later = project([
      root.histories[0]!,
      history('M', [{ year: 1550, end: 2000, features: [leaf('M', M_IDS)], vertices: bodies('m', [[12, 0], [20, 0], [20, 10], [10, 10]], M_IDS) }]),
    ]);
    expect(loadIssues(later)).toEqual([]);
    expect(moveStart(later, 1600)).toMatchObject({
      status: PROCESS_STATUS.Rejected,
      message: CONSISTENCY_BINDING_TEXT.startMovePreviousShapeDivergence('Lの名', null, 'Mの名', '1550年', '1600年', '1500年'),
    });
    const after = dragP(finished(moveStart(dragP(later, 1500, 10), 1600)), 1600, 12);
    expect(loadIssues(reopened(after))).toEqual([]);
    expect([1000, 1599, 1600].map((y) => lonOfP(after, 'L', y))).toEqual([10, 10, 12]);
    expect([1550, 1599, 1600].map((y) => lonOfP(after, 'M', y))).toEqual([10, 10, 12]);
  });

  it('M が 1400 年から居るとき、1300 年へ動かすと 1400 年の食い違いを言い、1500 年でそろえれば動かせる', () => {
    const later = project([
      root.histories[0]!,
      history('M', [
        { year: 1400, end: 1500, features: [leaf('M', M_IDS)], vertices: bodies('m', box(10, 20, 0, 10), M_IDS) },
        { year: 1500, end: 2000, features: [leaf('M', M_IDS)], vertices: bodies('m', [[12, 0], [20, 0], [20, 10], [10, 10]], M_IDS) },
      ]),
    ]);
    expect(loadIssues(later)).toEqual([]);
    expect(moveStart(later, 1300)).toMatchObject({
      status: PROCESS_STATUS.Rejected,
      message: CONSISTENCY_BINDING_TEXT.startMoveOwnShapeDivergence('Lの名', null, 'Mの名', '1400年', '1300年', '1500年'),
    });
    const after = dragP(finished(moveStart(dragP(later, 1500, 10), 1300)), 1300, 12);
    expect(loadIssues(reopened(after))).toEqual([]);
    expect([1000, 1299, 1300, 1999].map((y) => lonOfP(after, 'L', y))).toEqual([10, 10, 12, 12]);
    expect([1400, 1500, 1999].map((y) => lonOfP(after, 'M', y))).toEqual([12, 12, 12]);
  });

  it('居なかった年へ広げて食い違うときは、「○年にも存在するようにすると」の文のまま', () => {
    const late = project([
      history('L', [{ year: 1500, features: [leaf('L', L_IDS)], vertices: bodies('l', [[0, 0], [12, 0], [10, 10], [0, 10]], L_IDS) }]),
      root.histories[1]!,
    ]);
    expect(moveStart(late, 1300)).toMatchObject({
      status: PROCESS_STATUS.Rejected,
      message: CONSISTENCY_BINDING_TEXT.intervalVertexDivergence('Lの名', 'Mの名', '1300年'),
    });
  });
});

describe('座標の食い違いの検出の残り（B131 の審査 3・5）', () => {
  it('前からある食い違いの年を過ぎた後の年に、新しくできた食い違いを見落とさない', () => {
    // Y（1000 年〜）は v を (10,0)、Z（1000〜1300 年）は v を (12,0) で持つ（1000 年に前からの食い違い）。
    // X（900〜1000 年）も v を (12,0) で持つ。X の終わりを外すと、1300 年からは X と Y だけが食い違う。
    const Y_IDS = ['y0', 'v', 'y2', 'y3'];
    const Z_IDS = ['v', 'z1', 'z2', 'z3'];
    const X_IDS = ['x0', 'x1', 'x2', 'v'];
    const root = project([
      history('Y', [{ year: 1000, features: [leaf('Y', Y_IDS)], vertices: bodies('y', box(0, 10, 0, 10), Y_IDS) }]),
      history('Z', [{ year: 1000, end: 1300, features: [leaf('Z', Z_IDS)], vertices: bodies('z', box(12, 20, 0, 10), Z_IDS) }]),
      history('X', [
        {
          year: 900,
          end: 1000,
          features: [leaf('X', X_IDS)],
          vertices: bodies('x', [[12, -10], [20, -10], [20, 0], [12, 0]], X_IDS),
        },
      ]),
    ]);
    const { result } = started(root, buildSetEndIntent(asFeatureId('X'), anchorOf('X', 900), null));
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    expect(result.message).toBe(
      CONSISTENCY_BINDING_TEXT.intervalVertexDivergence('Xの名', 'Yの名', '1300年'),
    );
  });

  it.each([
    ['1500 年にも州があれば、食い違う下位領域を添える', true,
      CONSISTENCY_BINDING_TEXT.intervalVertexDivergenceOfPart('Pの名', 'Pの名 直轄領', 'Mの名', '1500年')],
    ['1500 年に直轄領だけなら、国の名前だけで言う', false,
      CONSISTENCY_BINDING_TEXT.intervalVertexDivergence('Pの名', 'Mの名', '1500年')],
  ])('集約地物の終わりを延ばして断るときは、延ばした集約地物の名前で言う: %s', (_name, stateGoesOn, message) => {
    // P は 1000〜1400 年。直轄領 C1 と下位領域 C2 が存在する。P の終わりを延ばすと直轄領も続く。M は C1 と p・q を
    // 共有し、1500 年に p を動かす。`stateGoesOn` なら C2 は終わりを持たない。
    const C1_IDS = ['c0', 'p', 'q', 'c3'];
    const C2_IDS = ['d0', 'd1', 'd2', 'd3'];
    const histories = eachInOwnSeries([
      history('P', [
        {
          year: 1000,
          end: 1400,
          features: [
            createAggregateFeature(asFeatureId('P'), createBasicAttributes('Pの名', 0, 9999), COLOR),
            { ...leaf('C1', C1_IDS, 'P'), directDomain: true },
            leaf('C2', C2_IDS, 'P'),
          ],
          vertices: [...bodies('c', box(0, 10, 0, 10), C1_IDS), ...bodies('d', box(-20, -12, 0, 10), C2_IDS)],
        },
      ]),
      history('M', [
        { year: 1000, features: [leaf('M', M_IDS)], vertices: bodies('m', box(10, 20, 0, 10), M_IDS) },
        { year: 1500, features: [leaf('M', M_IDS)], vertices: bodies('m', [[12, 0], [20, 0], [20, 10], [10, 10]], M_IDS) },
      ]),
    ], calendar);
    const root = project(stateGoesOn
      ? histories.map((h) => (h.featureId === 'C2'
          ? { ...h, series: { ...h.series, entries: h.series.entries.map((e) => ({ ...e, end: null })) } }
          : h))
      : histories);
    expect(loadIssues(root)).toEqual([]);
    const { result } = started(root, buildSetEndIntent(asFeatureId('P'), anchorOf('P', 1000), timePointYear(1700)));
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    expect(result.message).toBe(message);
  });
});

describe('子を終わらせて親が末端に戻ると、親の後の年の重なりも見る（B131 の GPT の審査 1）', () => {
  it('形を持つ親 P の子 C を 1500 年で終わらせると、1700 年から現れる B と P の重なりで板を出す', () => {
    // 形を持ったまま子を持つ面は、読み込みの検査が形の役割の食い違い（shape-preservation）として報告する
    // 状態であり、通常の編集では作られない。それでも、編集によって新しく重なりが生じるならダイアログで止める
    // （§5.6: 結果の状態で決める）。
    const root = project([
      history('P', [{ year: 1000, features: [leaf('P', ids4('p'))], vertices: bodies('p', box(0, 10, 0, 10)) }]),
      history('C', [{ year: 1000, features: [leaf('C', ids4('c'), 'P')], vertices: bodies('c', box(0, 4, 0, 10)) }]),
      history('B', [{ year: 1700, features: [leaf('B', ids4('b'))], vertices: bodies('b', box(5, 15, 0, 10)) }]),
    ]);
    expect(loadIssues(root)).not.toContain(INCONSISTENCY.TerminalExclusion);
    const intent = buildEndHereIntent(asFeatureId('C'), anchorOf('C', 1000), timePointYear(1500));
    expect(loadIssues(builtOnly(root, intent))).toContain(INCONSISTENCY.TerminalExclusion);
    const binding = bindingOf(root);
    const begun = binding.start(intent);
    if (!begun.ok) throw new Error('組み立てが断った');
    const { result, proposal } = begun;
    expect(result.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (result.status !== PROCESS_STATUS.ConflictsPending) return;
    expect(result.conflicts.map((c) => c.id)).toEqual(['B__P']);
    expect(yearsOf(result.conflicts[0]!.slices)).toEqual([1700]);
    const done = applyToEnd(binding, proposal)(
      result.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: asFeatureId('B'), adjustFeatureId: asFeatureId('P') })),
    );
    expect(done.status).toBe(PROCESS_STATUS.Committed);
    if (done.status !== PROCESS_STATUS.Committed) return;
    expect(loadIssues(reopened(done.state))).not.toContain(INCONSISTENCY.TerminalExclusion);
  });
});

describe('同じ値を置き直す編集は 1 手として積まない（バグ狩り 2026-11-08-5 の 1-2）', () => {
  // すでに継続中の歴史の錨で［継続中にする］を押すと、何も変わらないのに「存続期間の変更を行いました」
  // と表示され、未保存の印と取り消しの 1 手が増えた。素性欄の保存の「値が変わっていません」と同じ
  // 判定を通す。
  const openRoot = (): DomainRoot =>
    project([
      history('A', [{ year: 1000, features: [leaf('A', ids4('a'))], vertices: bodies('a', box(0, 10, 0, 10)) }]),
    ]);

  it('もう継続中の錨に「継続中にする」(setEnd null) → 断る（noChange）。組み立ても確定の手続きも', () => {
    const root = openRoot();
    const intent = buildSetEndIntent(asFeatureId('A'), anchorOf('A', 1000), null);
    const built = previewAnchorIntervalForRoot(root, intent);
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.reason.code).toBe('noChange');
    const begun = bindingOf(root).start(intent);
    expect(begun.ok).toBe(false);
    if (begun.ok) return;
    expect(begun.reason.code).toBe('noChange');
    expect(intervalRejectionMessage(begun.reason)).toBe('値が変更されていないため、存続期間は変わりません。');
  });

  it('終わりのある錨に同じ終わりを置き直す → 断る。別の年なら通る', () => {
    const root = project([
      history('A', [{ year: 1000, end: 1500, features: [leaf('A', ids4('a'))], vertices: bodies('a', box(0, 10, 0, 10)) }]),
    ]);
    const same = bindingOf(root).start(buildSetEndIntent(asFeatureId('A'), anchorOf('A', 1000), timePointYear(1500)));
    expect(same.ok).toBe(false);
    if (!same.ok) expect(same.reason.code).toBe('noChange');
    // 粒度が変わるのは変更（1500年 → 1500年3月）。
    const finer = bindingOf(root).start(
      buildSetEndIntent(asFeatureId('A'), anchorOf('A', 1000), timePointYearMonth(1500, 3)),
    );
    expect(finer.ok).toBe(true);
    const other = started(root, buildSetEndIntent(asFeatureId('A'), anchorOf('A', 1000), timePointYear(1700)));
    expect(other.result.status).toBe(PROCESS_STATUS.Committed);
  });

  it('開始を同じ年へ置き直す → 断る。終わりのある錨で「継続中にする」は通る（終わりが外れる）', () => {
    const root = project([
      history('A', [{ year: 1000, end: 1500, features: [leaf('A', ids4('a'))], vertices: bodies('a', box(0, 10, 0, 10)) }]),
    ]);
    const sameStart = bindingOf(root).start(
      buildChangeStartIntent(asFeatureId('A'), anchorOf('A', 1000), timePointYear(1000)),
    );
    expect(sameStart.ok).toBe(false);
    if (!sameStart.ok) expect(sameStart.reason.code).toBe('noChange');
    const cleared = started(root, buildSetEndIntent(asFeatureId('A'), anchorOf('A', 1000), null));
    expect(cleared.result.status).toBe(PROCESS_STATUS.Committed);
  });

  // B571: 次の歴史の錨まで途切れずに続く歴史の錨では、終わりの書き方を変えても、存在する期間は変わらない。
  const continued = (end: number | undefined): DomainRoot => {
    const at = (year: number) => ({ year, features: [leaf('A', ids4('a'))], vertices: bodies('a', box(0, 10, 0, 10)) });
    return project([history('A', [{ ...at(1000), ...(end === undefined ? {} : { end }) }, { ...at(1100), end: 1200 }])]);
  };

  it.each([
    ['次の歴史の錨の始まりで終わる歴史の錨を「継続中にする」', 1100, null],
    ['終わりの無い歴史の錨に、次の歴史の錨の始まりを終わりとして入力する', undefined, 1100],
  ] as const)('%s → 断って、次の歴史の錨の年を言う（B571）', (_name, end, newEnd) => {
    const root = continued(end);
    const intent = buildSetEndIntent(asFeatureId('A'), anchorOf('A', 1000), newEnd === null ? null : timePointYear(newEnd));
    const refused = { code: 'endLeavesPeriodUnchanged', nextStart: timePointYear(1100) };
    expect(previewAnchorIntervalForRoot(root, intent)).toEqual({ ok: false, reason: refused });
    const begun = bindingOf(root).start(intent);
    expect(begun.ok).toBe(false);
    if (begun.ok) return;
    expect(begun.reason).toEqual(refused);
    expect(intervalRejectionMessage(begun.reason)).toBe(
      '次の歴史の錨が1100年に始まるため、この歴史の錨の終了を変更しても存続期間は変わりません。',
    );
  });

  it('次の歴史の錨より前で終わる歴史の錨は「継続中にする」が通り、途切れが埋まる（B571）', () => {
    const cleared = started(continued(1050), buildSetEndIntent(asFeatureId('A'), anchorOf('A', 1000), null));
    expect(cleared.result.status).toBe(PROCESS_STATUS.Committed);
    const cut = started(continued(1100), buildSetEndIntent(asFeatureId('A'), anchorOf('A', 1000), timePointYear(1050)));
    expect(cut.result.status).toBe(PROCESS_STATUS.Committed);
  });
});

/** 画面と同じく自動配色まで合わせて記録する命令と、その後の根。 */
function recorded(root: DomainRoot, steps: readonly RecordEditStep[]) {
  const begun = bindingOf(root).start(...steps);
  if (!begun.ok || begun.result.status !== PROCESS_STATUS.Committed) throw new Error('確定しない');
  const command = begun.recolored
    ? begun.result.command
    : maybeComposeAutoRecolor(begun.result.command, root, begun.recolorAt);
  return { command, state: command.execute(root).state };
}

describe('終わらせた上位領域の終わりを外す・後ろへ延ばす（5 回目の 1-1）— 確定の手続きで、下位領域を戻す', () => {
  // 上位領域 P と下位領域 A・B が、それぞれ自分の歴史の錨を持つ形。B の西の辺の 2 頂点は A の a1・a2 を共有する。
  const bIds = ['a1', 'b1', 'b2', 'a2'];
  const nestedRoot = (): DomainRoot =>
    project(eachInOwnSeries([
      history('P', [
        {
          year: 1000,
          features: [
            createAggregateFeature(asFeatureId('P'), createBasicAttributes('Pの名', 0, 9999), COLOR),
            leaf('A', ids4('a'), 'P'),
            leaf('B', bIds, 'P'),
          ],
          vertices: [...bodies('a', box(0, 10, 0, 10)), ...bodies('b', box(10, 20, 0, 10), bIds)],
        },
      ]),
    ], calendar));
  // 実効の所属で読む（B191 段階4）。存続期間の編集では所属を外す歴史の錨を書かなくなったため、
  // 終了した上位領域を指す記録がそのまま残り、その区間は最上位とみなされる。生の`parentId` を
  // 見ると、終了後も P を指しているように見える。存在しない年は undefined、最上位は null。
  const parentAt = (r: DomainRoot, id: string, year: number): string | null | undefined => {
    const slice = existingSliceAt(r.histories, timePointYear(year), calendar);
    const f = slice.features.find((x) => x.id === asFeatureId(id));
    if (f === undefined) return undefined;
    const parentId = effectiveParentId(f, new Set(slice.features.map((x) => x.id)));
    return parentId === undefined ? null : String(parentId);
  };

  it('1500 年で終わらせてから終わりを外すと、A・B は 1500 年から P の下へ戻り、保存の前の確認も開き直しの検査も何も言わない。取り消しは終わらせた直後へ戻る', () => {
    const root = nestedRoot();
    expect(loadIssues(root)).toEqual([]);
    const ended = started(root, buildEndHereIntent(asFeatureId('P'), anchorOf('P', 1000), timePointYear(1500)));
    expect(ended.result.status).toBe(PROCESS_STATUS.Committed);
    if (ended.result.status !== PROCESS_STATUS.Committed) return;
    const mid = ended.result.state;
    expect(parentAt(mid, 'A', 1600)).toBeNull();
    expect(loadIssues(reopened(mid))).toEqual([]);

    const un = started(mid, buildSetEndIntent(asFeatureId('P'), anchorOf('P', 1000), null));
    expect(un.result.status).toBe(PROCESS_STATUS.Committed);
    if (un.result.status !== PROCESS_STATUS.Committed) return;
    expect(un.restored.map((r) => String(r.featureId)).sort()).toEqual(['A', 'B']);
    expect(un.restored.map((r) => r.from.year)).toEqual([1500, 1500]);
    const after = un.result.state;
    expect(parentAt(after, 'A', 1600)).toBe('P');
    expect(parentAt(after, 'B', 1600)).toBe('P');
    expect(parentAt(after, 'A', 1200)).toBe('P');
    // 保存の前の確認（年をまたぐ食い違い）も、開き直したときの読み込みの検査も、何も言わない。
    expect(checkBeforeSave(after, calendar)).toEqual([]);
    expect(loadIssues(reopened(after))).toEqual([]);
    expect(projectsEqual(reopened(after), after)).toBe(true);
    // 取り消し 1 回で、終わらせた直後（A・B が最上位）へ戻る。
    expect(un.result.command.undo(after).state).toBe(mid);
  });

  // B29: 右サイドバーの［保存］は、存続期間と名前などを 1 つの取り消し単位で確定する。
  it('終わりを外す・開始を早める・改名を 1 回で確定すると、1 つずつ確定したのと同じ記録になり、下位領域も戻る。取り消しは 1 回', () => {
    const p = asFeatureId('P');
    const ended = started(nestedRoot(), buildEndHereIntent(p, anchorOf('P', 1000), timePointYear(1500)));
    if (ended.result.status !== PROCESS_STATUS.Committed) throw new Error('終わらせられなかった');
    const mid = ended.result.state;
    const values = valuesFromFeature(featureByIdAt(mid, timePointYear(1200), p)!);
    const steps = [
      buildSetEndIntent(p, anchorOf('P', 1000), null),
      buildChangeStartIntent(p, anchorOf('P', 1000), timePointYear(900)),
      { featureId: p, editTime: timePointYear(1200), attributes: { ...values, name: '改名した P' } },
    ] as const;
    const { command, state: after } = recorded(mid, steps);
    let oneByOne = mid;
    for (const step of steps) oneByOne = recorded(oneByOne, [step]).state;
    // 名前の保存で作った歴史の錨の番号は、作るたびに違う。
    const plain = (r: DomainRoot): unknown =>
      r.histories.map((h) => ({
        id: h.featureId,
        entries: h.series.entries.map((e) => ({ start: e.start, end: e.end, snapshot: e.anchor.snapshot })),
      }));
    expect(plain(after)).toEqual(plain(oneByOne));
    expect(parentAt(after, 'A', 1600)).toBe('P');
    expect(featureByIdAt(after, timePointYear(1100), p)?.attributes.name).toBe('Pの名');
    expect(featureByIdAt(after, timePointYear(1600), p)?.attributes.name).toBe('改名した P');
    expect(loadIssues(reopened(after))).toEqual([]);
    expect(command.undo(after).state).toBe(mid);
  });

  it('すぐ前と中身が同じ歴史の錨の開始を動かしながら一緒に打った終了は、1 つずつの確定と同じに効く', () => {
    const p = asFeatureId('P');
    const tile = (id: string, west: number, year: number, parent?: string) => {
      const { feature, vertices } = leafTile(id, west, 0, 10, 10, parent);
      return { year, features: [feature], vertices };
    };
    // z は 900〜1300 年だけ最上位。y は 1300 年から P に入る。P の 1300 年の歴史の錨は 500 年と中身が同じ。
    const root = project([
      history('P', [
        { year: 500, features: [aggregate('P')], vertices: [] },
        { year: 1300, features: [aggregate('P')], vertices: [] },
      ]),
      history('y', [tile('y', 20, 500), tile('y', 20, 1300, 'P')]),
      history('z', [tile('z', 0, 500, 'P'), tile('z', 0, 900), tile('z', 0, 1300, 'P')]),
    ]);
    const move = buildChangeStartIntent(p, anchorOf('P', 1300), timePointYear(700));
    const setEnd = (anchorId: typeof move.anchorId) => buildSetEndIntent(p, anchorId, timePointYear(800));
    const moved = recorded(root, [move]).state;
    const series = moved.histories.find((h) => h.featureId === p)!.series;
    expect(series.entries.some((e) => e.anchor.id === move.anchorId)).toBe(true);
    const now = resolveAt(series, timePointYear(700), calendar);
    if (now.kind !== 'present') throw new Error('700 年に P が居ない');
    const together = recorded(root, [move, setEnd(move.anchorId)]);
    const oneByOne = recorded(moved, [setEnd(now.entry.anchor.id)]).state;
    expect(projectsEqual(together.state, oneByOne)).toBe(true);
    expect(featureByIdAt(together.state, timePointYear(750), p) !== undefined).toBe(true);
    expect(featureByIdAt(together.state, timePointYear(850), p) !== undefined).toBe(false);
  });

  // 隣り合う b・c。b の操作で、b と c の自動配色が合わせ直される。
  const besideC = (b: { readonly manual?: boolean }): DomainRoot => {
    const [tb, tc] = [leafTile('b', 10, 0, 10, 10), leafTile('c', 20, 0, 10, 10, undefined, [leafTile('b', 10, 0, 10, 10)])];
    const fb = b.manual === true
      ? { ...tb.feature, color: createColorInfo(false, '#aa0000', '#405060', '#708090') }
      : tb.feature;
    return project([
      history('b', [{ year: 1000, features: [fb], vertices: tb.vertices }]),
      history('c', [{ year: 900, features: [tc.feature], vertices: tc.vertices }]),
    ]);
  };
  const b = asFeatureId('b');
  const start = (year: number) => buildChangeStartIntent(b, anchorOf('b', 1000), timePointYear(year));
  const save = (root: DomainRoot, year: number, patch: Partial<PropertyEditValues>) => ({
    featureId: b,
    editTime: timePointYear(year),
    attributes: { ...valuesFromFeature(featureByIdAt(root, timePointYear(year), b)!), ...patch },
  });
  it.each<readonly [string, DomainRoot, (root: DomainRoot) => readonly RecordEditStep[], number]>([
    ['自動配色を許可してから開始を早める（同じ中身の歴史の錨を増やさない）', besideC({ manual: true }),
      (root) => [save(root, 1000, { autoColorEnabled: true }), start(950)], 1],
    ['開始を早めてから名前を変える（触っていない色は、開始の操作で合わせ直した色のまま）', besideC({}),
      (root) => [start(950), save(root, 1100, { name: '改名' })], 2],
  ])('自動配色も、1 つずつ確定したのと同じになる: %s', (_name, root, stepsOf, count) => {
    const steps = stepsOf(root);
    const together = recorded(root, steps);
    let oneByOne = root;
    for (const step of steps) {
      // 画面では、手前の保存で変わった色が欄に出てから次を保存する。
      const next = 'op' in step
        ? step
        : save(oneByOne, step.editTime.year, step.attributes.name === '改名' ? { name: '改名' } : { autoColorEnabled: true });
      oneByOne = recorded(oneByOne, [next]).state;
    }
    expect(projectsEqual(together.state, oneByOne)).toBe(true);
    expect(together.state.histories.find((h) => h.featureId === b)?.series.entries).toHaveLength(count);
    expect(together.command.undo(together.state).state).toBe(root);
    expect(together.command.redo(root).state).toEqual(together.state);
  });

  // 重なりの解決（いつも b を残す）を通って確定した後の根。
  const resolvedRecording = (root: DomainRoot, steps: readonly RecordEditStep[]): DomainRoot => {
    const binding = bindingOf(root);
    const begun = binding.start(...steps);
    if (!begun.ok) throw new Error(begun.reason.code);
    const result = begun.result.status !== PROCESS_STATUS.ConflictsPending
      ? begun.result
      : applyToEnd(binding, begun.proposal)(begun.result.conflicts.map((c) => ({
          conflictId: c.id,
          priorityFeatureId: b,
          adjustFeatureId: c.a.featureId === b ? c.b.featureId : c.a.featureId,
        })));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const command = begun.recolored ? result.command : maybeComposeAutoRecolor(result.command, root, begun.recolorAt);
    return command.execute(root).state;
  };
  const wideB = leafTile('b', 7, 0, 13, 10);
  const plainA = leafTile('a', 0, 0, 10, 10);
  const plainB = leafTile('b', 10, 0, 10, 10, undefined, [plainA]);
  const overlapping = {
    '開始を早めた年にだけ居る隣と重なる': project([
      history('a', [{ year: 900, end: 1100, features: [plainA.feature], vertices: plainA.vertices }]),
      history('b', [{ year: 1000, end: 1100, features: [plainB.feature], vertices: plainB.vertices },
        { year: 1100, features: [wideB.feature], vertices: wideB.vertices }]),
    ]),
    // もともと隣り合って同じ色のままの記録は、1 つずつの保存でも合わせ直さない。
    'もともと隣り合う面が同じ色': project([
      history('a', [{ year: 1400, features: [plainA.feature], vertices: plainA.vertices }]),
      history('b', [{ year: 900, end: 1400, features: [wideB.feature], vertices: wideB.vertices },
        { year: 1400, end: 1550, features: [plainB.feature], vertices: plainB.vertices }]),
    ]),
  };
  it.each([
    ['開始を早めた年にだけ居る隣と重なる', 1100, 1050, 1150],
    ['もともと隣り合う面が同じ色', 1400, 1450, null],
  ] as const)('重なりを解いて確定しても、自動配色は 1 つずつ確定したのと同じになる: %s', (name, anchorYear, from, until) => {
    const root = overlapping[name];
    const anchor = anchorOf('b', anchorYear);
    const steps = [
      buildChangeStartIntent(b, anchor, timePointYear(from)),
      buildSetEndIntent(b, anchor, until === null ? null : timePointYear(until)),
    ];
    const together = resolvedRecording(root, steps);
    let oneByOne = root;
    for (const step of steps) oneByOne = resolvedRecording(oneByOne, [step]);
    const colorsIn = (r: DomainRoot): unknown => ['a', 'b'].map((id) => [1050, 1120, 1200, 1420, 1450, 1500, 1600].map((year) =>
      featureByIdAt(r, timePointYear(year), asFeatureId(id))?.color.fillColor));
    expect(colorsIn(together)).toEqual(colorsIn(oneByOne));
  });

  it('並べた操作のどれかが断られたら、全体を断る', () => {
    const root = nestedRoot();
    const p = asFeatureId('P');
    const values = valuesFromFeature(featureByIdAt(root, timePointYear(1200), p)!);
    const begun = bindingOf(root).start(
      buildSetEndIntent(p, anchorOf('P', 1000), timePointYear(1100)),
      { featureId: p, editTime: timePointYear(1200), attributes: { ...values, name: '改名した P' } },
    );
    expect(begun).toEqual({ ok: false, reason: { code: 'absentAtSaveTime', at: timePointYear(1200) } });
  });

  it('延ばした期間に戻せる下位領域が居なければ、延ばした期間は直前の年の下位領域を合わせた形の末端地物になる（B74）。取り消し 1 回で戻る', () => {
    const root = nestedRoot();
    const ended = started(root, buildEndHereIntent(asFeatureId('P'), anchorOf('P', 1000), timePointYear(1500)));
    if (ended.result.status !== PROCESS_STATUS.Committed) throw new Error('終わらせられなかった');
    // 下位領域を 1500 年で両方とも終わらせる（最上位になった後の自分の系列で「この年で終了する」）。
    let mid = ended.result.state;
    for (const id of ['A', 'B']) {
      const own = mid.histories.find((h) => h.featureId === asFeatureId(id));
      const res = own === undefined ? undefined : resolveAt(own.series, timePointYear(1500), calendar);
      if (res?.kind !== 'present') throw new Error(`${id} が 1500 年に居ない`);
      const r = started(mid, buildEndHereIntent(asFeatureId(id), res.entry.anchor.id, timePointYear(1500)));
      if (r.result.status !== PROCESS_STATUS.Committed) throw new Error('終わらせられなかった');
      mid = r.result.state;
    }
    expect(parentAt(mid, 'A', 1500)).toBeUndefined();
    const un = started(mid, buildSetEndIntent(asFeatureId('P'), anchorOf('P', 1000), timePointYear(1800)));
    expect(un.result.status).toBe(PROCESS_STATUS.Committed);
    if (un.result.status !== PROCESS_STATUS.Committed) return;
    expect(un.restored).toEqual([]);
    // 末端地物にした区間（画面の一番下の行に使うデータ。B74-2）: 1500 年から指定した終了年まで、1000 年からの形を
    // 写した。
    expect(
      un.leafPeriods.map((p) => [String(p.featureId), p.interval.start.year, p.interval.end?.year ?? null, p.source, p.shapeAt.year]),
    ).toEqual([['P', 1500, 1800, 'preceding', 1000]]);
    const after = un.result.state;
    const kindOfP = (year: number) => {
      const own = after.histories.find((h) => h.featureId === asFeatureId('P'))!;
      const res = resolveAt(own.series, timePointYear(year), calendar);
      return res.kind === 'present' ? res.entry.anchor.snapshot.features.find((f) => f.id === asFeatureId('P'))?.kind : undefined;
    };
    expect([kindOfP(1200), kindOfP(1600)]).toEqual(['aggregate', 'leaf']);
    expect(parentAt(after, 'A', 1600)).toBeUndefined();
    expect(checkBeforeSave(after, calendar)).toEqual([]);
    expect(loadIssues(reopened(after))).toEqual([]);
    expect(un.result.command.undo(after).state).toBe(mid);
  });
});

// B634: 存続期間を延ばす・動かすと新しく隣り合う 2 つの面は、色が分かれる。
describe('存続期間の編集で新しく隣り合う面の自動配色（B634）', () => {
  const [BLUE, ORANGE, GREEN, RED] = ['#4e79a7', '#f28e2b', '#59a14f', '#e15759'];
  const west = leafTile('t0', 0, 0, 10, 10);
  const far = leafTile('far', 60, 0, 10, 10);
  const tiles = {
    t0: west,
    t1: leafTile('t1', 10, 0, 10, 10, undefined, [west]),
    tw: leafTile('tw', -10, 0, 10, 10, undefined, [west]),
    far,
    fe: leafTile('fe', 70, 0, 10, 10, undefined, [far]),
  };
  type Span = readonly [start: number, end: number | null, fill: string, manual?: boolean];
  const spans = (id: keyof typeof tiles, ...list: readonly Span[]): FeatureHistory =>
    history(id, list.map(([year, end, fill, manual]) => ({
      year,
      ...(end === null ? {} : { end }),
      features: [{ ...tiles[id].feature, color: createColorInfo(manual !== true, fill, deriveSelectedColor(fill), '#333333') }],
      vertices: tiles[id].vertices,
    })));
  const fill = (r: DomainRoot, id: string, year: number) =>
    featureByIdAt(r, timePointYear(year), asFeatureId(id))?.color.fillColor;
  const starts = (r: DomainRoot, id: string) =>
    r.histories.find((h) => h.featureId === asFeatureId(id))!.series.entries.map((e) => e.start.year);
  const end = (id: string, from: number, to: number | null) =>
    buildSetEndIntent(asFeatureId(id), anchorOf(id, from), to === null ? null : timePointYear(to));
  const begin = (id: string, from: number, to: number) =>
    buildChangeStartIntent(asFeatureId(id), anchorOf(id, from), timePointYear(to));

  it.each([['1400 年へ延ばす', 1400], ['継続中にする', null]] as const)(
    '終わりを%s と、延ばした地物の色が元の終わりの年から変わる。隣と、元の期間の色は変わらず、元に戻すの 1 回で全部戻る',
    (_name, to) => {
      const root = project([spans('t0', [1000, 1200, BLUE]), spans('t1', [1200, null, BLUE])]);
      const { command, state } = recorded(root, [end('t0', 1000, to)]);
      expect(fill(state, 't0', 1300)).toBe(ORANGE);
      expect([1200, 1300, 1500].map((year) => fill(state, 't1', year))).toEqual([BLUE, BLUE, BLUE]);
      expect(fill(state, 't0', 1100)).toBe(BLUE);
      expect(loadIssues(reopened(state))).toEqual([]);
      expect(command.undo(state).state).toBe(root);
      expect(command.redo(root).state).toBe(state);
    },
  );

  it('隣の番号が先でも、色が変わるのは延ばした地物', () => {
    const root = project([spans('t0', [1200, null, BLUE]), spans('t1', [1000, 1200, BLUE])]);
    const { state } = recorded(root, [end('t1', 1000, 1400)]);
    expect([fill(state, 't0', 1300), fill(state, 't1', 1300), fill(state, 't1', 1100)]).toEqual([BLUE, ORANGE, BLUE]);
  });

  it('ぶつからなければ、色も歴史の錨も変わらない（終わりを延ばす・開始を早める）', () => {
    const root = project([spans('t0', [1000, 1200, RED]), spans('t1', [1200, null, BLUE]), spans('far', [900, null, RED])]);
    const extended = recorded(root, [end('t0', 1000, 1400)]).state;
    expect([starts(extended, 't0'), fill(extended, 't0', 1300)]).toEqual([[1000], RED]);
    expect(fill(extended, 't1', 1300)).toBe(BLUE);
    // パレットに無い色（前のパレットの色など）でも、ぶつからなければ書き換えない。
    const offPalette = project([spans('t0', [1000, 1200, '#123456']), spans('t1', [1200, null, BLUE])]);
    const kept = recorded(offPalette, [end('t0', 1000, 1400)]).state;
    expect([starts(kept, 't0'), fill(kept, 't0', 1300)]).toEqual([[1000], '#123456']);
    const earlier = recorded(root, [begin('t0', 1000, 950)]).state;
    expect([starts(earlier, 't0'), fill(earlier, 't0', 1100)]).toEqual([[950], RED]);
  });

  it('手動の色は変わらない。隣が手動なら延ばした地物が、延ばした地物が手動なら隣が変わる', () => {
    const besideManual = project([spans('t0', [1000, 1200, BLUE]), spans('t1', [1200, null, BLUE, true])]);
    const a = recorded(besideManual, [end('t0', 1000, 1400)]).state;
    expect([fill(a, 't0', 1300), fill(a, 't1', 1300)]).toEqual([ORANGE, BLUE]);
    const manual = project([spans('t0', [1000, 1200, BLUE, true]), spans('t1', [1200, 1300, BLUE], [1300, null, BLUE])]);
    const b = recorded(manual, [end('t0', 1000, 1250)]).state;
    expect([fill(b, 't0', 1220), fill(b, 't1', 1220)]).toEqual([BLUE, ORANGE]);
    // より新しい年の、触っていない歴史の錨の色は変わらない。
    expect(fill(b, 't1', 1350)).toBe(BLUE);
  });

  it('上位領域の開始を遅らせて下位領域が最上位になる期間でも、新しく隣り合う面と色が分かれる', () => {
    const child = spans('t0', [1000, null, BLUE]);
    const root = project([
      history('P', [{ year: 1000, features: [aggregate('P')], vertices: [] }]),
      { ...child, series: { entries: child.series.entries.map((e) => createAnchorEntry(
        createAnchor(e.anchor.id, {
          ...e.anchor.snapshot,
          features: e.anchor.snapshot.features.map((f) => (isAreaFeature(f) ? { ...f, parentId: asFeatureId('P') } : f)),
        }), e.start, e.end)) } },
      spans('t1', [1000, null, BLUE]),
    ]);
    const { state } = recorded(root, [begin('P', 1000, 1500)]);
    expect([fill(state, 't0', 1200), fill(state, 't1', 1200)]).toEqual([BLUE, ORANGE]);
  });

  it('終わりを延ばすのと一緒に、元の終わりより新しい年へ開始を動かしても確定し、歴史の錨は 1 つのまま色が分かれる', () => {
    const root = project([spans('t0', [1000, 1200, BLUE]), spans('t1', [1200, null, BLUE])]);
    const { command, state } = recorded(root, [end('t0', 1000, 1500), begin('t0', 1000, 1300)]);
    expect([starts(state, 't0'), fill(state, 't0', 1400), fill(state, 't1', 1400)]).toEqual([[1300], ORANGE, BLUE]);
    expect(command.undo(state).state).toBe(root);
  });

  it('延ばした期間の途中から始まる隣と同じ色なら、延ばした地物の色が元の終わりの年から変わる。隣と、関係のない地物は変わらない', () => {
    // far と fe は 1500 年から同じ色で並ぶが、この編集とは関係がない。
    const root = project([
      spans('t0', [1000, 1200, BLUE]), spans('t1', [1300, null, BLUE]),
      spans('far', [900, null, BLUE]), spans('fe', [1500, null, BLUE]),
    ]);
    const { command, state } = recorded(root, [end('t0', 1000, 1400)]);
    expect([starts(state, 't0'), ...[1100, 1250, 1350].map((year) => fill(state, 't0', year))])
      .toEqual([[1000, 1200], BLUE, ORANGE, ORANGE]);
    expect([starts(state, 't1'), fill(state, 't1', 1350)]).toEqual([[1300], BLUE]);
    expect([starts(state, 'far'), fill(state, 'far', 1600), starts(state, 'fe'), fill(state, 'fe', 1600)])
      .toEqual([[900], BLUE, [1500], BLUE]);
    expect(loadIssues(reopened(state))).toEqual([]);
    expect(command.undo(state).state).toBe(root);
    expect(command.redo(root).state).toBe(state);
  });

  it('開始を早めた期間の途中に居る隣と同じ色なら、動かした歴史の錨の色が変わる。隣の色は変わらない', () => {
    const root = project([spans('t0', [1000, null, BLUE]), spans('t1', [930, 960, BLUE])]);
    const { command, state } = recorded(root, [begin('t0', 1000, 900)]);
    expect([starts(state, 't0'), fill(state, 't0', 940), fill(state, 't0', 1100)]).toEqual([[900], ORANGE, ORANGE]);
    expect([starts(state, 't1'), fill(state, 't1', 940)]).toEqual([[930], BLUE]);
    expect(command.undo(state).state).toBe(root);
    // もとから存在した期間（1000 年より新しい年）にだけ同じ色の隣の地物があっても、早めただけでは色は
    // 変わらない。
    const later = project([spans('t0', [1000, null, BLUE]), spans('t1', [1100, null, BLUE])]);
    const kept = recorded(later, [begin('t0', 1000, 900)]).state;
    expect([starts(kept, 't0'), fill(kept, 't0', 950), fill(kept, 't0', 1150)]).toEqual([[900], BLUE, BLUE]);
  });

  it.each([['自動配色', false], ['手動の色', true]] as const)(
    '延ばした期間の色は、元の終わりの年の隣と、途中から始まる隣（%s）のどちらとも違う色になる',
    (_name, manual) => {
      const root = project([
        spans('t0', [1000, 1200, BLUE]), spans('tw', [1200, null, BLUE]), spans('t1', [1300, null, ORANGE, manual]),
      ]);
      const { state } = recorded(root, [end('t0', 1000, 1500)]);
      expect([1100, 1250, 1350].map((year) => fill(state, 't0', year))).toEqual([BLUE, GREEN, GREEN]);
      expect([fill(state, 'tw', 1350), fill(state, 't1', 1350), starts(state, 'tw'), starts(state, 't1')])
        .toEqual([BLUE, ORANGE, [1200], [1300]]);
    },
  );

  it('延ばした地物が手動の色なら、延ばした期間の途中から始まる自動配色の隣と同じ色でも、どちらも変わらない', () => {
    const root = project([spans('t0', [1000, 1200, BLUE, true]), spans('t1', [1300, null, BLUE])]);
    const { state } = recorded(root, [end('t0', 1000, 1400)]);
    expect([starts(state, 't0'), fill(state, 't0', 1350), starts(state, 't1'), fill(state, 't1', 1350)])
      .toEqual([[1000], BLUE, [1300], BLUE]);
  });

  it('終わりを延ばすのと一緒に名前を変えると、延ばした期間も新しい名前になり、色も分かれる', () => {
    const root = project([spans('t0', [1000, 1200, BLUE]), spans('t1', [1200, null, BLUE])]);
    const t0 = asFeatureId('t0');
    const at = timePointYear(1100);
    const attributes = { ...valuesFromFeature(featureByIdAt(root, at, t0)!), name: '改名' };
    const { command, state } = recorded(root, [end('t0', 1000, 1400), { featureId: t0, editTime: at, attributes }]);
    expect([1050, 1150, 1300].map((year) => featureByIdAt(state, timePointYear(year), t0)?.attributes.name))
      .toEqual(['leaf-t0', '改名', '改名']);
    expect([fill(state, 't0', 1150), fill(state, 't0', 1300), fill(state, 't1', 1300)]).toEqual([BLUE, ORANGE, BLUE]);
    expect(command.undo(state).state).toBe(root);
    expect(command.redo(root).state).toBe(state);
  });
});

describe('B388 — 存続期間を確定して、取り消し・やり直し・保存を通す', () => {
  it('上位領域が新しく居る年の下位領域を、開き直しても保つ', () => {
    // C は 1500 年からで、一覧は A だけ。F は 1000〜1300 年の間だけ C を上位領域にしている。
    const a = leafTile('A', 0, 0, 10, 10, 'C');
    const f = leafTile('F', 20, 0, 10, 10, 'C');
    const topF = leafTile('F', 20, 0, 10, 10);
    const root = project([
      history('C', [{ year: 1500, features: [aggregate('C')], vertices: [] }]),
      history('A', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
      history('F', [
        { year: 1000, features: [f.feature], vertices: f.vertices },
        { year: 1300, features: [topF.feature], vertices: topF.vertices },
      ]),
    ]);
    expect(loadIssues(reopened(root))).toEqual([]);
    const owner = root.histories.find((h) => h.featureId === asFeatureId('C'))!;
    const original = owner.series.entries.find((e) => e.start.year === 1500)!;
    const { result } = started(root, buildChangeStartIntent(owner.featureId, original.anchor.id, timePointYear(1000)));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
    const executed = result.command.execute(root).state;
    expect(executed).toBe(result.state);
    const undone = result.command.undo(executed).state;
    expect(projectsEqual(undone, root)).toBe(true);
    const redone = result.command.redo(undone).state;
    expect(projectsEqual(redone, executed)).toBe(true);
    const loaded = reopened(redone);
    expect(loadIssues(loaded)).toEqual([]);
    const { features } = effectiveStateAt(loaded, timePointYear(1100), calendar);
    expect(features.find((x) => x.id === owner.featureId)?.kind).toBe('aggregate');
    expect(childIdsIn(features, owner.featureId).map(String).sort()).toEqual(['A', 'F']);
  });

  it.each(['start', 'delete'] as const)('土地を返したあとに持ち主のいない歴史を残さない: %s', (operation) => {
    const a = leafTile('A', 20, 0, 10, 10, 'B');
    const d = leafTile('D', 0, 0, 20, 10, 'B', [a]);
    if (d.feature.kind !== 'leaf') throw new Error('直轄領の見本は末端地物');
    const dd = createLeafFeature(d.feature.id, d.feature.attributes, d.feature.color, d.feature.shape,
      { parentId: asFeatureId('B'), directDomain: true });
    const unchanged = history('X', [{ year: 800, features: [leaf('X', ids4('x'))],
      vertices: bodies('x', box(50, 60, 20, 30)) }]);
    const root = project([
      history('B', [
        { year: 1000, features: [aggregate('B')], vertices: [] },
        { year: 1500, features: [aggregate('B')], vertices: [] },
      ]),
      history('A', [
        { year: 1000, features: [a.feature], vertices: a.vertices },
        ...(operation === 'delete' ? [{ year: 1500, features: [a.feature], vertices: a.vertices }] : []),
      ]),
      history('D', [
        { year: 1000, end: 1500, features: [dd], vertices: d.vertices },
        { year: 1500, features: [], vertices: [] },
      ]),
      unchanged,
    ]);
    const intent = operation === 'start'
      ? buildChangeStartIntent(asFeatureId('A'), anchorOf('A', 1000), timePointYear(1500))
      : buildDeleteAnchorIntent(asFeatureId('A'), anchorOf('A', 1000));
    expect(loadIssues(reopened(root))).toEqual([]);
    const { result } = started(root, intent);
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
    const executed = result.command.execute(root).state;
    expect(executed).toBe(result.state);
    expect(executed.histories.find((h) => h.featureId === unchanged.featureId)).toBe(unchanged);
    const undone = result.command.undo(executed).state;
    expect(projectsEqual(undone, root)).toBe(true);
    const redone = result.command.redo(undone).state;
    expect(projectsEqual(redone, executed)).toBe(true);
    const loaded = reopened(redone);
    expect(loadIssues(loaded)).toEqual([]);
    expect(loaded.histories.some((h) => h.featureId === asFeatureId('D'))).toBe(false);
  });
});

describe('B517・B518 — 開始年を動かしても、国は途切れず、終わりの年も変わらない', () => {
  // 国 P は 1000 年から始まり、1500 年に名前が変わり、2000 年に終わる。1000 年の歴史の錨の終わりは、終わりを
  // 入力してから改名すれば 1500 年と書かれ、改名してから入力すれば書かれない。どちらも見た目は同じ記録。
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const b = leafTile('b', 10, 0, 10, 10, 'P', [a]);
  const renamed = { ...aggregate('P'), attributes: createBasicAttributes('後の国', 0, 1) };
  const rootWith = (writtenEnd: number | undefined): DomainRoot => project([
    history('P', [
      { year: 1000, ...(writtenEnd === undefined ? {} : { end: writtenEnd }), features: [aggregate('P')], vertices: [] },
      { year: 1500, end: 2000, features: [renamed], vertices: [] },
    ]),
    history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
    history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
  ]);

  it.each([1500, undefined])('空いた年は前の名前の国が続き、州は国の下に居る（1000 年の歴史の錨に書かれた終わり: %s）', (writtenEnd) => {
    const root = rootWith(writtenEnd);
    const intent = buildChangeStartIntent(asFeatureId('P'), anchorOf('P', 1500), timePointYear(1600));
    const { result } = started(root, intent);
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
    const after = result.command.execute(root).state;
    const at = (year: number) => existingSliceAt(after.histories, timePointYear(year), calendar).features;
    expect(at(1550).find((f) => f.id === asFeatureId('P'))?.attributes.name).not.toBe('後の国');
    expect(at(1550).map((f) => [String(f.id), f.parentId])).toEqual([['P', undefined], ['a', 'P'], ['b', 'P']]);
    expect(at(1600).find((f) => f.id === asFeatureId('P'))?.attributes.name).toBe('後の国');
    expect(at(2000).map((f) => String(f.id))).toEqual(['a', 'b']);
    // 押す前の空打ちも同じ記録を出す。
    const preview = previewAnchorIntervalForRoot(root, intent);
    if (!preview.ok) throw new Error(preview.reason.code);
    expect(projectsEqual(preview.finalState, after)).toBe(true);
    expect(loadIssues(reopened(after))).toEqual([]);
  });

  it('終わりの書かれていなかった 1 つ前の歴史の錨は終わりなしのままで、その終わりを消す操作は何も変えないと断る', () => {
    // 国（集約地物）と、末端地物の両方で見る。
    const named = (name: string): Feature => ({ ...leaf('Z', ids4('z')), attributes: createBasicAttributes(name, 0, 1) });
    const z = bodies('z', box(50, 60, 0, 10));
    const root = project([...rootWith(undefined).histories, history('Z', [
      { year: 1000, features: [named('前')], vertices: z },
      { year: 1500, end: 2000, features: [named('後')], vertices: z },
    ])]);
    for (const id of ['P', 'Z']) {
      const { result } = started(root, buildChangeStartIntent(asFeatureId(id), anchorOf(id, 1500), timePointYear(1600)));
      if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
      const entries = result.state.histories.find((h) => h.featureId === asFeatureId(id))!.series.entries;
      expect(entries.map((e) => [e.start.year, e.end?.year ?? null])).toEqual([[1000, null], [1600, 2000]]);
      expect(previewAnchorIntervalForRoot(result.state, buildSetEndIntent(asFeatureId(id), anchorOf(id, 1000), null)))
        .toEqual({ ok: false, reason: { code: 'noChange' } });
    }
  });

  it.each([1500, undefined])('下位領域が増える年の、中身の同じ国の歴史の錨は、動かすことも削除することもできる（%s）', (writtenEnd) => {
    // b は 1500 年から国の下。どちらの操作でも、国の下位領域はその年の所属のまま。
    const root = project([
      history('P', [
        { year: 1000, ...(writtenEnd === undefined ? {} : { end: writtenEnd }), features: [aggregate('P')], vertices: [] },
        { year: 1500, end: 2000, features: [aggregate('P')], vertices: [] },
      ]),
      history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
      history('b', [{ year: 1500, features: [b.feature], vertices: b.vertices }]),
    ]);
    const startsAfter = (intent: AnchorIntervalEditIntent): readonly number[] => {
      const { result } = started(root, intent);
      if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
      expect([1400, 1550].map((year) => featuresAt(result.state, timePointYear(year)).map((f) => String(f.id)).sort())).toEqual([['P', 'a'], ['P', 'a', 'b']]);
      return result.state.histories.find((h) => h.featureId === asFeatureId('P'))!.series.entries.map((e) => e.start.year);
    };
    expect(startsAfter(buildChangeStartIntent(asFeatureId('P'), anchorOf('P', 1500), timePointYear(1600)))).toEqual([1000, 1600]);
    expect(startsAfter(buildDeleteAnchorIntent(asFeatureId('P'), anchorOf('P', 1500)))).toEqual([1000]);
  });
});

describe('B398: さらに上の集約地物も実際に消える場合だけ知らせる', () => {
  it.each([
    { move: false, until: 4000, sibling: false },
    { move: true, until: 3500, sibling: false },
    { move: false, until: 4000, sibling: true },
  ])('確定と予告が消える区間だけを言う ($move, $sibling)', ({ move, until, sibling }) => {
    const d = () => ({...aggregate('D'), parentId: asFeatureId('U')});
    const f = leaf('F', ids4('f'), 'D');
    const j = leaf('J', ids4('j'), 'D');
    const k = leaf('K', ids4('k'), 'U');
    const root = reopened(project([
      history('U', [{ year: 2000, features: [aggregate('U')], vertices: [] }]),
      ...(sibling ? [history('K', [{year: 2000, features: [k], vertices: bodies('k', box(40, 50, 0, 10))}])] : []),
      history('D', [
        { year: 2000, features: [d()], vertices: [] },
        { year: 3000, features: [d()], vertices: [] },
        { year: 4000, features: [d()], vertices: [] },
      ]),
      history('F', [
        { year: 1000, features: [leaf('F', ids4('f'))], vertices: bodies('f', box(0, 10, 0, 10)) },
        { year: 3000, end: 4000, features: [f], vertices: bodies('f', box(0, 10, 0, 10)) },
      ]),
      history('J', [{ year: 4000, features: [j], vertices: bodies('j', box(20, 30, 0, 10)) }]),
    ]));
    expect(loadIssues(root)).toEqual([]);
    const id = asFeatureId('F');
    const anchor = anchorOf('F', 3000);
    const intent = move ? buildChangeStartIntent(id, anchor, timePointYear(3500)) : buildDeleteAnchorIntent(id, anchor);
    const preview = previewAnchorIntervalForRoot(root, intent);
    const applied = started(root, intent);
    if (!preview.ok || applied.result.status !== PROCESS_STATUS.Committed) throw new Error(applied.result.status);
    expect(applied.cascaded).toEqual(preview.cascaded);
    expect(applied.cascaded.map((c) => [c.featureId, c.at.year, c.returnsAt?.year ?? null, c.whole]))
      .toEqual(sibling ? [['D', 3000, until, false]] : [['D', 3000, until, false], ['U', 3000, until, false]]);
    const after = applied.result.state;
    expect(projectsEqual(after, preview.finalState)).toBe(true);
    expect(after.histories.find((h) => h.featureId === asFeatureId('U')))
      .toEqual(root.histories.find((h) => h.featureId === asFeatureId('U')));
    expect(checkBeforeSave(after, calendar)).toEqual([]);
    expect(loadIssues(reopened(after))).toEqual([]);
    const undone = applied.result.command.undo(after).state;
    expect(projectsEqual(undone, root)).toBe(true);
    expect(projectsEqual(applied.result.command.execute(undone).state, after)).toBe(true);
  });
});

describe('B410: 存在しない直轄領と共有頂点の存続期間の編集', () => {
  const q = 'shared';
  /** 上位領域 `parent` の直轄領（印のある末端地物）。 */
  const domainOf = (id: string, vertexIds: readonly string[], parent: string): LeafFeature =>
    createLeafFeature(
      asFeatureId(id), createBasicAttributes(`${id}の名`, 0, 9999), COLOR,
      createShape([createTerritoryRing(asRingId(`r-${id}`), vertexIds.map(asVertexId))]),
      { parentId: asFeatureId(parent), directDomain: true },
    );

  it('上位領域の終わりを延ばして、それまで存在しなかった直轄領が古い座標で現れるなら、現れる年を言って断る（B410 の残り）', () => {
    // B は 500〜2500 年の末端地物。直轄領 T1 の 1750〜2750 年の記録は、頂点 g2_0 を移動前の座標で持つが、B が
    // 末端地物の年は存在しない。隣の T2 は 2000〜2375 年に g2_0 を移動後の座標で持つ。B の終わりを 3000 年へ
    // 延ばすと、直轄領から参照される B は 2250 年から集約地物になり、T1 がそこから存在し始めて T2 と食い違う。
    const t0 = ['g0_0', 'g1_0', 'g1_1', 'g0_1'];
    const t1 = ['g1_0', 'g2_0', 'g2_1', 'g1_1'];
    const t2 = ['g2_0', 'g3_0', 'g3_1', 'g2_1'];
    const bv = ['Bv0', 'Bv1', 'Bv2', 'Bv3'];
    const moved: Corner = [20.3, 0.3];
    const root = project([
      history('T0', [{ year: 2750, end: 3000, features: [domainOf('T0', t0, 'B')], vertices: bodies('', box(0, 10, 0, 10), t0) }]),
      history('T1', [
        { year: 1750, end: 2750, features: [domainOf('T1', t1, 'B')], vertices: bodies('', box(10, 20, 0, 10), t1) },
        { year: 2750, end: 3000, features: [domainOf('T1', t1, 'B')], vertices: bodies('', [[10, 0], moved, [20, 10], [10, 10]], t1) },
      ]),
      history('T2', [
        { year: 0, end: 1000, features: [leaf('T2', t2)], vertices: bodies('', box(20, 30, 0, 10), t2) },
        { year: 2000, end: 2375, features: [leaf('T2', t2)], vertices: bodies('', [moved, [30, 0], [30, 10], [20, 10]], t2) },
        { year: 2750, features: [leaf('T2', t2)], vertices: bodies('', [moved, [30, 0], [30, 10], [20, 10]], t2) },
      ]),
      history('B', [
        { year: 500, end: 2250, features: [leaf('B', bv)], vertices: bodies('', box(100, 110, 0, 10), bv) },
        { year: 2250, end: 2500, features: [leaf('B', bv)], vertices: bodies('', box(100, 110, 0, 10), bv) },
      ]),
    ]);
    // テストデータは、末端地物の B が直轄領から参照される構成（開くときの検査で修復の確認が出る）。
    // 座標の食い違いは無い。
    expect(loadIssues(root)).not.toContain(INCONSISTENCY.VertexCoordinateDivergence);
    const intent = buildSetEndIntent(asFeatureId('B'), anchorOf('B', 2250), timePointYear(3000));
    // 終わりを延ばすと、存在しなかった直轄領 T0・T1 が 2500 年から 2 つとも存在するようになる。
    // 直轄領を 1 つに保つルールに反するので、組み立ての段階で年と上位領域の名前を表示して拒否する
    // （B379）。食い違いの有無に依存しないので、座標が一致している場合でも同じく拒否する。
    const begun = bindingOf(root).start(intent);
    expect(begun.ok).toBe(false);
    if (begun.ok) return;
    expect(begun.reason.code).toBe('parentLeafWithChildren');
    expect(intervalRejectionMessage(begun.reason)).toContain('2500年');
  });

  it('直轄領を、上位領域が居るより古い年に終わったことにする編集は断る（印の無い面として古い座標が現れない。B410 の残り）', () => {
    // 直轄領 T5 の 0〜500 年の記録は頂点 g2_1 を移動前の座標で持つが、上位領域 B2 は 1750 年からしか
    // 集約地物でないので存在しない。隣の T6 は 250 年から g2_1 を移動後の座標で持つ。T5 が存在するのは 1750
    // 年からなので、375 年で終わらせることはできない。
    const t5 = ['g1_1', 'g2_1', 'g2_2', 'g1_2'];
    const t6 = ['g2_1', 'g3_1', 'g3_2', 'g2_2'];
    const moved: Corner = [20.3, 10.3];
    const root = project([
      history('T5', [
        { year: 0, end: 500, features: [domainOf('T5', t5, 'B2')], vertices: bodies('', box(10, 20, 10, 20), t5) },
        { year: 500, features: [domainOf('T5', t5, 'B2')], vertices: bodies('', [[10, 10], moved, [20, 20], [10, 20]], t5) },
      ]),
      history('T6', [
        { year: 250, end: 2750, features: [leaf('T6', t6)], vertices: bodies('', [moved, [30, 10], [30, 20], [20, 20]], t6) },
        { year: 2750, features: [leaf('T6', t6)], vertices: bodies('', [moved, [30, 10], [30, 20], [20, 20]], t6) },
      ]),
      history('B2', [{ year: 1750, end: 3000, features: [aggregate('B2')], vertices: [] }]),
    ]);
    expect(loadIssues(root)).toEqual([]);
    const intent = buildEndHereIntent(asFeatureId('T5'), anchorOf('T5', 0), timePointYear(375));
    const begun = bindingOf(root).start(intent);
    expect(begun.ok ? 'ok' : begun.reason.code).toBe('endNotAfterStart');
  });

  it('直轄領が無くても、その年に存在しない集約地物の錨に残った頂点とは比べない（開くときの検査と同じ範囲。壊れた材料）', () => {
    // B は 1500〜2500 年の集約地物の記録で、下位領域 F は 2000 年まで。2000〜2500 年の B は存在しない。B の歴史の錨に
    // 頂点 q が残っている（作成処理はどれも pruneVertexStore を通すので、アプリでは作れない形）。C は 2600 年から q
    // を別の座標で参照する。
    const cIds = ['c0', 'c1', 'q', 'c3'];
    const root = project([
      history('B', [{ year: 1500, end: 2500, features: [aggregate('B')], vertices: [createVertex(asVertexId('q'), { lon: 10, lat: 10 })] }]),
      history('F', [{ year: 1500, end: 2000, features: [leaf('F', ids4('f'), 'B')], vertices: bodies('f', box(100, 110, 0, 10)) }]),
      history('C', [{ year: 2600, features: [leaf('C', cIds)], vertices: bodies('c', [[0, 0], [10, 0], [11, 11], [0, 10]], cIds) }]),
    ]);
    const intent = buildChangeStartIntent(asFeatureId('C'), anchorOf('C', 2600), timePointYear(2300));
    // 開くときの検査は、2300 年の B は存在しないので、その錨の頂点を出さず、食い違いを言わない。
    expect(loadIssues(builtOnly(root, intent))).not.toContain(INCONSISTENCY.VertexCoordinateDivergence);
    const { result } = started(root, intent);
    expect(result.status === PROCESS_STATUS.Rejected ? result.message : result.status).toBe(PROCESS_STATUS.Committed);
  });

  /**
   * 直轄領 D は 2500 年まで、共有頂点 q を C が移動した後の座標とは異なる座標で持つ。2000 年からは、`present` では
   * 集約地物 B の直轄領のまま、`dissolved` では B が終わった後の最上位の地物、`absent`・`returns` ではまだ
   * 始まっていない国 Z を指す記録（`returns` の Z は 2350 年から始まる）。
   */
  function witness(ending: boolean, visibility: 'absent' | 'present' | 'returns' | 'dissolved' = 'absent'): DomainRoot {
    const dUnder = (parent: string): LeafFeature => createLeafFeature(
      asFeatureId('D'), createBasicAttributes('Dの名', 0, 9999), COLOR,
      createShape([createTerritoryRing(asRingId('r-D'), ['d0', q, 'd2', 'd3'].map(asVertexId))]),
      { parentId: asFeatureId(parent), directDomain: true },
    );
    const dVertices = bodies('d', box(0, 10, 10, 20), ['d0', q, 'd2', 'd3']);
    const toZ = visibility === 'absent' || visibility === 'returns';
    const z = visibility === 'returns' ? { year: 2350, end: 2500 } : { year: 2700 };
    const da = [q, 'a1', 'a2', 'a3'];
    const ca = ['c0', 'c1', q, 'c3'];
    const a1 = box(10, 20, 10, 20);
    const a2: readonly Corner[] = [[11, 11], ...a1.slice(1)];
    const c2: readonly Corner[] = [[0, 0], [10, 0], [11, 11], [0, 10]];
    const b = { year: 1500, end: visibility === 'present' ? 2500 : 2000 };
    return reopened(project([
      history('B', [{ ...b, features: [aggregate('B')], vertices: [] }]),
      history('D', [
        { year: 1500, end: toZ ? 2000 : 2500, features: [dUnder('B')], vertices: dVertices },
        ...(toZ ? [{ year: 2000, end: 2500, features: [dUnder('Z')], vertices: dVertices }] : []),
      ]),
      history('F', [{ ...b, features: [leaf('F', ids4('f'), 'B')], vertices: bodies('f', box(-10, 0, 20, 30)) }]),
      ...(toZ ? [
        history('Z', [{ ...z, features: [aggregate('Z')], vertices: [] }]),
        history('G', [{ ...z, features: [leaf('G', ids4('g'), 'Z')], vertices: bodies('g', box(-10, 0, 40, 50)) }]),
      ] : []),
      ...(ending ? [history('A', [
        { year: 0, features: [leaf('A', da)], vertices: bodies('a', a1, da) },
        { year: 2200, features: [leaf('A', da)], vertices: bodies('a', a2, da) },
      ])] : []),
      history('C', [{ year: ending ? 0 : 2600, ...(ending ? {end: 2100} : {}), features: [leaf('C', ca)],
        vertices: bodies('c', ending ? box(0, 10, 0, 10) : c2, ca) }]),
    ]));
  }

  it('見えない直轄領の古い座標があっても、その年に存在する面同士の新しい食い違いは断る', () => {
    const root = witness(true);
    expect(loadIssues(root)).toEqual([]);
    expect(checkBeforeSave(root, calendar)).toEqual([]);
    expect(existingSliceAt(root.histories, timePointYear(2200), calendar).features.map((f) => f.id)).not.toContain(asFeatureId('D'));
    const intent = buildSetEndIntent(asFeatureId('C'), anchorOf('C', 0), timePointYear(2400));
    expect(loadIssues(reopened(builtOnly(root, intent)))).toContain(INCONSISTENCY.VertexCoordinateDivergence);
    const original = serialize(root);
    const { result } = started(root, intent);
    expect(serialize(root)).toEqual(original);
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status === PROCESS_STATUS.Rejected) {
      expect(result.message).toContain('2200年');
    }
  });

  it.each([
    { visibility: 'absent', refusalYear: null },
    { visibility: 'present', refusalYear: 2300 },
    { visibility: 'dissolved', refusalYear: 2300 },
    { visibility: 'returns', refusalYear: 2350 },
  ] as const)('直轄領との食い違いは存在する年だけ断る ($visibility)', ({ visibility, refusalYear }) => {
    const root = witness(false, visibility);
    expect(loadIssues(root)).toEqual([]);
    expect(checkBeforeSave(root, calendar)).toEqual([]);
    const intent = buildChangeStartIntent(asFeatureId('C'), anchorOf('C', 2600), timePointYear(2300));
    const original = serialize(root);
    const { result } = started(root, intent);
    expect(serialize(root)).toEqual(original);
    if (refusalYear !== null) {
      expect(result.status).toBe(PROCESS_STATUS.Rejected);
      if (result.status === PROCESS_STATUS.Rejected) {
        expect(result.message).toContain(`${String(refusalYear)}年`);
      }
      return;
    }
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status + ('message' in result ? ': ' + result.message : ''));
    expect(loadIssues(reopened(result.state))).toEqual([]);
    expect(checkBeforeSave(result.state, calendar)).toEqual([]);
    const undone = result.command.undo(result.state).state;
    expect(projectsEqual(undone, root)).toBe(true);
    expect(projectsEqual(result.command.redo(undone).state, result.state)).toBe(true);
  });
});
