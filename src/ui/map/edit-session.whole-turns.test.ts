// 地図を横へ何周スクロールした位置でも（中心の経度は畳まない。FR-07）、頂点のドラッグが同じ結果になること。隣の
// 面へのめり込みの防止・隣の頂点への吸着・まとめて引いた頂点の引き戻しは、画面の経度（押した点）の周で働く。
import { describe, expect, it } from 'vitest';

import { PROCESS_STATUS } from '../../domain/consistency';
import { createCoordinate } from '../../domain/coordinate';
import { RELEASE_OUTCOME } from '../../domain/editing';
import { wrapLonDeg } from '../../domain/geo/longitude';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import { EMPTY_SELECTION, replaceVertices, vertexHit, withActiveFeature } from '../../domain/selection';
import { createLiveShapeEditBinding } from '../consistency-binding';
import { hist, leafOf, project, verts, Y } from '../fixtures-vanish-shape';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { createEditSessionPort } from './edit-session-adapter';
import { buildEditSnapshot, buildMovingRings } from './edit-session-snapshot';
import { NO_MODIFIERS } from './ports';
import { createNeighboursQuery } from './slide-snap-neighbours';

type XY = readonly [number, number];
const ZOOM = 10;
const COMMITTED = PROCESS_STATUS.Committed;

/** 緯度 0〜10 の四角。頂点は南西から反時計回りに `${id}0`〜`${id}3`。経度は [-180, 180) へ畳んで記録する。 */
function box(id: string, west: number, east: number) {
  const vertices = verts([[`${id}0`, wrapLonDeg(west), 0], [`${id}1`, wrapLonDeg(east), 0], [`${id}2`, wrapLonDeg(east), 10], [`${id}3`, wrapLonDeg(west), 10]]);
  return hist(id, [{ year: 0, features: [leafOf(id, vertices.map((v) => v.id))], vertices }]);
}

/**
 * A の頂点 `grab` を、記録の経度から `shift` 度ずらした画面上で `path` のとおりにドラッグして離す。経度は `shift` を
 * 引いて返す。
 */
function drag(root: DomainProject, shift: number, grab: string, path: readonly XY[], companions: readonly string[] = [], snapPx = 0) {
  const ctx = { getRoot: () => root, getTime: () => Y(0) };
  const toScreen = ([lon, lat]: XY) => ({ x: (lon + shift) * ZOOM, y: -lat * ZOOM });
  const feature = asFeatureId('A');
  let released: { status: string | undefined; reason: string | undefined; snap: string | undefined } | undefined;
  let last: XY | undefined;
  const binding = createLiveShapeEditBinding({ getRoot: () => root }, UI_COMMAND_LABEL.FeatureMove);
  const port = createEditSessionPort<DomainProject>({
    screenToWorld: (p) => createCoordinate(p.x / ZOOM, -p.y / ZOOM),
    worldToScreen: (c) => ({ x: c.lon * ZOOM, y: -c.lat * ZOOM }),
    snapDistancePx: () => snapPx,
    neighboursAt: createNeighboursQuery({ ...ctx, snapWorldMargin: () => snapPx / ZOOM }),
    ringIdForVertex: () => asRingId('r-A'),
    vertexSelection: () =>
      companions.length === 0
        ? EMPTY_SELECTION
        : replaceVertices(withActiveFeature(EMPTY_SELECTION, feature), feature, new Set([grab, ...companions].map(asVertexId))),
    nextVertexId: () => asVertexId('new'),
    anchorTime: () => Y(0),
    startProcessFor: () => (proposal, onFinished) => onFinished(binding.startProcess(proposal)),
    buildSnapshot: (session) => buildEditSnapshot(ctx, session),
    movingRings: (session) => buildMovingRings(ctx, session),
    onReleased: (outcome, _tool, session) => {
      released = {
        status: outcome.kind === RELEASE_OUTCOME.Processed ? outcome.result.status : outcome.kind,
        reason: outcome.kind === RELEASE_OUTCOME.Refused ? outcome.reason : undefined,
        snap: session.snap?.vertexId,
      };
    },
    onPreview: (session) => {
      if (session !== null) last = [Number((session.preview.lon - shift).toFixed(6)), Number(session.preview.lat.toFixed(6))];
    },
  });
  port.begin(vertexHit(feature, asVertexId(grab)), toScreen(path[0]!), NO_MODIFIERS);
  for (const p of path.slice(1)) port.update(toScreen(p));
  port.release(toScreen(path.at(-1)!), true);
  return { ...released, at: last };
}

const TURNS = [0, 360, -360, 720, -1080];

describe('何周送った画面でも、頂点の引きは同じ', () => {
  describe.each(TURNS)('画面の経度 = 記録の経度 %i 度', (shift) => {
    const seam = () => project([box('A', 150, 170), box('B', 180, 190)]);

    it('隣の面の中へは入れず、縁で止まる', () => {
      expect(drag(seam(), shift, 'A1', [[170, 0], [185, 5]])).toMatchObject({ status: COMMITTED, at: [180, 5] });
    });

    it('隣の頂点に吸着する', () => {
      expect(drag(seam(), shift, 'A1', [[170, 0], [180.3, 0.3]], [], 8)).toMatchObject({ status: COMMITTED, at: [180, 0], snap: 'B0' });
    });

    it('まとめて引くと、一緒に動く頂点が隣の面に当たる所で全体が止まり、確定できる', () => {
      const west = project([box('A', -120, -110), box('B', -105, -95)]);
      expect(drag(west, shift, 'A0', [[-120, 0], [-115, 1], [-110, 2]], ['A1'])).toMatchObject({
        status: COMMITTED, reason: undefined, at: [-115, 1],
      });
    });

    it('まとめて引いて、全く動けないときも元の場所に留まる', () => {
      const touching = project([box('A', -120, -110), box('B', -110, -95)]);
      expect(drag(touching, shift, 'A0', [[-120, 5], [-115, 5]], ['A1', 'A2'])).toMatchObject({ reason: undefined, at: [-120, 0] });
    });

    it.each([0.1, 0.3, 0.7, 1.2345678])('まとめて引いて止まる所は、端数のある経度でも周によらない（%d 度）', (gap) => {
      const uneven = project([box('A', -120.3, -110.7), box('B', -110.7 + gap, -95)]);
      const at = (s: number) => drag(uneven, s, 'A0', [[-120.3, 0], [-115.3, 3.3]], ['A1', 'A2', 'A3']);
      expect(at(shift)).toEqual(at(0));
    });

    it('まとめて引いた主の頂点も、隣の面の中へは入れない', () => {
      expect(drag(seam(), shift, 'A1', [[170, 0], [185, 5]], ['A0'])).toMatchObject({ at: [180, 5] });
    });
  });
});
