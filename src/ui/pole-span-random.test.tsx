// 北極から南極まで届く線 2 本で囲む面（技術方針 §6.27）を乱数で作り、土地の広さを、2 本の線の間の幅を積んだ答えと比べる。
// 仮の線と塗り・確定した記録・［反対側にする］の後の記録・データ整合性チェックを見る。
import { describe, expect, it } from 'vitest';

import {
  ADD_TOOL_KIND, confirmShape, CONFIRM_STATUS, flipLandSide, placeVertex, readPoleSpan, startSession, updatePreview, type AddSession,
} from '../domain/add/index';
import { createEditProposal, PROCESS_STATUS, type ProcessResult } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { FEATURE_KIND, withLeafShape, type LeafFeature } from '../domain/feature';
import { planarRingSignedAreaX2 } from '../domain/geo/planar-area';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { snapshotForLeaf } from '../domain/ring-edit/index';
import { getVertex } from '../domain/vertex';
import { flippedPoleSpan } from '../domain/world-ring/circling-shape';
import { resolveWorldArea } from '../domain/world-ring/recorded-shape';
import { worldOverlapDeg2 } from '../domain/world-ring/world-land';
import { worldAreaDeg2, type WorldArea } from '../domain/world-ring/world-ring';
import { buildAddPrimitives } from '../render/add-batch';
import { createLiveAddBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { issues, leafOf, preSave, project, reopen, verts, Y } from './fixtures-vanish-shape';
import { featureByIdAt, verticesAt } from './live-lookup';
import { editRejectionMessage } from './ring-hierarchy-gate';
import { UI_COMMAND_LABEL } from './shell/command-result';

type LonLat = readonly [number, number];
const WORLD = 360 * 180;
let n = 0;
const access = (root: DomainRoot) => ({
  getRoot: () => root,
  nextVertexId: () => asVertexId(`v-${String((n += 1))}`),
  nextRingId: () => asRingId(`r-${String((n += 1))}`),
});
const committed = (result: ProcessResult<DomainRoot>, note: string): DomainRoot => {
  if (result.status !== PROCESS_STATUS.Committed) {
    throw new Error(`${note}: ${result.status === PROCESS_STATUS.Rejected ? editRejectionMessage(result) : result.status}`);
  }
  return result.state;
};
function randomOf(seed: number): (count: number) => number {
  let state = seed;
  return (count) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((state / 0x80000000) * count);
  };
}

/** 折れ線が緯度 `lat` を通る経度。端より極の側は、端の点の経線に沿う。 */
function lonAt(line: readonly LonLat[], lat: number): number {
  if (lat >= line[0]![1]) return line[0]![0];
  for (let i = 1; i < line.length; i += 1) {
    const [a, b] = [line[i - 1]!, line[i]!];
    if (lat >= b[1]) return a[0] + ((b[0] - a[0]) * (a[1] - lat)) / (a[1] - b[1]);
  }
  return line.at(-1)![0];
}
/** 2 本の線の間（`west` から東へ `east` まで）の広さ。 */
function between(west: readonly LonLat[], east: readonly LonLat[]): number {
  const lats = [90, -90, ...west.map(([, lat]) => lat), ...east.map(([, lat]) => lat)].sort((a, b) => b - a);
  const width = (lat: number): number => lonAt(east, lat) - lonAt(west, lat);
  return lats.slice(1).reduce((sum, lat, i) => sum + ((width(lat) + width(lats[i]!)) / 2) * (lats[i]! - lat), 0);
}

interface Lines {
  readonly points: readonly LonLat[];
  readonly narrow: number;
}
/** 交わらない 2 本の線。引く向き・始める場所・極をクリックする経度を混ぜる。 */
function randomLines(pick: (count: number) => number): Lines {
  const line = (base: number): LonLat[] => {
    const lats = [...new Set(Array.from({ length: 1 + pick(5) }, () => pick(170) - 85))].sort((a, b) => b - a);
    return lats.map((lat) => [base + pick(61) - 30, lat] as const);
  };
  const base = pick(360) - 180;
  const [west, east] = [line(base), line(base + 65 + pick(230))];
  const pole = (lat: number): LonLat => [pick(3600) / 10 - 180, lat];
  let points = [...west, pole(-90), ...[...east].reverse(), pole(90)];
  if (pick(2) === 0) points = points.reverse();
  const start = pick(points.length);
  points = [...points.slice(start), ...points.slice(0, start)].map(([lon, lat]) => [((lon + 540) % 360) - 180, lat] as const);
  const area = between(west, east);
  return { points, narrow: Math.min(area, WORLD - area) };
}
const drawn = (points: readonly LonLat[]): AddSession =>
  points.reduce((s, [lon, lat]) => placeVertex(s, createCoordinate(lon, lat)), startSession(ADD_TOOL_KIND.Face));
const fillDeg2 = (session: AddSession): number => {
  const fill = buildAddPrimitives(session).find((p) => p.kind === 'polygon');
  return fill === undefined ? 0 : Math.abs(planarRingSignedAreaX2(fill.ring.map(({ lon, lat }) => createCoordinate(lon, lat)))) / 2;
};
const leafIn = (root: DomainRoot): LeafFeature => {
  const found = featureByIdAt(root, Y(1000), asFeatureId('A'));
  if (found?.kind !== FEATURE_KIND.Leaf) throw new Error('A');
  return found;
};
const coordinatesIn = (root: DomainRoot) =>
  leafIn(root).shape.rings.map((ring) => ring.vertexIds.map((id) => getVertex(verticesAt(root, Y(1000)), id)?.coordinate));
const landIn = (root: DomainRoot): WorldArea => resolveWorldArea(leafIn(root).shape, verticesAt(root, Y(1000)))!;
function added(session: AddSession, note: string): DomainRoot {
  const confirmed = confirmShape(session);
  if (confirmed.status !== CONFIRM_STATUS.Ok) throw new Error(`${note}: ${confirmed.rejection.kind}`);
  const points = confirmed.draft.vertices.map(({ coordinate }, i) => [`p${String(i)}`, coordinate.lon, coordinate.lat] as const);
  return committed(createLiveAddBinding(access(project([]))).startProcess(createEditProposal(asFeatureId('A'), Y(1000), {
    feature: leafOf('A', points.map(([v]) => v)), vertices: verts(points), sharedCandidateIds: new Map(),
  })), note);
}
function flippedRecord(root: DomainRoot, note: string): DomainRoot {
  const leaf = leafIn(root);
  const store = verticesAt(root, Y(1000));
  const flipped = flippedPoleSpan(leaf.shape, (id) => getVertex(store, id)?.coordinate, access(root).nextVertexId)!;
  return committed(createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.OutlineFlip, true).startProcess(createEditProposal(leaf.id, Y(1000), {
    ...snapshotForLeaf(withLeafShape(leaf, flipped.shape), flipped.vertices), landFlipped: true,
  })), note);
}

describe('北極から南極まで届く線 2 本の面', () => {
  it('狭いほうが土地になり、［反対側にする］で残り全部になる。仮の塗りと確定した土地は同じ広さである', () => {
    const pick = randomOf(5);
    let checked = 0;
    for (let i = 0; i < 300; i += 1) {
      const { points, narrow } = randomLines(pick);
      if (Math.abs(narrow - WORLD / 2) < 1) continue;
      const note = `${String(i)} ${JSON.stringify(points)}`;
      const session = drawn(points);
      const other = flipLandSide(session);
      expect(readPoleSpan(session), note).toMatchObject({ narrow: true });
      expect(readPoleSpan(other), note).toMatchObject({ narrow: false });
      expect(fillDeg2(session), note).toBeCloseTo(narrow, 3);
      expect(fillDeg2(other), note).toBeCloseTo(WORLD - narrow, 3);
      const [near, far] = [added(session, note), added(other, note)];
      expect(worldAreaDeg2(landIn(near)), note).toBeCloseTo(narrow, 3);
      expect(worldAreaDeg2(landIn(far)), note).toBeCloseTo(WORLD - narrow, 3);
      expect(worldOverlapDeg2(landIn(near), landIn(far)), note).toBeCloseTo(0, 3);

      const turned = flippedRecord(near, note);
      expect(worldAreaDeg2(landIn(turned)), note).toBeCloseTo(WORLD - narrow, 3);
      expect(worldOverlapDeg2(landIn(turned), landIn(near)), note).toBeCloseTo(0, 3);
      const back = flippedRecord(turned, note);
      expect(coordinatesIn(back), note).toEqual(coordinatesIn(near));
      for (const root of [near, far, turned]) {
        expect(issues(root), note).toEqual([]);
        expect(preSave(reopen(root)), note).toEqual([]);
        expect(leafIn(reopen(root)).shape, note).toEqual(leafIn(root).shape);
      }
      checked += 1;
    }
    expect(checked).toBeGreaterThan(280);
  });

  it('最後の極の点がカーソルにある間の塗りは、クリックした後の塗りと同じである', () => {
    const pick = randomOf(8);
    for (let i = 0; i < 100; i += 1) {
      const { points } = randomLines(pick);
      const [last, before] = [points.at(-1)!, drawn(points.slice(0, -1))];
      const hovering = updatePreview(before, createCoordinate(...last));
      expect(fillDeg2(hovering), JSON.stringify(points)).toBeCloseTo(fillDeg2(drawn(points)), 6);
    }
  });
});
