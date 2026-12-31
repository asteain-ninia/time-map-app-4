// 世界を一周する分断線で、一周の輪郭を持つ面を北側と南側に分ける（技術方針 §6.27）。
//
//   npx vitest run src/ui/knife/split-around-world.test.tsx

import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../../domain/coordinate';
import { createGeoParams } from '../../domain/geo/geo-params';
import { POINT_LOCATION } from '../../domain/geometry/index';
import { placedShortWay } from '../../domain/geo/long-edge';
import { checkSplittable, prepareSplit, ISLAND_PLACE, KNIFE_PHASE, pieceAreasKm2, placesFor, SPLIT_CHECK_STATUS, SPLIT_REJECT } from '../../domain/knife/index';
import { CIRCLING_SPLIT_TEXT, SPLIT_REJECT_TEXT } from '../../domain/knife/messages';
import { splitRefusalText } from '../../domain/knife/refusal-text';
import { sameWorldLand } from '../../domain/world-ring/world-land';
import { circlingRing, locateInWorldArea, worldAreaKm2 } from '../../domain/world-ring/world-ring';
import { buildKnifePrimitives } from '../../render/knife-batch';

import type { DomainRoot } from '../consistency-context';
import { F, Y, hist, project } from '../fixtures-vanish-shape';
import { box, circle, expectSound, face, idAt, kindsOf, landAt, N, oneYear, piecesAt, PLAIN, S, type Face, type Kinds, type LonLat, type RingSpec } from '../fixtures-world-circling';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { lineOf, split } from './fixtures-split';

const GEO = createGeoParams(40_000, 0);
const CLOSED = { closed: true } as const;
const WHOLE: RingSpec = { at: [], side: N };
const LOOP: readonly LonLat[] = [[-100, 50], [20, 55], [140, 48]];
const checkOf = (root: DomainRoot, line: readonly LonLat[], closed = true) =>
  checkSplittable(featureByIdAt(root, Y(1000), F('A'))!, verticesAt(root, Y(1000)), lineOf(line, closed));
const refusal = (f: Face, line: readonly LonLat[], closed = true): readonly [string, string] => {
  const check = checkOf(project([oneYear(f)]), line, closed);
  if (check.status === SPLIT_CHECK_STATUS.Splittable) throw new Error('分けられた');
  return [check.reason, splitRefusalText(f.feature, lineOf(line, closed), check)];
};

describe('一周する分断線で、北側と南側の 2 つに分かれる', () => {
  const CASES: readonly (readonly [string, Face, readonly LonLat[], Kinds])[] = [
    ['北極を囲む土地', face('A', circle(20, N)), LOOP, [[N], [N, S]]],
    ['南極を囲む土地', face('A', circle(-20, S)), LOOP.map(([lon, lat]) => [lon, -lat] as const), [[N, S], [S]]],
    ['両側が一周する土地', face('A', circle(20, N), [circle(75, N)]), LOOP, [[N, N], [N, S]]],
    ['世界の全部', face('A', WHOLE), LOOP, [[N], [S]]],
    ['海のある世界の全部', face('A', WHOLE, [box(-20, -10, 20, 10)]), LOOP, [[N], [PLAIN, S]]],
    ['海岸線を 2 か所で横切る線', face('A', WHOLE, [box(-20, 40, 20, 60)]), LOOP, [[N], [S]]],
    ['飛び地のある土地', face('A', circle(20, N), [], [box(0, -30, 30, 0)]), LOOP, [[N], [N, S, PLAIN]]],
    ['1 点の円', face('A', circle(20, N)), [[30, 50]], [[N], [N, S]]],
    ['2 点の線', face('A', circle(20, N)), [[30, 50], [100, 60]], [[N], [N, S]]],
    ['西回りの線', face('A', circle(20, N)), [...LOOP].reverse(), [[N], [N, S]]],
    ['1 周ずれた経度の線', face('A', circle(20, N)), LOOP.map(([lon, lat]) => [lon + 360, lat] as const), [[N], [N, S]]],
    ['最初の点に重ねて終わる線', face('A', circle(20, N)), [...LOOP, [260, 50]], [[N], [N, S]]],
    ['半周以上の辺がある線', face('A', circle(20, N)), [[0, 50], [180, 50], [270, 50]], [[N], [N, S]]],
  ];
  const outlines = (kinds: Kinds): number[] => kinds.map((k) => k.filter((side) => side !== undefined).length);
  it.each(CASES)('%s', (_, a, line, kinds) => {
    const before = project([oneYear(a)]);
    for (const inherit of [0, 1]) {
      const root = split(before, 'A', line, { ...CLOSED, inherit });
      expectSound(root, before, 'A');
      expect(piecesAt(root, 'A')).toHaveLength(2);
      const got = outlines(kindsOf(root, 'A'));
      expect(got.sort()).toEqual(outlines(kinds).sort());
      // 残すほうに選んだ側が、元の面のままになる。0 番が北側、1 番が南側である。
      const result = prepareSplit(a.feature, verticesAt(before, Y(1000)), lineOf(line, true)).result!;
      expect(sameWorldLand(result.pieces![inherit]!.world!, landAt(root, 'A')!)).toBe(true);
    }
  });

  it('隣の面が海岸線を共有する所にも、切り口の頂点が入る', () => {
    const west = face('A', { at: [[0, 20], [120, 70], [-120, 20]], side: N });
    const before = project([oneYear(west), oneYear(face('B', { at: [[0, 20], [120, 70], [-120, 20]], side: S }))]);
    const root = split(before, 'A', [[0, 45], [120, 45], [240, 45]], CLOSED);
    expectSound(root, before, 'A');
    for (const at of [[60, 45], [180, 45], [-180, 45]] as const) {
      const shared = idAt(root, 'B', at);
      if (at[0] === 60) expect(shared).toBeDefined();
      for (const id of piecesAt(root, 'A')) expect(idAt(root, id, at)).toBe(shared);
    }
  });

  it('より新しい年の歴史の錨は、分けた後も元の形のままである', () => {
    const a = face('A', circle(20, N));
    const before = project([hist('A', [1000, 1500].map((year) => ({ year, features: [a.feature], vertices: a.vertices })))]);
    const root = split(before, 'A', LOOP, CLOSED);
    expectSound(root, before, 'A');
    expect(piecesAt(root, 'A', 1500)).toEqual(['A']);
    expect(sameWorldLand(landAt(root, 'A', 1500)!, landAt(before, 'A')!)).toBe(true);
  });
});

describe('分けられない線', () => {
  it('片側に土地が無い線は、理由を言って断る', () => {
    for (const [f, line] of [
      [face('A', circle(60, N)), LOOP],
      [face('A', circle(60, N)), [[0, -40]]],
      [face('A', circle(20, N), [circle(40, N)]), LOOP],
      [face('A', circle(50, N)), [[0, 50], [120, 50], [240, 50]]],
    ] as const) {
      const [reason, text] = refusal(f, line);
      expect(reason).toBe(SPLIT_REJECT.DoesNotPierce);
      expect(text).toContain('片側に');
    }
  });

  it('自分と交わる線は断る', () => {
    const [reason, text] = refusal(face('A', circle(20, N)), [[0, 50], [100, 50], [60, 70], [60, 30], [180, 50], [270, 50]]);
    expect(reason).toBe(SPLIT_REJECT.SelfIntersectingCut);
    expect(text).toContain('自分自身と交わっています');
  });

  it('始点の 1 周先まで続く開いた線では、最初の点の円をクリックして閉じるように言う', () => {
    const text = refusal(face('A', circle(20, N)), [[0, 50], [120, 50], [240, 50], [360, 50]], false)[1];
    expect(text).toContain('最初の点の円をクリック');
  });
});

describe('一周する土地と飛び地を通る、開いた分断線', () => {
  const country = face('A', circle(20, N), [], [box(0, -30, 30, 0)]);
  const POLAR: readonly LonLat[] = [[-60, 10], [-60, 60], [60, 60], [60, 10], [60, -15]];

  it('両方を通り抜ければ分けられる', () => {
    expect(checkOf(project([oneYear(country)]), [...POLAR, [-20, -15]], false).status).toBe(SPLIT_CHECK_STATUS.Splittable);
  });

  it.each<[string, readonly LonLat[]]>([
    ['飛び地の中で同じ道を折り返す', [...POLAR, [15, -15], [60, -15]]],
    ['飛び地は通り抜けるが、一周する土地の中で同じ道を折り返す', [[-20, -15], [60, -15], [60, 10], [60, 60], [60, 10]]],
  ])('%s線は、分割の全体を断る', (_, line) => {
    expect(refusal(country, line, false)).toEqual([SPLIT_REJECT.DoesNotPierce, SPLIT_REJECT_TEXT.doesNotPierce]);
  });
});

describe('一周する土地を含む面の、いつも切る土地', () => {
  /** いつも切る土地のうち先頭の、西の端の経度と南の端の緯度。 */
  const mainOf = (outer: RingSpec, islands: readonly RingSpec[], line: readonly LonLat[]): LonLat => {
    const check = checkOf(project([oneYear(face('A', outer, [], islands))]), line, false);
    if (check.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error(check.reason);
    const { points } = check.outlines!.fixed[0]!.whole.world![0]!.outer;
    return [Math.min(...points.map(({ lon }) => lon)), Math.min(...points.map(({ lat }) => lat))];
  };
  it('同じ大きさなら、輪の並び順によらず、西にあるほう、それも同じなら南にあるほうを切る（B69）', () => {
    // 北極を囲む土地と南極を囲む土地。線は両方を切る。
    const both: readonly LonLat[] = [[0, 50], [0, 70], [60, 70], [60, 0], [60, -70], [0, -70], [0, -50]];
    const [north, south] = [circle(60, N), circle(-60, S)];
    expect([mainOf(north, [south], both)[1], mainOf(south, [north], both)[1]]).toEqual([-60, -60]);
    // 一周する土地の南に並ぶ、同じ大きさの 2 つの島。線は島だけを切る。
    const [west, east] = [box(-60, -10, -40, 10), box(20, -10, 40, 10)];
    const across: readonly LonLat[] = [[-70, 2], [50, 2]];
    expect([mainOf(circle(60, N), [west, east], across), mainOf(circle(60, N), [east, west], across)]).toEqual([[-60, -10], [-60, -10]]);
  });

  it('一周する土地を 2 つとも切る線でも、いつも切るのは 1 つで、もう 1 つは割らずにどちらの地物にも入れられる（B978）', () => {
    const country = face('A', circle(50, N), [], [circle(-60, S)]);
    const line: readonly LonLat[] = [[0, 40], [0, 70], [60, 70], [60, 0], [60, -70], [0, -70], [0, -50]];
    const root = project([oneYear(country)]);
    const check = checkOf(root, line, false);
    if (check.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error(check.reason);
    const { fixed, islands } = check.outlines!;
    expect([fixed.length, islands.length]).toEqual([1, 1]);
    expect(placesFor(islands[0]!)).toEqual([ISLAND_PLACE.Cut, ISLAND_PLACE.Keep, ISLAND_PLACE.New]);
    for (const [place, owner] of [[ISLAND_PLACE.Keep, 'A'], [ISLAND_PLACE.New, 'NEW1']] as const) {
      const after = split(root, 'A', line, { places: new Map([[0, place]]) });
      expectSound(after, root, 'A');
      const ownersOf = (at: LonLat): string[] => ['A', 'NEW1'].filter((id) =>
        locateInWorldArea(createCoordinate(at[0], at[1]), landAt(after, id)!) === POINT_LOCATION.Inside);
      expect([ownersOf([30, -65]), ownersOf([120, -80])]).toEqual([[owner], [owner]]);
      expect([ownersOf([30, 60]), ownersOf([120, 80])].flat().sort()).toEqual(['A', 'NEW1']);
    }
  });
});

describe('仮の線', () => {
  const drawn = (line: readonly LonLat[]) => buildKnifePrimitives({
    state: { phase: KNIFE_PHASE.DrawingCut, targetId: F('A'), line: lineOf(line, true) }, targetShape: undefined, zoom: 1,
  });
  it.each([['1 点の円', [[30, 50]]], ['2 点の線', [[30, 50], [100, 60]]], ['3 点の線', LOOP]] as const)('%sは、世界の端から端まで続く線で描き、内側を塗らない', (_, line) => {
    const lines = drawn(line).flatMap((p) => (p.kind === 'line' ? [p.points] : []));
    expect(lines).toHaveLength(1);
    expect(Math.abs(lines[0]!.at(-1)!.lon - lines[0]![0]!.lon)).toBe(360);
    expect(lines[0]!.at(-1)!.lat).toBe(lines[0]![0]!.lat);
    expect(drawn(line).some((p) => p.kind === 'polygon' && p.ring.length === line.length && p.ring.every(({ lat }) => Math.abs(lat) < 90))).toBe(false);
  });
});

describe('決まった種の乱数で作った面と、一周する分断線', () => {
  it('分けた土地の合計が元と一致し、隣と重ならず、開き直しても同じ', () => {
    let seed = 97;
    const random = (): number => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
    const at = (from: number, to: number): number => Math.round((from + (to - from) * random()) * 1e4) / 1e4;
    const course = (n: number, from: number, to: number): LonLat[] => {
      const lons = Array.from({ length: n }, (_, k) => at((k * 360) / n - 180, ((k + 0.45) * 360) / n - 180));
      if (random() < 0.5) lons.reverse();
      return lons.map((lon) => [lon, at(from, to)] as const);
    };
    const counts = { split: 0, refused: 0 };
    for (let i = 0; i < 400; i += 1) {
      const coast = course(1 + Math.floor(random() * 6), -30, 40);
      const seas = random() < 0.5 ? [box(at(-60, -20), at(45, 55), at(0, 60), at(60, 80))] : [];
      const faces = [
        [face('A', { at: coast, side: N }, seas), face('B', { at: coast, side: S })],
        [face('A', { at: coast, side: S }), face('B', { at: coast, side: N }, seas)],
        [face('A', WHOLE, seas)],
        [face('A', { at: coast, side: N }, [circle(85, N)], [box(0, -80, 40, -50)]), face('B', { at: circle(85, N).at, side: N })],
      ][i % 4]!;
      const before = project(faces.map(oneYear));
      const points = course(1 + Math.floor(random() * 6), -60, 84).map(([lon, lat]) => createCoordinate(lon, lat));
      const placed = points.reduce<typeof points>((out, p) => [...out, placedShortWay(out.at(-1), p)], []);
      const line = placed.map(({ lon, lat }) => [lon, lat] as const);
      const check = checkOf(before, line);
      if (check.status !== SPLIT_CHECK_STATUS.Splittable) {
        expect(check.reason, JSON.stringify(line)).toBe(SPLIT_REJECT.DoesNotPierce);
        counts.refused += 1;
        continue;
      }
      counts.split += 1;
      const root = split(before, 'A', line, CLOSED);
      expectSound(root, before, 'A');
      expect(piecesAt(root, 'A')).toHaveLength(2);
      const lands = piecesAt(root, 'A').map((id) => worldAreaKm2(landAt(root, id)!, GEO));
      const store = verticesAt(before, Y(1000));
      const target = featureByIdAt(before, Y(1000), F('A'))!;
      pieceAreasKm2(prepareSplit(target, store, lineOf(line, true)).result!, GEO).forEach((km2, k) => expect(km2 / lands[k]!).toBeCloseTo(1, 6));
      if (seas.length === 0 && faces.length === 1) {
        expect(sameWorldLand(landAt(root, 'A')!, [{ outer: circlingRing(points, N), holes: [] }])).toBe(true);
      }
    }
    expect(counts.split).toBeGreaterThan(300);
  }, 60_000);
});

describe('普通の輪郭の面を、閉じた線で分けられないとき（B950）', () => {
  const plain = face('A', box(0, -20, 20, 20));
  it('世界を一周する線は、外から外まで描く線を案内する', () => {
    expect(refusal(plain, [[-100, -5], [0, 5], [100, -5]])).toEqual([SPLIT_REJECT.DrawnLongEdge, CIRCLING_SPLIT_TEXT.plainOutline]);
  });
  it('一周しない線のちょうど 180 度の辺は、頂点を足すよう案内し、足せば分けられる', () => {
    expect(refusal(plain, [[-90, -5], [90, -5], [90, 5], [-90, 5]])).toEqual([SPLIT_REJECT.DrawnLongEdge, SPLIT_REJECT_TEXT.drawnLongEdge]);
    expect(checkOf(project([oneYear(plain)]), [[-90, -5], [10, -5], [90, -5], [90, 5], [10, 5], [-90, 5]]).status).toBe(SPLIT_CHECK_STATUS.Splittable);
  });
});
