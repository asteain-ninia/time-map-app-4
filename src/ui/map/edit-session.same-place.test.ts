// B544 — 頂点の実体が 1 つも変わらないドラッグは、何もしない（押して動かさずに離したときと同じ）。頂点から少し
// 外れた所で押すと、その頂点は離した所へ動く。離した所が元の場所なら何も動いていないので、取り消しの 1 手も
// 歴史の錨も作らない。どのドラッグ方法でも、日付変更線の上でも同じ。

import { immediateSteps } from '../../test-support/immediate-steps';
import { describe, expect, it } from 'vitest';

import { createAggregateFeature, createLineFeature, createPointFeature, type Feature } from '../../domain/feature';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency';
import { createCoordinate, type WorldCoordinate } from '../../domain/coordinate';
import { EDIT_TOOL, RELEASE_OUTCOME, beginDrag, updateDrag, type DragTarget } from '../../domain/editing';
import { confirmRelease } from '../../test-support/confirm-release';
import { asFeatureId, asVertexId, type VertexId } from '../../domain/ids';
import { createLiveShapeEditBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { F, Y, hist, leafOf, project, verts } from '../fixtures-vanish-shape';
import { UI_COMMAND_LABEL } from '../shell/command-result';

import { buildEditSnapshot, buildMovingRings } from './edit-session-snapshot';

const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const attrs = (id: string) => createBasicAttributes(id, 0, 9999);

/** 経度 `border` の上に頂点を持つ、面 W（上位領域「国」の中）・面 X・線 L・点 P。 */
function world(border: number): DomainRoot {
  const v = verts([
    ['a', border, 0], ['b', border, 10], ['w0', border === -180 ? 170 : border - 10, 0],
    ['x0', border, 20], ['x1', border, 30], ['x2', border === -180 ? 170 : border - 10, 20], ['t', border, 10],
    ['l0', border, -20], ['l1', border === -180 ? 170 : border - 10, -30], ['p', border, -50],
  ]);
  const one = (id: string, f: readonly Feature[], ...ids: string[]) =>
    hist(id, [{ year: 0, features: f, vertices: v.filter((x) => ids.includes(x.id)) }]);
  return project([
    one('国', [createAggregateFeature(F('国'), attrs('国'), COLOR), leafOf('W', ['w0', 'a', 'b'], { parent: '国' })], 'w0', 'a', 'b'),
    one('X', [leafOf('X', ['t', 'x2', 'x1'])], 't', 'x2', 'x1'),
    one('L', [createLineFeature(F('L'), attrs('L'), pointLineColorOf(COLOR), ['l0', 'l1'].map(asVertexId))], 'l0', 'l1'),
    one('P', [createPointFeature(F('P'), attrs('P'), pointLineColorOf(COLOR), asVertexId('p'))], 'p'),
  ]);
}

const renames = (ids: readonly string[]): ReadonlyMap<VertexId, VertexId> =>
  new Map(ids.map((id) => [asVertexId(id), asVertexId(`new-${id}`)]));

const vertexMove = (feature: string, id: string, ...companions: string[]): DragTarget => ({
  tool: EDIT_TOOL.VertexMove,
  featureId: asFeatureId(feature),
  vertexId: asVertexId(id),
  movedVertexRenames: renames([id, ...companions]),
  ...(companions.length === 0 ? {} : { companionVertexIds: new Set(companions.map(asVertexId)) }),
});
const featureMove = (feature: string, ...ids: string[]): DragTarget => ({
  tool: EDIT_TOOL.FeatureMove,
  featureId: asFeatureId(feature),
  movedVertexRenames: renames(ids),
});

/**
 * 1000 年に `start` で押して `end` で離す（App と同じ組み立てと確定）。`snap` は離すときに残っている吸着先である。
 */
function release(root: DomainRoot, target: DragTarget, start: WorldCoordinate, end: WorldCoordinate, snap?: string) {
  const ctx = { getRoot: () => root, getTime: () => Y(1000) };
  const session = updateDrag(beginDrag(target, start), {
    preview: end,
    ...(snap === undefined ? {} : { snap: { vertexId: asVertexId(snap), screenDistance: 0 } }),
  });
  return confirmRelease({
    session,
    anchorTime: Y(1000),
    snapshot: buildEditSnapshot(ctx, session),
    current: root,
    ports: { ...createLiveShapeEditBinding({ getRoot: () => root }, UI_COMMAND_LABEL.FeatureMove).ports, applyResolutionSteps: immediateSteps(() => { return undefined; }) },
    movingRings: buildMovingRings(ctx, session),
  });
}

describe('B544 — 動かす頂点の体が 1 つも変わらない引きは何もしない', () => {
  describe.each([100, 180, -180])('頂点の経度 %d', (border) => {
    const at = createCoordinate;
    const near = (lat: number): WorldCoordinate => at(border - 0.5, lat);
    it.each<[string, DragTarget, WorldCoordinate, WorldCoordinate]>([
      ['面の頂点', vertexMove('W', 'b'), near(9), at(border, 10)],
      ['面の頂点をまとめて', vertexMove('W', 'b', 'a', 'w0'), near(9), at(border, 10)],
      ['線の頂点', vertexMove('L', 'l0'), near(-21), at(border, -20)],
      ['点', vertexMove('P', 'p'), near(-51), at(border, -50)],
      ['別の面の頂点を全部まとめて', vertexMove('X', 'x1', 't', 'x2'), near(29), at(border, 30)],
    ])('%s: 外れた所で押して元の場所で離す', (_name, target, start, end) => {
      expect(release(world(border), target, start, end).kind).toBe(RELEASE_OUTCOME.NoOp);
    });

    // 地図の左右の端は同じ場所なので、端で押して反対の端で離しても、何も動いていない。
    it.each<[string, DragTarget, number]>([
      ['面ごと', featureMove('W', 'w0', 'a', 'b'), 5],
      ['線ごと', featureMove('L', 'l0', 'l1'), -20],
      ['点ごと', featureMove('P', 'p'), -50],
      ['上位領域ごと', featureMove('国', 'w0', 'a', 'b'), 5],
      ['面の頂点', vertexMove('W', 'b'), 10],
    ])('%s: ちょうど 1 周離れた同じ場所で離す', (_name, target, lat) => {
      expect(release(world(border), target, at(180, lat), at(-180, lat)).kind).toBe(
        target.tool === EDIT_TOOL.VertexMove && border === 100 ? RELEASE_OUTCOME.Refused : RELEASE_OUTCOME.NoOp,
      );
    });

    it('読み込んだ記録の、保存の目盛りより細かい座標の頂点も、元の場所で離せば動いていない', () => {
      const root = world(border);
      const fine = {
        ...root,
        histories: root.histories.map((h) =>
          h.featureId !== F('P')
            ? h
            : hist('P', [{ year: 0, features: h.series.entries[0]!.anchor.snapshot.features, vertices: verts([['p', border, -50.00000001]]) }]),
        ),
      };
      expect(release(fine, vertexMove('P', 'p'), near(-51), at(border, -50)).kind).toBe(RELEASE_OUTCOME.NoOp);
    });

    it('少しでも動けば、今までどおり確定する', () => {
      const outcome = release(world(border), vertexMove('W', 'b'), near(9), at(border, 10.0000001));
      expect(outcome.kind === RELEASE_OUTCOME.Processed && outcome.result.status).toBe(PROCESS_STATUS.Committed);
    });

    it('同じ場所にある別の頂点へ吸着して離したら、共有する確定になる', () => {
      const outcome = release(world(border), vertexMove('W', 'b', 'a'), near(9), at(border, 10), 't');
      expect(outcome.kind).toBe(RELEASE_OUTCOME.Processed);
      if (outcome.kind !== RELEASE_OUTCOME.Processed) return;
      expect(outcome.proposal.snapshot.sharePair).toEqual({ dragged: 'b', target: 't' });
      // 一緒に選んだ頂点は動いていないので、番号も経度の表記も変えない（B460）。
      expect(outcome.proposal.snapshot.vertices.find((x) => x.id === 'a')?.coordinate).toEqual({ lon: border, lat: 0 });
      expect(outcome.proposal.snapshot.movedVertexRenames).toBeUndefined();
    });
  });
});
