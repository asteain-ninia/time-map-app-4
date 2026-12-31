import { describe, expect, it } from 'vitest';
import { samePointKey } from '../geo/seam';
import { asFeatureId, asVertexId } from '../ids';
import { POINT_LOCATION } from '../geometry/predicates';
import { continuousCorners } from '../world-ring/pole-corner';
import { sameWorldLand, worldLandDeg2 } from '../world-ring/world-land';
import { circlingRing, locateInWorldArea, ordinaryRing, worldPieceOutline, type WorldArea } from '../world-ring/world-ring';
import { ADD_TOOL_KIND, startSession, placeVertex } from './session';
import { flipLandSide, readPoleSpan } from './circling-draft';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { joinedFaceShape } from './proposal';
import { CONFIRM_STATUS, confirmShape } from './shape-draft';

type Pair = readonly [number, number];
const oneSea: readonly Pair[] = [[0, -60], [0, 0], [0, 60], [0, 90], [0, 50], [20, 20], [20, -20], [0, -50], [0, -90]];
const twoSeas: readonly Pair[] = [[0, -60], [0, 0], [0, 60], [0, 90], [0, 30], [20, 20], [0, 10], [0, -10], [20, -20], [0, -30], [0, -90]];
const worldArea = 360 * 180;
function session(points: readonly Pair[], origin: number, sign: number, reverse: boolean) {
  const list = reverse ? [...points].reverse() : points;
  return list.reduce((s, [lon, lat]) => placeVertex(s, { lon: lon + origin, lat: lat * sign }), startSession(ADD_TOOL_KIND.Face));
}
function draftOf(s: ReturnType<typeof session>) {
  const r = confirmShape(s);
  if (r.status !== CONFIRM_STATUS.Ok || r.draft.kind !== ADD_TOOL_KIND.Face) throw new Error(JSON.stringify(r));
  return r.draft;
}
function landOf(draft: ReturnType<typeof draftOf>): WorldArea {
  let offset = draft.vertices.length - (draft.joinedHoles ?? []).reduce((n, h) => n + h.vertexCount, 0);
  const coords = (start: number, end: number) => draft.vertices.slice(start, end).map((v) => v.coordinate);
  const outer = draft.circlingSide === undefined ? ordinaryRing(coords(0, offset)) : circlingRing(coords(0, offset), draft.circlingSide);
  const holes = (draft.joinedHoles ?? []).map((hole) => {
    const points = coords(offset, offset + hole.vertexCount);
    offset += hole.vertexCount;
    return hole.circlingSide === undefined ? ordinaryRing(points) : circlingRing(points, hole.circlingSide);
  });
  return [{ outer, holes }];
}

describe.each([['海が1つ', oneSea, 1400, 1], ['海が2つ', twoSeas, 400, 2]] as const)('%s', (_, points, seaArea, holeCount) => {
  it.each([0, 170, -180])('広い土地を選んでも描き始めた経線を残さない（%s度）', (origin) => {
    for (const sign of [1, -1]) for (const reverse of [true, false]) {
      const narrow = session(points, origin, sign, reverse);
      const wide = flipLandSide(narrow);
      const span = readPoleSpan(wide);
      if (span === null || span === 'same-width') throw new Error('両極に触れる形ではない');
      expect(span.narrow).toBe(false);
      // 書き直す前と同じ土地を別に測る。
      const original: WorldArea = [{ outer: ordinaryRing(continuousCorners(span.vertices.map((v) => v.coordinate))), holes: [] }];
      const draft = draftOf(wide);
      const land = landOf(draft);
      expect(land[0]!.outer).toMatchObject({ kind: 'circling', points: [] });
      expect(land[0]!.holes).toHaveLength(holeCount);
      expect(draft.emptyOuterFrom).toBeDefined();
      expect(worldLandDeg2(land)).toBeCloseTo(worldArea - seaArea, 6);
      expect(worldLandDeg2(original)).toBeCloseTo(worldArea - seaArea, 6);
      expect(sameWorldLand(land, original)).toBe(true);
      const saved = joinedFaceShape(draft)!;
      const savedLand = resolveWorldArea(saved.shape, saved.vertices)!;
      expect(sameWorldLand(savedLand, land)).toBe(true);
      // 実際の海の曲がる角は、その位置のまま残る。
      const coordinates = new Set(land[0]!.holes.flatMap((h) => h.points.map(samePointKey)));
      const corners: readonly Pair[] = holeCount === 1 ? [[0, 50], [20, 20], [20, -20], [0, -50]]
        : [[0, 30], [20, 20], [0, 10], [0, -10], [20, -20], [0, -30]];
      for (const [lon, lat] of corners) expect(coordinates.has(samePointKey({ lon: lon + origin, lat: lat * sign }))).toBe(true);
      // 海の端を超えた経線は土地の内側。輪郭の線は海だけに付く。
      for (const lat of [-70, 70]) expect(locateInWorldArea({ lon: origin, lat }, land)).toBe(POINT_LOCATION.Inside);
      const outline = worldPieceOutline(land[0]!);
      expect(outline.bands.every((b) => b.unlined === true)).toBe(true);
      expect(outline.rings.flatMap((r) => r.lines).flatMap((l) => l.points).every((p) => Math.abs(p.lat) <= 50)).toBe(true);
      // 元の図形から別に書いた海の包絡線で、整数格子の間の点を比較する。
      for (let lon = -179.5; lon < 180; lon += 3) for (let lat = -89.5; lat < 90; lat += 3) {
        const y = Math.abs(lat);
        const extent = holeCount === 1
          ? y < 20 ? 20 : Math.max(0, (50 - y) * 2 / 3)
          : y < 10 || y > 30 ? 0 : 20 - 2 * Math.abs(y - 20);
        if (Math.abs(lon - extent) < 1e-9 || lon === 0) continue;
        const expected = !(lon > 0 && lon < extent);
        expect(locateInWorldArea({ lon: origin + lon, lat }, land) === POINT_LOCATION.Inside).toBe(expected);
      }
    }
  });
});

it('海が1点だけ経線に触れる形は、無理に2つの穴に書き直さない', () => {
  const wide = flipLandSide(session([[0,-60],[0,0],[0,60],[0,90],[20,60],[0,20],[20,-20],[20,-60],[0,-90]], 0, 1, false));
  const draft = draftOf(wide);
  expect(draft.circlingSide).toBeUndefined();
  expect(draft.joinedHoles).toBeUndefined();
});
it('幅を1周まで使わない、狭い土地とその反対側は、普通の輪のまま', () => {
  const a = session([[0,-60],[0,60],[0,90],[20,60],[20,-60],[0,-90]], 0, 1, false);
  expect(draftOf(a).circlingSide).toBeUndefined();
  expect(draftOf(flipLandSide(a)).circlingSide).toBeUndefined();
});

it('海の曲がる角に吸着した番号を、経線を消すときも残す', () => {
  const start = oneSea.reduce((s, [lon, lat]) => {
    const point = { lon, lat };
    return lon === 0 && lat === 50
      ? placeVertex(s, point, asFeatureId('N'), asVertexId('corner'), null, point)
      : placeVertex(s, point);
  }, startSession(ADD_TOOL_KIND.Face));
  const draft = draftOf(flipLandSide(start));
  expect(draft.circlingSide).toBe('north');
  expect(draft.vertices.find((v) => samePointKey(v.coordinate) === samePointKey({ lon: 0, lat: 50 })))
    .toMatchObject({ sharedVertexId: asVertexId('corner'), sharedVertexCoordinate: { lon: 0, lat: 50 } });
});

it.each([1, -1])('1〜2目盛りの曲がった海を削ってしまうなら、元の輪を保つ（%s）', (sign) => {
  const points: readonly Pair[] = [[0,-80],[0,-10],[0,40],[0,90],[0,55],[1e-7,25],[2e-7,10],[2e-7,-20],[1e-7,-60],[0,-70],[0,-90]];
  const wide = flipLandSide(session(points, 0, sign, false));
  const span = readPoleSpan(wide);
  if (span === null || span === 'same-width') throw new Error('両極に触れる形ではない');
  const original: WorldArea = [{ outer: ordinaryRing(continuousCorners(span.vertices.map(v => v.coordinate))), holes: [] }];
  const draft = draftOf(wide);
  expect(draft.circlingSide).toBeUndefined();
  expect(draft.joinedHoles).toBeUndefined();
  const land = landOf(draft);
  expect(worldLandDeg2(land)).toBe(worldLandDeg2(original));
  expect(locateInWorldArea({ lon: 1e-7, lat: -5 * sign }, land)).toBe(POINT_LOCATION.Outside);
  const retained = new Set(land[0]!.outer.points.map(samePointKey));
  for (const [lon, lat] of [[0,55],[0,-70]]) expect(retained.has(samePointKey({lon:lon!,lat:lat!*sign}))).toBe(true);
});
it.each([1e-7, 2e-7])('目盛り幅 %s の海でも面積と角が保たれるならつなぐ', (width) => {
  const points: readonly Pair[] = [[0,-60],[0,0],[0,60],[0,90],[0,50],[width,50],[width,-50],[0,-50],[0,-90]];
  const wide = flipLandSide(session(points, 0, 1, false));
  const draft = draftOf(wide);
  expect(draft.circlingSide).toBe('north');
  const land = landOf(draft);
  expect(land[0]!.holes).toHaveLength(1);
});

it.each([true, false])('経度20度から1周し東端を360度へ引っ込め、反対側を選ぶ（逆順 %s）', (reverse) => {
  const points: readonly Pair[] = [[20,-60],[20,0],[20,60],[20,90],[140,90],[260,90],[380,90],[380,50],[360,20],[360,-20],[380,-50],[380,-90],[260,-90],[140,-90],[20,-90]];
  const wide = flipLandSide(session(points, 0, 1, reverse));
  const draft = draftOf(wide);
  expect(draft.circlingSide).toBe('north');
  const land = landOf(draft);
  expect(worldLandDeg2(land)).toBe(63400);
  expect(land[0]!.holes).toHaveLength(1);
  const retained = new Set(land[0]!.holes[0]!.points.map(samePointKey));
  for (const [lon, lat] of [[0,20],[0,-20],[20,50],[20,-50]]) expect(retained.has(samePointKey({lon:lon!,lat:lat!}))).toBe(true);
  for (const lat of [-70,70]) expect(locateInWorldArea({lon:20,lat},land)).toBe(POINT_LOCATION.Inside);
  expect(locateInWorldArea({lon:10,lat:0},land)).toBe(POINT_LOCATION.Outside);
  expect(locateInWorldArea({lon:30,lat:0},land)).toBe(POINT_LOCATION.Inside);
});


it('面積の検算だけが変化を見つける細い海は、元の輪のままにする', () => {
  const points: readonly Pair[] = [[0,-80],[0,80],[0,90],[0,45],[3e-7,34],[1e-7,-13],[0,-15],[1e-7,-24],[0,-43],[0,-90]];
  const wide = flipLandSide(session(points, 0, 1, false));
  const draft = draftOf(wide);
  expect(draft.circlingSide).toBeUndefined();
  expect(draft.joinedHoles).toBeUndefined();
  expect(worldLandDeg2(landOf(draft))).toBeCloseTo(64799.99998745, 9);
});

it.each([1, -1])('両側が土地で同じ場所を2回通る曲がった線は残さない（%s）', (sign) => {
  const points: readonly Pair[] = [[20,0],[0,-20],[5,-40],[0,-60],[0,-90],[0,-60],[5,-40],[0,-20],[0,20],[0,60],[0,90],[0,60],[0,20]];
  const placed = points.reduce((s, [lon, lat], i) => {
    const p = { lon, lat: sign * lat };
    return i === 0 || i === 2
      ? placeVertex(s, p, asFeatureId('N'), asVertexId(i === 0 ? 'real-corner' : 'false-corner'), null, p)
      : placeVertex(s, p);
  }, startSession(ADD_TOOL_KIND.Face));
  const wide = flipLandSide(placed);
  const span = readPoleSpan(wide);
  if (span === null || span === 'same-width') throw new Error('両極の輪ではない');
  const original: WorldArea = [{ outer: ordinaryRing(continuousCorners(span.vertices.map(v => v.coordinate))), holes: [] }];
  const draft = draftOf(wide);
  expect(draft.circlingSide).toBe('north');
  const saved = joinedFaceShape(draft)!;
  const land = resolveWorldArea(saved.shape, saved.vertices)!;
  expect(land[0]!.outer.points).toEqual([]);
  expect(land[0]!.holes).toHaveLength(1);
  expect(sameWorldLand(original, land)).toBe(true);
  expect(worldLandDeg2(land)).toBeCloseTo(64400, 9);
  expect(land[0]!.holes[0]!.points.map(samePointKey).sort()).toEqual(
    [{lon:20,lat:0},{lon:0,lat:20 * sign},{lon:0,lat:-20 * sign}].map(samePointKey).sort(),
  );
  expect(saved.shape.rings[1]!.vertexIds).toContain(asVertexId('real-corner'));
  expect(saved.shape.rings.flatMap(r => r.vertexIds)).not.toContain(asVertexId('false-corner'));
  expect(locateInWorldArea({lon:5,lat: -40 * sign}, land)).toBe(POINT_LOCATION.Inside);
});


it('同じ場所から1目盛り外れた本物の海の角は、繰り返した角とみなさない', () => {
  const points: readonly Pair[] = [[20,0],[0,-20],[5,-40],[0,-60],[0,-90],[0,-60],[5,-40],[0,-20],[0,20],[0,60],[0,90],[1e-7,60],[0,20]];
  const placed = points.reduce((s, [lon, lat], i) => {
    const p = { lon, lat };
    return i === 11 ? placeVertex(s, p, asFeatureId('N'), asVertexId('unique-corner'), null, p) : placeVertex(s, p);
  }, startSession(ADD_TOOL_KIND.Face));
  const draft = draftOf(flipLandSide(placed));
  expect(draft.circlingSide).toBeUndefined();
  expect(draft.joinedHoles).toBeUndefined();
  expect(draft.vertices.find(v => v.sharedVertexId === asVertexId('unique-corner'))?.sharedVertexCoordinate).toEqual({lon: 1e-7, lat: 60});
});
