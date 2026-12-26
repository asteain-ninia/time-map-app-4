// 極に届く分断線の、仮の線・片の下見と、確定した片（技術方針 §6.27）。仮の線の形は `drawnCut`、確定した片は画面と同じ
// 束ねから取る。
//
//   npx vitest run src/ui/knife/split-pole-draft.test.tsx

import { render } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate, type WorldCoordinate } from '../../domain/coordinate';
import type { LeafFeature } from '../../domain/feature';
import { createGeoParams } from '../../domain/geo/geo-params';
import { placedShortWay } from '../../domain/geo/long-edge';
import { BOOLEAN_OP, isOk, settledIntersection } from '../../domain/geometry/boolean-ops';
import { POINT_LOCATION } from '../../domain/geometry/predicates';
import { resolveLeafShape } from '../../domain/hierarchy/resolve-shape';
import { shapeCirclesWorld } from '../../domain/ring';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { KNIFE_PHASE, type KnifeState, assembleSplitProposal, checkSplittable, confirmedArea, createClosedKnifeLine, createInheritanceChoiceAt, createOpenKnifeLine, executeSplit, largestPieceIndex, pieceAreasKm2, smallestPieceIndex, SPLIT_CHECK_STATUS, SPLIT_REJECT, toEditProposal } from '../../domain/knife/index';
import { drawnCut } from '../../domain/knife/drawn-cut';
import { combineWorldAreas } from '../../domain/world-ring/world-area-ops';
import { sameWorldLand, worldAreaOfPlanar, worldOverlapDeg2 } from '../../domain/world-ring/world-land';
import { developedArea, locateInWorldArea, oneTurnRings, ordinaryRing, worldAreaDeg2, worldAreaKm2, type WorldArea } from '../../domain/world-ring/world-ring';
import { buildKnifePrimitives } from '../../render/knife-batch';
import { createLiveKnifeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { F, issues, project, Y } from '../fixtures-vanish-shape';
import { box, circle, face, landAt, N, oneYear, S, piecesAt, type LonLat } from '../fixtures-world-circling';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { editRejectionMessage } from '../ring-hierarchy-gate';
import { InheritorModal } from './InheritorModal';

const lineOf = (at: readonly LonLat[], closed: boolean) => {
  const points: WorldCoordinate[] = [];
  for (const [lon, lat] of at) points.push(placedShortWay(points.at(-1), createCoordinate(lon, lat)));
  return (closed ? createClosedKnifeLine : createOpenKnifeLine)(points);
};
/** 分けて確定する。分けられなければ理由。 */
function split(root: DomainRoot, at: readonly LonLat[], closed: boolean): DomainRoot | string {
  let n = 0;
  const ids = {
    nextFeatureId: () => asFeatureId(`NEW${String((n += 1))}`),
    nextVertexId: () => asVertexId(`v-${String((n += 1))}`),
    nextRingId: () => asRingId(`r-${String((n += 1))}`),
  };
  const target = featureByIdAt(root, Y(1000), F('A')) as LeafFeature;
  const store = verticesAt(root, Y(1000));
  const line = lineOf(at, closed);
  const check = checkSplittable(target, store, line);
  if (check.status !== SPLIT_CHECK_STATUS.Splittable) return check.reason;
  const proposal = assembleSplitProposal({
    target, store: store.byId, result: executeSplit(target, store, line)!, choice: createInheritanceChoiceAt(0),
    nonInherited: { attributes: createBasicAttributes('新', 0, 9999), color: target.color }, ids,
  });
  const result = createLiveKnifeBinding({ getRoot: () => root, ...ids }).startProcess(toEditProposal(proposal, Y(1000)));
  return result.status === PROCESS_STATUS.Committed ? result.state
    : result.status === PROCESS_STATUS.Rejected ? editRejectionMessage(result) : result.status;
}
const FACES = {
  一周の面: () => project([oneYear(face('A', circle(60, N)))]),
  極に触れる普通の面: () => project([oneYear(face('A', { at: [[-85, 60], [-1, 58], [85, 60], [85, 90], [-1, 90], [-85, 90]] }))]),
  極に触れない普通の面: () => project([oneYear(face('A', box(-85, 50, 85, 80)))]),
};
const landsOf = (root: DomainRoot): WorldArea[] => piecesAt(root, 'A').map((id) => landAt(root, id)!);

function randomOf(seed: number): (count: number) => number {
  let state = seed;
  return (count) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((state / 0x80000000) * count);
  };
}

/** 地図の中・極の上・地図の外の点を混ぜた線。 */
function randomLine(pick: (count: number) => number): LonLat[] {
  let lon = pick(12) * 10 - 60;
  return Array.from({ length: 3 + pick(3) }, () => {
    lon += pick(8) * 10 - 30;
    return [lon, pick(3) === 0 ? [90, 95, 100][pick(3)]! : 43 + pick(9) * 5] as const;
  });
}
/** 線 `line` を描く途中の、仮の線。 */
const drawnLine = (root: DomainRoot, at: readonly LonLat[], closed: boolean): readonly WorldCoordinate[] =>
  draftOf(root, at, closed).flatMap((p) => (p.kind === 'line' ? [p.points.map(({ lon, lat }) => createCoordinate(lon, lat))] : []))[0]!;
function draftOf(root: DomainRoot, at: readonly LonLat[], closed: boolean) {
  const state: KnifeState = { phase: KNIFE_PHASE.DrawingCut, targetId: F('A'), line: lineOf(at, closed) };
  const { shape } = featureByIdAt(root, Y(1000), F('A')) as LeafFeature;
  const world = landAt(root, 'A')!;
  const flat = resolveLeafShape(shape, verticesAt(root, Y(1000)));
  const targetShape = shapeCirclesWorld(shape) ? { world, range: oneTurnRings(world) } : flat;
  return buildKnifePrimitives({ state, targetShape, zoom: 0 });
}
/** 残す面を選ぶ画面へ進んだときの、分割の結果と、地図に描く番号の位置。 */
function choosing(root: DomainRoot, at: readonly LonLat[], closed: boolean) {
  const line = lineOf(at, closed);
  const result = executeSplit(featureByIdAt(root, Y(1000), F('A'))!, verticesAt(root, Y(1000)), line)!;
  const labels = buildKnifePrimitives({
    state: { phase: KNIFE_PHASE.ChoosingInheritor, targetId: F('A'), line, result, selectedIndex: 0 }, targetShape: undefined, zoom: 1,
  }).flatMap((p) => (p.kind === 'label' ? [createCoordinate(p.at.lon, p.at.lat)] : []));
  return { result, labels };
}
const GEO = createGeoParams(40000, 0);
/** 平らな多角形どうしの重なり。 */
const overlapOf = (land: WorldArea, loop: readonly WorldCoordinate[]): WorldArea => {
  const found = settledIntersection(developedArea(land, -180, 180), [[[...loop]]]);
  if (!isOk(found)) throw new Error('計算できない');
  return worldAreaOfPlanar(found.result);
};

describe.each(Object.entries(FACES))('%s を極に届く線で分ける', (name, make) => {
  it('閉じた線の仮の囲みが、確定した片の 1 つになり、片どうしは境で合う', () => {
    const pick = randomOf(5);
    let committed = 0;
    for (let i = 0; i < 300; i += 1) {
      const at = randomLine(pick);
      const root = make();
      const after = split(root, at, true);
      if (typeof after === 'string') continue;
      committed += 1;
      const land = landAt(root, 'A')!;
      const drawn = drawnLine(root, at, true);
      const inside = name === '一周の面'
        ? combineWorldAreas(BOOLEAN_OP.Intersection, land, [{ outer: ordinaryRing(drawn), holes: [] }])
        : { ok: true as const, area: overlapOf(land, drawn) };
      const lands = landsOf(after);
      expect(inside.ok && lands.some((piece) => sameWorldLand(piece, inside.area)), JSON.stringify(at)).toBe(true);
      expect(lands.reduce((sum, piece) => sum + worldAreaDeg2(piece), 0)).toBeCloseTo(worldAreaDeg2(land), 3);
      expect(worldOverlapDeg2(lands[0]!, lands[1]!)).toBeCloseTo(0, 3);
      expect(issues(after)).toEqual([]);
    }
    expect(committed).toBeGreaterThan(150);
  });

  it('開いた線の仮の線は、確定した片の境になる', () => {
    const pick = randomOf(9);
    let committed = 0;
    for (let i = 0; i < 300; i += 1) {
      // 端が土地の中にある線は、端の側が境にならない。両端は面の外に置く。
      const line = randomLine(pick);
      const at = line.map(([lon, lat], k) => [lon, k > 0 && k < line.length - 1 ? lat : pick(4) === 0 ? 95 : 43] as const);
      const root = make();
      const after = split(root, at, false);
      if (typeof after === 'string') continue;
      committed += 1;
      const lands = landsOf(after);
      const pieceAt = (lon: number, lat: number): number =>
        lands.findIndex((piece) => locateInWorldArea(createCoordinate(lon, lat), piece) === POINT_LOCATION.Inside);
      const drawn = drawnLine(root, at, false);
      drawn.slice(1).forEach((b, k) => {
        const a = drawn[k]!;
        if (Math.max(Math.abs(a.lat), Math.abs(b.lat)) > 90 || (a.lat === 90 && b.lat === 90) || (a.lon === b.lon && a.lat === b.lat)) return;
        // 同じ経線を行って戻る所は、境にならない。
        const upright = (lon: number): number => drawn.slice(1).filter((p, j) => p.lon === lon && drawn[j]!.lon === lon && p.lat !== drawn[j]!.lat).length;
        if (a.lon === b.lon && upright(a.lon) > 1) return;
        const length = Math.hypot(b.lon - a.lon, b.lat - a.lat);
        for (const t of [0.03, 0.31, 0.52, 0.77, 0.97]) {
          const side = (sign: number): number =>
            pieceAt(a.lon + (b.lon - a.lon) * t - sign * (b.lat - a.lat) / length * 1e-4, a.lat + (b.lat - a.lat) * t + sign * (b.lon - a.lon) / length * 1e-4);
          const [left, right] = [side(1), side(-1)];
          if (left >= 0) expect(right, `${JSON.stringify(at)} の ${String(k)} 本目`).not.toBe(left);
        }
      });
    }
    expect(committed).toBeGreaterThan(50);
  });

  it('残す面を選ぶ画面の面積・番号の位置・大小は、確定した面のものになる', () => {
    const pick = randomOf(21);
    let committed = 0;
    for (let i = 0; i < 300; i += 1) {
      const closed = pick(2) === 0;
      const line = randomLine(pick);
      const at = closed ? line : line.map(([lon, lat], k) => [lon, k > 0 && k < line.length - 1 ? lat : pick(4) === 0 ? 95 : 43] as const);
      const root = make();
      const after = split(root, at, closed);
      if (typeof after === 'string') continue;
      committed += 1;
      const lands = landsOf(after);
      const areas = lands.map((land) => worldAreaKm2(land, GEO));
      const total = areas.reduce((sum, area) => sum + area, 0);
      const { result, labels } = choosing(root, at, closed);
      pieceAreasKm2(result, GEO).forEach((shown, k) => expect(Math.abs(shown - areas[k]!) / total, JSON.stringify(at)).toBeLessThan(1e-9));
      expect(areas[largestPieceIndex(result, GEO)]).toBeCloseTo(Math.max(...areas), 2);
      expect(areas[smallestPieceIndex(result, GEO)]).toBeCloseTo(Math.min(...areas), 2);
      expect(labels).toHaveLength(lands.length);
      labels.forEach((p, k) => expect(locateInWorldArea(p, lands[k]!), JSON.stringify(at)).toBe(POINT_LOCATION.Inside));
    }
    expect(committed).toBeGreaterThan(100);
  });
});

describe('残す面を選ぶ画面', () => {
  // 線は (0,40) から (60,95) へ斜めに進む。確定すると、海岸線を横切る点の真上へ極まで届く。
  const slanted: readonly LonLat[] = [[0, 40], [60, 95]];
  const areasOf = (root: DomainRoot): number[] => landsOf(root).map((land) => worldAreaKm2(land, GEO));

  it('極へ斜めに引いた線でも、確定した面の面積を表示する', () => {
    const root = FACES.極に触れる普通の面();
    const committed = areasOf(split(root, slanted, false) as DomainRoot);
    const shown = pieceAreasKm2(choosing(root, slanted, false).result, GEO);
    expect(shown.map(Math.round)).toEqual(committed.map(Math.round));
  });

  it('面の図と番号も、確定した形で描く', () => {
    const root = FACES.極に触れる普通の面();
    const { result, labels } = choosing(root, slanted, false);
    const pieces = result.pieces!.map(confirmedArea);
    const view = render(createElement(InheritorModal, {
      pieces, smallestIndex: 0, selectedIndex: 0, onSelect: () => undefined, onConfirm: () => undefined, onCancel: () => undefined, onBack: () => undefined,
    }));
    const lands = landsOf(split(root, slanted, false) as DomainRoot);
    lands.forEach((land, k) => {
      expect(pieces[k]!.map((poly) => poly.map(keyOf))).toEqual(land.map(({ outer, holes }) => [outer, ...holes].map(({ points }) => keyOf(points))));
      const tag = view.getByTestId(`knife-piece-tag-${String(k)}`);
      expect([Number(tag.getAttribute('x')), -Number(tag.getAttribute('y'))]).toEqual([labels[k]!.lon, labels[k]!.lat]);
    });
    view.unmount();
  });

  it('いちばん大きい面と小さい面は、確定した面積で選ぶ', () => {
    // 斜めの線のままだと東の片が大きく、真上へそろえると西の片が大きい。
    const root = FACES.極に触れる普通の面();
    const at: readonly LonLat[] = [[32, 40], [-41, 95]];
    const committed = areasOf(split(root, at, false) as DomainRoot);
    const { result } = choosing(root, at, false);
    expect(largestPieceIndex(result, GEO)).toBe(committed.indexOf(Math.max(...committed)));
    expect(smallestPieceIndex(result, GEO)).toBe(committed.indexOf(Math.min(...committed)));
  });
});

it('土地の点が 1 つだけで極へ延びる片ができる線は、確定しない', () => {
  expect(split(FACES.一周の面(), [[-30, 100], [0, 73], [40, 95], [30, 48]], true)).toBe(SPLIT_REJECT.WorldCircling);
  expect(split(FACES.極に触れる普通の面(), [[-10, 95], [-20, 83], [-40, 95]], true)).toContain('輪郭の面積がない');
});

describe('仮の線と片の下見', () => {
  it.each([1, -1])('赤道の反対側から極（向き %i）へ引いた線は、極までの間で最後に横切る海岸線から、まっすぐ極へ届く', (toward) => {
    const flip = (at: readonly LonLat[]): WorldCoordinate[] => at.map(([lon, lat]) => createCoordinate(lon, lat * toward));
    const land: WorldArea = [
      { outer: ordinaryRing(flip([[-10, 50], [30, 50], [30, 90], [-10, 90]])), holes: [] },
      { outer: ordinaryRing(flip([[-50, -90], [-20, -90], [-20, -70], [-50, -70]])), holes: [] },
    ];
    const line = createOpenKnifeLine(flip([[-40, -85], [20, 95]]));
    expect(drawnCut(line, () => land)).toEqual(flip([[-40, -85], [5, 50], [5, 90]]));
  });

  const coordsOf = (at: readonly LonLat[]): WorldCoordinate[] => at.map(([lon, lat]) => createCoordinate(lon, lat));

  it('極の土地が無い側へ地図の外まで引いた線は、描いたままである', () => {
    const land: WorldArea = [{ outer: ordinaryRing(coordsOf([[-50, -90], [-20, -90], [-20, -70], [-50, -70]])), holes: [] }];
    expect(drawnCut(createOpenKnifeLine(coordsOf([[-40, -85], [20, 95]])), () => land))
      .toEqual(coordsOf([[-40, -85], [20, 95]]));
  });

  it('真上へ引いた線は、海岸線を横切る点からまっすぐ極へ届く', () => {
    const land: WorldArea = [{ outer: ordinaryRing(coordsOf([[-10, 50], [30, 50], [30, 90], [-10, 90]])), holes: [] }];
    expect(drawnCut(createOpenKnifeLine(coordsOf([[0, 40], [0, 95]])), () => land))
      .toEqual(coordsOf([[0, 40], [0, 50], [0, 90]]));
  });

  it('極の点が隣り合う開いた線は、両端の隣の点の経線から極へ届く', () => {
    // 北極の土地が無い一周の面では、開いた極の点がそのまま仮の線に残る。
    const land = landAt(project([oneYear(face('A', circle(-60, S)))]), 'A')!;
    const line = createOpenKnifeLine([[0, 70], [10, 90], [40, 90], [50, 70]].map(([lon, lat]) => createCoordinate(lon!, lat!)));
    expect(drawnCut(line, () => land).map(({ lon, lat }) => [lon, lat]))
      .toEqual([[0, 70], [0, 90], [50, 90], [50, 70]]);
  });

  const triangle: LonLat[] = [[10, 65], [30, 65], [20, 90]];
  const outside: LonLat[] = [[10, 65], [30, 65], [40, 95], [0, 95]];
  const square = [[10, 65], [30, 65], [30, 90], [10, 90]];
  it.each([['極の上の点', triangle], ['地図の外の点', outside]])('一周の面に%sを持つ閉じた線を掛けると、両隣の頂点からまっすぐ極へ届く', (_, at) => {
    expect(drawnLine(FACES.一周の面(), at, true).map(({ lon, lat }) => [lon, lat])).toEqual(square);
    const fills = draftOf(FACES.一周の面(), at, true).flatMap((p) => (p.kind === 'polygon' ? [p.ring.map(({ lon, lat }) => [lon, lat])] : []));
    expect(fills).toContainEqual(square);
  });

  it('片の下見は、確定した片と同じ所を塗る', () => {
    for (const make of Object.values(FACES)) {
      for (const at of [triangle, outside]) {
        const root = make();
        const target = featureByIdAt(root, Y(1000), F('A')) as LeafFeature;
        const result = executeSplit(target, verticesAt(root, Y(1000)), lineOf(at, true))!;
        const shown = buildKnifePrimitives({
          state: { phase: KNIFE_PHASE.ChoosingInheritor, targetId: F('A'), line: lineOf(at, true), result, selectedIndex: 0 },
          targetShape: undefined, zoom: 1,
        }).flatMap((p) => (p.kind === 'shape' ? [p.pieces] : []));
        const after = split(root, at, true) as DomainRoot;
        const rings = (area: WorldArea): string[] => area.flatMap(({ outer, holes }) => [outer, ...holes]).flatMap(({ kind, points }) => (kind === 'circling' ? [] : [keyOf(points)])).sort();
        const small = (lists: string[][]): string[] => lists.sort((a, b) => a.join().length - b.join().length)[0]!;
        expect(small(shown.map((pieces) => pieces.flatMap((poly) => poly.map(keyOf)).sort()))).toEqual(small(landsOf(after).map(rings).filter((r) => r.length > 0)));
      }
    }
  });
});
/** 輪の頂点の集まり。 */
const keyOf = (points: readonly { readonly lon: number; readonly lat: number }[]): string =>
  points.map(({ lon, lat }) => `${String(lon)},${String(lat)}`).sort().join(' ');
