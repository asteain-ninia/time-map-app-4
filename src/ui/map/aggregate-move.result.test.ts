// 集約地物を動かした確定の文と、結果の数え方。
//
//   npx vitest run src/ui/map/aggregate-move.result.test.ts

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type Resolution } from '../../domain/consistency/index';
import { eachInOwnSeries } from '../../domain/deletion/fixtures';
import { buildSnapshot } from '../../domain/editing/edit-flow';
import { moveVertexSet, planAggregateMove } from '../../domain/editing/move';
import { createAggregateFeature, createLeafFeature, withLeafShape, type Feature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../../domain/vertex';
import { createLiveShapeEditBinding } from '../consistency-binding';
import { buildSyntheticAggregateMoveProject, SYNTHETIC_MOVE_IDS as IDS } from '../e2e/synthetic-project';
import { featuresAt, verticesAt } from '../live-lookup';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { APP_STRINGS } from '../shell/strings';
import { aggregateMoveTrial, directAggregateMoveResult, editCommitNote, resolvedAggregateMoveResult } from './aggregate-move';
import { applyToEnd } from '../../test-support/apply-to-end';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const T = timePointYear(1000);
const ring = (id: string, ids: readonly string[]) =>
  createShape([createTerritoryRing(asRingId(id), ids.map((v) => asVertexId(v)))]);
const leaf = (id: string, parent: string, ids: readonly string[]) =>
  createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 9999), COLOR, ring(`r-${id}`, ids), {
    parentId: asFeatureId(parent),
  });
const project = (
  entries: ReadonlyArray<{ readonly year: number; readonly features: readonly Feature[] }>,
  extra: readonly Vertex[] = [],
): DomainProject => ({
  histories: [
    {
      featureId: asFeatureId('G'),
      series: {
        entries: entries.map((e) =>
          createAnchorEntry(
            createAnchor(asAnchorId(`a-${String(e.year)}`), {
              features: e.features,
              vertices: createVertexStore([
                ...['a', 'b', 'c', 'd', 'e', 's', 'f'].map((v, i) => createVertex(asVertexId(v), { lon: i, lat: i * i })),
                // 辺 d (3, 9) → e (4, 16) の途中。
                createVertex(asVertexId('m'), { lon: 3.5, lat: 12.5 }),
                ...extra,
              ]),
            }),
            timePointYear(e.year),
          ),
        ),
      },
    },
    {
      featureId: asFeatureId('隣'),
      series: {
        entries: [
          createAnchorEntry(
            createAnchor(asAnchorId('a-隣'), {
              features: [
                createLeafFeature(asFeatureId('隣'), createBasicAttributes('隣', 0, 9999), COLOR, ring('r-隣', ['s', 'n1', 'n2'])),
              ],
              vertices: createVertexStore(
                [['s', 5, 25], ['n1', 9, 0], ['n2', 9, 9]].map(([v, x, y]) =>
                  createVertex(asVertexId(v as string), { lon: x as number, lat: y as number }),
                ),
              ),
            }),
            T,
          ),
        ],
      },
    },
  ],
  settings: {
    calendarId: 'gregorian',
    gridSpacingDeg: 10,
    snapDistancePx: 50,
    autoColorDefault: true,
  },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  uiSettings: DEFAULT_UI_SETTINGS,
});

const G = createAggregateFeature(asFeatureId('G'), createBasicAttributes('G', 0, 9999), COLOR);
const S1 = leaf('州1', 'G', ['a', 'b', 'c']);
const S2 = leaf('州2', 'G', ['d', 'e', 's']);

describe('集約地物を動かした確定の文', () => {
  // このテストケース群は頂点を動かさない形で数え方だけを確認するため、移動だけを適用したテスト用のルートとして
  // `before` をそのまま渡す。
  const before = project([{ year: 1000, features: [G, S1, S2] }]);
  const plan = planAggregateMove(asFeatureId('G'), featuresAt(before, T));

  it('直接の確定は計画のとおり', () => {
    expect(editCommitNote(directAggregateMoveResult(plan), null)).toBe(APP_STRINGS.moveAggregateDone(2, 1));
  });

  it('頂点が動いただけなら、解決を通っても全部を動かした数に数える', () => {
    const after = project([{ year: 1000, features: [G, S1, S2] }]);
    expect(resolvedAggregateMoveResult(before, { ...after, histories: before.histories }, T, plan)).toEqual({
      movedLeafCount: 2,
      trimmedLeafCount: 0,
      fixedVertexCount: 1,
    });
  });

  it('板で削られた州は動かした数に入れず、削った数を言う', () => {
    const trimmed = withLeafShape(S2, ring('new-r', ['d', 'e', 'f']));
    const after = project([{ year: 1000, features: [G, S1, trimmed] }]);
    const result = resolvedAggregateMoveResult(before, after, T, plan);
    expect(result).toEqual({ movedLeafCount: 1, trimmedLeafCount: 1, fixedVertexCount: 0 });
    expect(editCommitNote(result, null)).toBe(
      `${APP_STRINGS.moveAggregateDone(1, 0)}${APP_STRINGS.moveAggregateTrimmed(1)}`,
    );
  });

  it('後の年の錨だけで削られた州も削った数に入る。押した年の頂点はまだ引いている', () => {
    const later = withLeafShape(S2, ring('new-r', ['d', 'e', 'f']));
    const after = project([
      { year: 1000, features: [G, S1, S2] },
      { year: 1500, features: [G, S1, later] },
    ]);
    expect(resolvedAggregateMoveResult(before, after, T, plan)).toEqual({
      movedLeafCount: 1,
      trimmedLeafCount: 1,
      fixedVertexCount: 1,
    });
  });

  it('優先した州の辺の途中に共有頂点が入っただけなら、削った数に入れない（後の年の錨も同じ。B198）', () => {
    // 州 2 の辺 d→e の途中に m が入っただけ。輪の id も替わる形で見る（輪の id で決めていない）。
    const shared = withLeafShape(S2, ring('new-r', ['d', 'm', 'e', 's']));
    const after = project([
      { year: 1000, features: [G, S1, shared] },
      { year: 1500, features: [G, S1, shared] },
    ]);
    expect(resolvedAggregateMoveResult(before, after, T, plan)).toEqual({
      movedLeafCount: 2,
      trimmedLeafCount: 0,
      fixedVertexCount: 1,
    });
  });

  it('押した年より前の錨の辺の途中に共有頂点が入っただけでも、削った数に入れない（B368: 前の年の錨にも入れる）', () => {
    // 重なりの解決は、削った角を優先した州の辺の、押した年（1000 年）より前の錨（500 年）にも入れる。
    const earlier = project([
      { year: 500, features: [G, S1, S2] },
      { year: 1000, features: [G, S1, S2] },
    ]);
    const shared = withLeafShape(S2, ring('r-州2', ['d', 'm', 'e', 's']));
    const after = project([
      { year: 500, features: [G, S1, shared] },
      { year: 1000, features: [G, S1, shared] },
    ]);
    const plan500 = planAggregateMove(asFeatureId('G'), featuresAt(earlier, T));
    expect(resolvedAggregateMoveResult(earlier, after, T, plan500)).toEqual({
      movedLeafCount: 2,
      trimmedLeafCount: 0,
      fixedVertexCount: 1,
    });
  });

  it('元の頂点が同じ座標の別の頂点に付け替わっただけなら、削った数に入れない（重なりの解決の付け替え。所有者の答え 2026-12-10）', () => {
    // 州 2 の d (3, 9) が、同じ座標にある相手の頂点 w に付け替わった。辺 w→e の途中に m も入っている。
    const repointed = withLeafShape(S2, ring('r-州2', ['w', 'm', 'e', 's']));
    const after = project([{ year: 1000, features: [G, S1, repointed] }], [createVertex(asVertexId('w'), { lon: 3, lat: 9 })]);
    expect(resolvedAggregateMoveResult(before, after, T, plan)).toEqual({
      movedLeafCount: 2,
      trimmedLeafCount: 0,
      fixedVertexCount: 1,
    });
  });

  it('対照: 元の頂点の代わりに入った頂点が別の座標なら、削った数に入る', () => {
    // w2 (3, 8) は d (3, 9) と別の点。元の頂点 d を落として別の角を作った削り。
    const notched = withLeafShape(S2, ring('r-州2', ['w2', 'e', 's']));
    const after = project([{ year: 1000, features: [G, S1, notched] }], [createVertex(asVertexId('w2'), { lon: 3, lat: 8 })]);
    expect(resolvedAggregateMoveResult(before, after, T, plan).trimmedLeafCount).toBe(1);
  });

  it('元の頂点が全部残っても、元の辺から外れた角が増えたなら削った数に入る', () => {
    // f (6, 36) は辺 d→e の上に無い（相手の角が辺に食い込んだ削り）。輪の id は元のまま。
    const notched = withLeafShape(S2, ring('r-州2', ['d', 'f', 'e', 's']));
    const after = project([{ year: 1000, features: [G, S1, notched] }]);
    expect(resolvedAggregateMoveResult(before, after, T, plan)).toEqual({
      movedLeafCount: 1,
      trimmedLeafCount: 1,
      fixedVertexCount: 1,
    });
  });

  it('後の年へ引き継いだら両方の経路で同じ文を添える', () => {
    const note = editCommitNote(directAggregateMoveResult(plan), { from: timePointYear(1000), to: timePointYear(1500), anchorCount: 2 });
    expect(note).toContain(APP_STRINGS.vertexCarriedForward('1000年', '1500年', 2));
    expect(editCommitNote(null, { from: timePointYear(1000), to: timePointYear(1500), anchorCount: 2 })).toBe(
      APP_STRINGS.vertexCarriedForwardSentence('1000年', '1500年', 2),
    );
  });
});

describe('E2E の合成データで、画面と同じ確定の束ねを通す', () => {
  // `e2e/aggregate-move.spec.ts` の「外の末端地物に重なる引き」と同じ移動操作（連邦を 1000 年に東へ 26 度・北へ 6
  // 度）と同じ選び方（州 C の組は州 C を、残りは隣の国を残す）。B198 で州 C の辺に州 B・隣の国の角が入っても、州 C
  // は削られていないので動かした数に入る（直す前は「下位領域 1 件を動かしました…2 件は重なりの解決で
  // 削りました」）。
  it('州 C を残した組では、州 C を動かした数に入れ、削ったのは州 B だけと数える', () => {
    const root = buildSyntheticAggregateMoveProject({ ...project([]), histories: [] });
    const at = timePointYear(1000);
    const features = featuresAt(root, at);
    const federation = features.find((f) => f.id === asFeatureId(IDS.federation))!;
    const movePlan = planAggregateMove(federation.id, features);
    const moved = moveVertexSet(movePlan.movingVertexIds, verticesAt(root, at), { dLon: 26, dLat: 6 });
    const proposal = createEditProposal(federation.id, at, buildSnapshot({ feature: federation, vertices: moved }));
    let n = 0;
    const binding = createLiveShapeEditBinding(
      {
        getRoot: () => root,
        nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
        nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
      },
      UI_COMMAND_LABEL.FeatureMove,
    );
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${first.status}`);
    const resolutions: Resolution[] = first.conflicts.map((c) => {
      const pair = [c.a.featureId, c.b.featureId];
      const keep = pair.includes(asFeatureId(IDS.stateC)) ? asFeatureId(IDS.stateC) : asFeatureId(IDS.neighbour);
      return { conflictId: c.id, priorityFeatureId: keep, adjustFeatureId: pair.find((id) => id !== keep)! };
    });
    const result = applyToEnd(binding, proposal)(resolutions);
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);

    // 前提: 州 C の輪は、元の 4 頂点の間に共有頂点が入った形（B198）。
    const stateCAfter = featuresAt(result.state, at).find((f) => f.id === asFeatureId(IDS.stateC));
    if (stateCAfter?.kind !== 'leaf') throw new Error('州 C が居ない');
    expect(stateCAfter.shape.rings[0]!.vertexIds.length).toBeGreaterThan(4);

    const counted = resolvedAggregateMoveResult(aggregateMoveTrial(root, proposal), result.state, at, movePlan);
    expect(counted).toEqual({ movedLeafCount: 2, trimmedLeafCount: 1, fixedVertexCount: 3 });
    expect(editCommitNote(counted, null)).toBe(
      `${APP_STRINGS.moveAggregateDone(2, 3)}${APP_STRINGS.moveAggregateTrimmed(1)}`,
    );
  });
});

describe('重なりの解決が、前の年の錨の角も相手の角へ付け替える（B368 の S6）', () => {
  it('画面と同じ確定: 州 Q の 500 年の錨の角 d が相手の角 e に替わっても、Q は削った数に入らない', () => {
    // 国 G の州 P（東）・Q（西）は、外の面情報 O と角 d (10,0) を共有する（そのため d は動かない）。X は P の南に
    // 接し、d と同じ位置に別の頂点 e を持つ。G を 1000 年に南へ 2 動かすと P が X に食い込む。X を優先して P を
    // 削ると、P の角 d は e に揃い、d を使う Q・O も、前の年の錨から e を引く。
    const at: Record<string, readonly [number, number]> = {
      d: [10, 0], e: [10, 0], o0: [0, -10], o1: [10, -10], o3: [0, 0], x2: [25, -10], x3: [25, 0],
      p1: [20, 0], p2: [20, 10], q1: [10, 10], q2: [0, 10],
    };
    const hist = (feature: Feature, ids: readonly string[], years: readonly number[]) => ({
      featureId: feature.id,
      series: {
        entries: years.map((y, i) =>
          createAnchorEntry(
            createAnchor(asAnchorId(`${String(feature.id)}-${String(y)}`), {
              features: [feature],
              vertices: createVertexStore(ids.map((v) => createVertex(asVertexId(v), { lon: at[v]![0], lat: at[v]![1] }))),
            }),
            timePointYear(y),
            i + 1 < years.length ? timePointYear(years[i + 1]!) : null,
          ),
        ),
      },
    });
    const outside = (id: string, ids: readonly string[]) =>
      hist(createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 9999), COLOR, ring(`r-${id}`, ids)), ids, [0]);
    const P = ['d', 'p1', 'p2', 'q1'];
    const Q = ['o3', 'd', 'q1', 'q2'];
    const nation = createAggregateFeature(asFeatureId('国'), createBasicAttributes('国', 0, 9999), COLOR);
    const root: DomainProject = {
      ...project([]),
      histories: [
        hist(nation, [], [500]),
        hist(leaf('P', '国', P), P, [500]),
        hist(leaf('Q', '国', Q), Q, [500]),
        outside('O', ['o0', 'o1', 'd', 'o3']),
        outside('X', ['e', 'o1', 'x2', 'x3']),
      ],
    };
    const features = featuresAt(root, T);
    const movePlan = planAggregateMove(nation.id, features);
    const proposal = createEditProposal(
      nation.id,
      T,
      buildSnapshot({ feature: nation, vertices: moveVertexSet(movePlan.movingVertexIds, verticesAt(root, T), { dLon: 0, dLat: -2 }) }),
    );
    let n = 0;
    const binding = createLiveShapeEditBinding(
      {
        getRoot: () => root,
        nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
        nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
      },
      UI_COMMAND_LABEL.FeatureMove,
    );
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`ダイアログが出ない: ${first.status}`);
    const outsiders = new Set([asFeatureId('X'), asFeatureId('O')]);
    const result = applyToEnd(binding, proposal)(
      first.conflicts.map((conflict) => {
        const [keep, trim] = outsiders.has(conflict.a.featureId)
          ? [conflict.a.featureId, conflict.b.featureId]
          : [conflict.b.featureId, conflict.a.featureId];
        return { conflictId: conflict.id, priorityFeatureId: keep, adjustFeatureId: trim };
      }),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
    const citedBy = (id: string, year: number): readonly string[] => {
      const f = featuresAt(result.state, timePointYear(year)).find((x) => x.id === asFeatureId(id));
      return f?.kind === 'leaf' ? f.shape.rings[0]!.vertexIds.map(String) : [];
    };
    // 前提: 前の年（700 年）の Q と O も e を引き、O の歴史の錨は増えない。
    for (const id of ['Q', 'O']) expect(citedBy(id, 700), id).toContain('e');
    expect(result.state.histories.find((h) => h.featureId === asFeatureId('O'))!.series.entries).toHaveLength(1);
    const counted = resolvedAggregateMoveResult(aggregateMoveTrial(root, proposal), result.state, T, movePlan);
    expect(counted.trimmedLeafCount).toBe(1);
    expect(counted.movedLeafCount).toBe(1);
  });
});

describe('削りでできた角が、引く前の頂点の座標にたまたま戻る（GPT の審査の指摘）', () => {
  // 下位領域 A（(0,-10)・d(5,0)・(0,10)・(-10,0)）と外の面 B（(0,-10)・(15,-10)・(15,10)・(0,10)・e(5,0)）は両端の 2
  // 点を共有し、中央の点だけ［共有を解く］で d と e に分けてある（同じ座標の別の頂点）。A と、離れた下位領域 C
  // をまとめた集約地物 G を［動かす］で東へ 2 度引くと、両端は動かず d が (7,0) へ動いて A が B に食い込む。B を
  // 優先して A を削ると、A の角は e(5,0) になり、引く前の d と同じ座標に戻る。A は移動した分を削られて元に
  // 戻ったので、削った数に入る。
  const v = (id: string, lon: number, lat: number) => createVertex(asVertexId(id), { lon, lat });
  const at = timePointYear(1000);
  const one = (owner: string, features: readonly Feature[], vertices: readonly Vertex[]) => ({
    featureId: asFeatureId(owner),
    series: { entries: [createAnchorEntry(createAnchor(asAnchorId(`a-${owner}`), { features, vertices: createVertexStore(vertices) }), at)] },
  });
  const g = createAggregateFeature(asFeatureId('G'), createBasicAttributes('G', 0, 9999), COLOR);
  const a = leaf('A', 'G', ['p0', 'd', 'p1', 'w']);
  const c = leaf('C', 'G', ['c0', 'c1', 'c2', 'c3']);
  const b = createLeafFeature(asFeatureId('B'), createBasicAttributes('B', 0, 9999), COLOR, ring('r-B', ['p0', 'b1', 'b2', 'p1', 'e']));
  // G の錨に A・C を並べて書き、A・C の自分の歴史の錨へ写す（ファイルを開いた後の形。B58）。
  const root: DomainProject = {
    ...project([]),
    histories: eachInOwnSeries(
      [
        one('G', [g, a, c], [v('p0', 0, -10), v('d', 5, 0), v('p1', 0, 10), v('w', -10, 0), v('c0', -30, -5), v('c1', -20, -5), v('c2', -20, 5), v('c3', -30, 5)]),
        one('B', [b], [v('p0', 0, -10), v('b1', 15, -10), v('b2', 15, 10), v('p1', 0, 10), v('e', 5, 0)]),
      ],
      getCalendar('gregorian'),
    ),
  };

  it('A は削った数に入り、動かした数は C の 1 件', () => {
    const features = featuresAt(root, at);
    const movePlan = planAggregateMove(asFeatureId('G'), features);
    const moved = moveVertexSet(movePlan.movingVertexIds, verticesAt(root, at), { dLon: 2, dLat: 0 });
    const proposal = createEditProposal(asFeatureId('G'), at, buildSnapshot({ feature: g, vertices: moved }));
    let n = 0;
    const binding = createLiveShapeEditBinding(
      {
        getRoot: () => root,
        nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
        nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
      },
      UI_COMMAND_LABEL.FeatureMove,
    );
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${first.status}`);
    const result = applyToEnd(binding, proposal)(
      first.conflicts.map((cf) => ({ conflictId: cf.id, priorityFeatureId: asFeatureId('B'), adjustFeatureId: asFeatureId('A') })),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
    // 前提: A の角は e (5,0) に揃い、d は使われていない。
    const aAfter = featuresAt(result.state, at).find((f) => f.id === asFeatureId('A'));
    if (aAfter?.kind !== 'leaf') throw new Error('A が居ない');
    expect(aAfter.shape.rings[0]!.vertexIds.map(String)).toContain('e');
    expect(aAfter.shape.rings[0]!.vertexIds.map(String)).not.toContain('d');

    expect(resolvedAggregateMoveResult(aggregateMoveTrial(root, proposal), result.state, at, movePlan)).toEqual({
      movedLeafCount: 1,
      trimmedLeafCount: 1,
      fixedVertexCount: 2,
    });
  });
});
