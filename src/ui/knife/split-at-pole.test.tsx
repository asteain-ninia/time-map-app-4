// 極の点を持つ分断線（技術方針 §6.27）。極に着く線は、両隣の点からまっすぐ極へ向かう。極の点の経度は使わない。
//
//   npx vitest run src/ui/knife/split-at-pole.test.tsx

import { describe, expect, it } from 'vitest';

import { createGeoParams } from '../../domain/geo/geo-params';
import type { LeafFeature } from '../../domain/feature';
import { createCoordinate, type WorldCoordinate } from '../../domain/coordinate';
import { placedShortWay } from '../../domain/geo/long-edge';
import { POINT_LOCATION } from '../../domain/geometry/predicates';
import { arrangeIslands, checkSplittable, prepareSplit, pieceAreasKm2, SPLIT_CHECK_STATUS, SPLIT_REJECT } from '../../domain/knife/index';
import { splitRefusalText } from '../../domain/knife/refusal-text';
import { sameWorldLand } from '../../domain/world-ring/world-land';
import { locateInWorldArea, worldAreaKm2 } from '../../domain/world-ring/world-ring';

import type { DomainRoot } from '../consistency-context';
import { F, Y, hist, project } from '../fixtures-vanish-shape';
import { box, circle, expectSound, face, idAt, kindsOf, landAt, N, oneYear, piecesAt, PLAIN, S, type Face, type LonLat } from '../fixtures-world-circling';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { lineOf, split } from './fixtures-split';

const GEO = createGeoParams(40_000, 0);
const CAP = circle(60, N);
/** 極まで届く普通の面。 */
const SECTOR = face('A', { at: [[-85, 60], [0, 58], [85, 60], [85, 90], [0, 90], [-85, 90]] });
const checkOf = (root: DomainRoot, line: readonly LonLat[], closed = false) =>
  checkSplittable(featureByIdAt(root, Y(1000), F('A'))!, verticesAt(root, Y(1000)), lineOf(line, closed));
const refusal = (f: Face, line: readonly LonLat[], closed = false): readonly [string, string] => {
  const check = checkOf(project([oneYear(f)]), line, closed);
  if (check.status === SPLIT_CHECK_STATUS.Splittable) throw new Error('分けられた');
  return [check.reason, splitRefusalText(f.feature, lineOf(line, closed), check)];
};
/** 点 `at` を土地に持つ片。 */
const ownerAt = (root: DomainRoot, [lon, lat]: LonLat): string | undefined =>
  piecesAt(root, 'A').find((id) => locateInWorldArea(createCoordinate(lon, lat), landAt(root, id)!) === POINT_LOCATION.Inside);

describe('世界を一周する輪郭を持つ面', () => {
  it.each([
    ['北極を囲む土地', face('A', CAP), 1],
    ['南極を囲む土地', face('A', circle(-60, S)), -1],
  ] as const)('海岸から極まで描き、極から別の海岸へ出る線で、%sを半分に割る', (_, a, sign) => {
    for (const [west, pole, east] of [[0, 50, 180], [-30, -30, 150], [170, 0, -10], [10, 77, 100]] as const) {
      const before = project([oneYear(a)]);
      const root = split(before, 'A', [[west, 50 * sign], [pole, 90 * sign], [east, 50 * sign]]);
      expectSound(root, before, 'A');
      expect(kindsOf(root, 'A')).toEqual([[PLAIN], [PLAIN]]);
      const areas = piecesAt(root, 'A').map((id) => worldAreaKm2(landAt(root, id)!, GEO));
      const share = Math.abs(((east - west + 540) % 360) - 180) / 360;
      expect(Math.min(...areas) / (areas[0]! + areas[1]!)).toBeCloseTo(share, 9);
      // まっすぐ極へ向かうので、極のすぐそばまで、線の東と西が別の片になる。
      for (const lon of [west, east]) {
        for (const lat of [61, 75, 89]) expect(ownerAt(root, [lon - 0.01, lat * sign])).not.toBe(ownerAt(root, [lon + 0.01, lat * sign]));
      }
    }
  });

  it('極の点の経度を変えても、同じ形に分かれる', () => {
    const before = project([oneYear(face('A', CAP))]);
    const shapeAt = (pole: number) => checkOf(before, [[0, 50], [pole, 90], [100, 50]]);
    for (const pole of [-120, 0, 50, 100, 179]) expect(shapeAt(pole)).toEqual(shapeAt(50));
  });

  it('隣の一周する面と普通の面にも、切り口の頂点が入る', () => {
    const before = project([face('A', CAP), face('B', { at: CAP.at, side: S })].map(oneYear));
    const root = split(before, 'A', [[10, 50], [0, 90], [-170, 50]]);
    expectSound(root, before, 'A');
    for (const at of [[10, 60], [-170, 60]] as const) {
      expect(idAt(root, 'B', at)).toBeDefined();
      for (const id of piecesAt(root, 'A')) expect(idAt(root, id, at)).toBe(idAt(root, 'B', at));
    }
  });

  it('より新しい年の歴史の錨は、分けた後も元の形のままである', () => {
    const a = face('A', CAP);
    const before = project([hist('A', [1000, 1500].map((year) => ({ year, features: [a.feature], vertices: a.vertices })))]);
    const root = split(before, 'A', [[0, 50], [0, 90], [90, 50]]);
    expectSound(root, before, 'A');
    expect(piecesAt(root, 'A', 1500)).toEqual(['A']);
    expect(sameWorldLand(landAt(root, 'A', 1500)!, landAt(before, 'A')!)).toBe(true);
  });

  it('極に触れる海から出て、岸へ着く線でも分けられる', () => {
    const before = project([oneYear(face('A', { at: [], side: N }, [box(100, 0, 140, 30)]))]);
    const root = split(before, 'A', [[105, 20], [105, 90], [135, 20]]);
    expectSound(root, before, 'A');
    expect(piecesAt(root, 'A')).toHaveLength(2);
  });

  it('海岸から極までの 1 本だけでは分かれないので、別の海岸まで描くように言う', () => {
    for (const line of [[[0, 50], [0, 90]], [[0, 90], [20, 75], [0, 50]]] as const) {
      const [reason, text] = refusal(face('A', CAP), line);
      expect(reason).toBe(SPLIT_REJECT.DoesNotPierce);
      expect(text).toContain('極で終わっている');
      expect(text).toContain('別の海岸');
    }
    // 極が土地でない面と、世界の全部の面では、今までの案内のままである。
    expect(refusal(face('A', circle(40, N), [circle(60, N)]), [[0, 30], [0, 90]])[1]).toContain('描き始めた側の外まで戻る');
    expect(refusal(face('A', { at: [], side: N }), [[0, 30], [0, 90]])[1]).toContain('閉じて');
  });

  it('極を 2 度通る線は、自分と交わる線として断る', () => {
    expect(refusal(face('A', CAP), [[0, 50], [0, 90], [40, 50], [80, 50], [80, 90], [120, 50]])[0]).toBe(SPLIT_REJECT.SelfIntersectingCut);
  });

  it('同じ経線を極まで往復する線は断る', () => {
    expect(refusal(face('A', CAP), [[0, 50], [0, 90], [0, 50]])[0]).toBe(SPLIT_REJECT.DoesNotPierce);
  });
});

it.each([[face('A', { at: [], side: N })], [SECTOR]])('北極の点と南極の点が隣り合う線は、間に点を置くように言う', (f) => {
  for (const [line, closed] of [
    [[[0, 50], [0, 90], [0, -90], [30, 0]], false],
    [[[0, 50], [0, 90], [0, -90]], true],
  ] as const) {
    const [reason, text] = refusal(f, line, closed);
    expect(reason).toBe(SPLIT_REJECT.PolesAdjacent);
    expect(text).toContain('北極と南極の間に');
  }
});

describe('普通の面', () => {
  it.each([
    ['極で終わる線', [[30, 40], [-60, 90]], [[30]]],
    ['極から始まる線', [[-60, 90], [30, 40]], [[30]]],
    ['極を通る線', [[-40, 40], [70, 90], [30, 40]], [[-40, 30]]],
  ] as const)('%sは、隣の点からまっすぐ極へ向かう', (_, line, [cuts]) => {
    const before = project([oneYear(SECTOR)]);
    const root = split(before, 'A', line);
    expectSound(root, before, 'A');
    for (const lon of cuts) {
      for (const lat of [62, 75, 89]) expect(ownerAt(root, [lon - 0.01, lat])).not.toBe(ownerAt(root, [lon + 0.01, lat]));
    }
  });

  it('飛び地のある面でも、まっすぐ極へ向かう', () => {
    const before = project([oneYear(face('A', { at: [[-85, 60], [0, 58], [85, 60], [85, 90], [0, 90], [-85, 90]] }, [], [box(-20, 0, 20, 20)]))]);
    const root = split(before, 'A', [[30, 40], [-60, 90]]);
    expectSound(root, before, 'A');
    for (const lat of [62, 75, 89]) expect(ownerAt(root, [29.99, lat])).not.toBe(ownerAt(root, [30.01, lat]));
  });

  it('極に触れない面の上を極へ抜ける線も、まっすぐ切る', () => {
    const before = project([oneYear(face('A', box(-50, 40, 50, 70)))]);
    const root = split(before, 'A', [[10, 30], [80, 90]]);
    expectSound(root, before, 'A');
    expect(ownerAt(root, [9.99, 69])).not.toBe(ownerAt(root, [10.01, 69]));
  });
});

describe('決まった種の乱数で作った面と、極の点を持つ分断線', () => {
  const FACES: Readonly<Record<string, () => Face[]>> = {
    北極を囲む土地: () => [face('A', CAP), face('B', { at: CAP.at, side: S })],
    '1 点の円': () => [face('A', { at: [[30, 55]], side: N }), face('B', { at: [[30, 55]], side: S })],
    穴と飛び地のある土地: () => [face('A', circle(50, N), [box(-20, 60, 30, 75)], [box(50, 10, 90, 35)])],
    海のある世界の全部: () => [face('A', { at: [], side: N }, [box(-40, 20, 50, 60)])],
    極まで届く普通の面: () => [SECTOR, face('B', { at: [[-85, 60], [-85, 20], [85, 20], [85, 60], [0, 58]] })],
    飛び地のある普通の面: () => [face('A', { at: [[-85, 60], [0, 58], [85, 60], [85, 90], [0, 90], [-85, 90]] }, [], [box(-20, 0, 40, 20)])],
  };
  it.each(Object.entries(FACES))('%s: 分けた土地の合計が元と一致し、隣と重ならず、開き直しても同じ', (_, make) => {
    let seed = 41;
    const random = (): number => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
    const at = (from: number, to: number): number => Math.round((from + (to - from) * random()) * 1e4) / 1e4;
    let committed = 0;
    for (let i = 0; i < 150; i += 1) {
      const count = 2 + Math.floor(random() * 4);
      const closed = count > 2 && random() < 0.35;
      const pole = Math.floor(random() * count);
      const points: WorldCoordinate[] = [];
      let lon = at(-120, 120);
      for (let k = 0; k < count; k += 1) {
        lon += at(-100, 130);
        const inner = k > 0 && k < count - 1;
        points.push(placedShortWay(points.at(-1), createCoordinate(lon, k === pole ? 90 : closed || inner ? at(15, 88) : at(5, 49))));
      }
      const line = points.map((p) => [p.lon, p.lat] as const);
      const faces = make();
      const before = project(faces.map(oneYear));
      if (checkOf(before, line, closed).status !== SPLIT_CHECK_STATUS.Splittable) continue;
      let root: DomainRoot;
      try {
        root = split(before, 'A', line, { closed });
      } catch (error) {
        throw new Error(`${JSON.stringify(line)} ${String(closed)}`, { cause: error });
      }
      committed += 1;
      expectSound(root, before, 'A');
      const cut = prepareSplit(featureByIdAt(before, Y(1000), F('A')) as LeafFeature, verticesAt(before, Y(1000)), lineOf(line, closed)).result!;
      const result = arrangeIslands(cut, 0);
      const lands = piecesAt(root, 'A').map((id) => worldAreaKm2(landAt(root, id)!, GEO));
      const areas = pieceAreasKm2(result, GEO);
      expect(lands).toHaveLength(2);
      [areas[0]!, areas.slice(1).reduce((sum, km2) => sum + km2,0)].forEach((km2, k) => expect(km2 / lands[k]!, JSON.stringify(line)).toBeCloseTo(1, 6));
    }
    expect(committed).toBeGreaterThan(25);
  });
});
