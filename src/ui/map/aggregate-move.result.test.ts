// 集約地物を動かした確定の文と、結果の数え方。
//
//   npx vitest run src/ui/map/aggregate-move.result.test.ts

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type Resolution } from '../../domain/consistency/index';
import { buildSnapshot } from '../../domain/editing/edit-flow';
import { moveVertexSet, planAggregateMove } from '../../domain/editing/move';
import { createAggregateFeature, createLeafFeature, withLeafShape, type Feature } from '../../domain/feature';
import { createGeoParams } from '../../domain/geo/geo-params';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../../domain/vertex';
import { createLiveShapeEditBinding } from '../consistency-binding';
import { buildSyntheticAggregateMoveProject, SYNTHETIC_MOVE_IDS as IDS } from '../e2e/synthetic-project';
import { featuresAt, verticesAt } from '../live-lookup';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { APP_STRINGS } from '../shell/strings';
import { directAggregateMoveResult, editCommitNote, resolvedAggregateMoveResult } from './aggregate-move';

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
    geo: createGeoParams(40000, 0.0034),
    gridSpacingDeg: 10,
    snapDistancePx: 50,
    autoColorDefault: true,
  },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
});

const G = createAggregateFeature(asFeatureId('G'), createBasicAttributes('G', 0, 9999), COLOR, [
  asFeatureId('州1'),
  asFeatureId('州2'),
]);
const S1 = leaf('州1', 'G', ['a', 'b', 'c']);
const S2 = leaf('州2', 'G', ['d', 'e', 's']);

describe('集約地物を動かした確定の文', () => {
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
    const note = editCommitNote(directAggregateMoveResult(plan), { fromYear: 1000, toYear: 1500, anchorCount: 2 });
    expect(note).toContain(APP_STRINGS.vertexCarriedForward(1000, 1500, 2));
    expect(editCommitNote(null, { fromYear: 1000, toYear: 1500, anchorCount: 2 })).toBe(
      APP_STRINGS.vertexCarriedForwardSentence(1000, 1500, 2),
    );
  });
});

describe('E2E の合成データで、画面と同じ確定の束ねを通す', () => {
  // `e2e/aggregate-move.spec.ts` の「外の末端地物に重なる引き」と同じ引き（連邦を 1000 年に東へ 26 度・北へ 6 度）と
  // 同じ選び方（州 C の組は州 C を、残りは隣の国を残す）。B198 で州 C の辺に州 B・隣の国の角が入っても、州 C は
  // 削られていないので動かした数に入る（直す前は「下位領域 1 件を動かしました…2 件は重なりの解決で削りました」）。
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
    const result = binding.applyResolutionsFor(proposal)(resolutions);
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);

    // 前提: 州 C の輪は、元の 4 頂点の間に共有頂点が入った形（B198）。
    const stateCAfter = featuresAt(result.state, at).find((f) => f.id === asFeatureId(IDS.stateC));
    if (stateCAfter?.kind !== 'leaf') throw new Error('州 C が居ない');
    expect(stateCAfter.shape.rings[0]!.vertexIds.length).toBeGreaterThan(4);

    const counted = resolvedAggregateMoveResult(root, result.state, at, movePlan);
    expect(counted).toEqual({ movedLeafCount: 2, trimmedLeafCount: 1, fixedVertexCount: 3 });
    expect(editCommitNote(counted, null)).toBe(
      `${APP_STRINGS.moveAggregateDone(2, 3)}${APP_STRINGS.moveAggregateTrimmed(1)}`,
    );
  });
});
