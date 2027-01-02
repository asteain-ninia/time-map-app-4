// 世界を一周する輪郭を含む面について、和・差・積および分割の結果を手計算で確認できる形。
import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { ringCirclesWorld } from '../geo/long-edge';
import { POINT_LOCATION } from '../geometry/predicates';
import { asVertexId } from '../ids';
import { createVertexPool, pieceVertexIds } from '../piece-vertices';
import { createVertex } from '../vertex';
import { REUSE_ALWAYS, seedFromGroups } from '../vertex-reuse';
import { vertexCoordKey } from '../vertex-weld';
import {
  combineWorldAreas,
  combineWorldAreasSteps,
  cutWorldArea,
  divideWorldArea,
  normalizedWorldArea,
  WORLD_AREA_FAILURE,
  type WorldAreaResult,
} from './world-area-ops';
import { box, land, type Pair, points } from './fixtures';
import {
  circlingRing,
  isReadableRing,
  locateInWorldArea,
  ordinaryRing,
  WHOLE_WORLD_RING,
  worldAreaDeg2,
  worldRingContainment,
  type WorldArea,
  type WorldRing,
} from './world-ring';

const COAST = points([-150, 40], [-50, 45], [60, 40], [150, 45]);
const cap = land(circlingRing(COAST, 'north'));

function ok(result: WorldAreaResult): WorldArea {
  if (!result.ok) throw new Error(result.reason);
  return result.area;
}
const kinds = (area: WorldArea): string[] =>
  area.map(({ outer, holes }) => [outer, ...holes].map((r) => (r.kind === 'circling' ? r.poleSide : 'ordinary')).join('+')).sort();
const all = (area: WorldArea): WorldCoordinate[] =>
  area.flatMap(({ outer, holes }) => [outer, ...holes].flatMap((r) => r.points));
const sorted = (list: readonly WorldCoordinate[]): string[] => list.map(vertexCoordKey).sort();

/** 輪の並びを、始点と向きによらない形にする。 */
function cycle(list: readonly WorldCoordinate[]): string {
  const keys = list.map(vertexCoordKey);
  const turns = [keys, [...keys].reverse()].flatMap((k) => k.map((_, i) => [...k.slice(i), ...k.slice(0, i)].join(' ')));
  return turns.sort()[0]!;
}

describe('3. 和・差・積', () => {
  it('何もしない演算は、頂点の座標の実体と並びを変えない', () => {
    const area: WorldArea = [
      { outer: circlingRing(COAST, 'north'), holes: [circlingRing(points([12.3456789, 80.7654321]), 'north'), box(170, 60, -170, 65)] },
      { outer: box(-170, 10, 170, 20), holes: [] },
    ];
    for (const same of [normalizedWorldArea(area), combineWorldAreas('intersection', area, area), combineWorldAreas('union', area, area)]) {
      const result = ok(same);
      expect(kinds(result)).toEqual(kinds(area));
      const before = area.flatMap(({ outer, holes }) => [outer, ...holes]).map((r) => cycle(r.points)).sort();
      expect(result.flatMap(({ outer, holes }) => [outer, ...holes]).map((r) => cycle(r.points)).sort()).toEqual(before);
      const originals = new Set(all(area));
      for (const point of all(result)) expect(originals.has(point)).toBe(true);
    }
  });

  it('一周どうし: 差は一周の穴、逆向きどうしの積は 2 つの輪に挟まれた土地', () => {
    const inner = land(circlingRing(points([10, 70]), 'north'));
    const rest = ok(combineWorldAreas('difference', cap, inner));
    expect(kinds(rest)).toEqual(['north+north']);
    expect(sorted(all(rest))).toEqual(sorted([...COAST, ...points([10, 70])]));
    expect(ok(combineWorldAreas('difference', inner, cap))).toEqual([]);
    const between = ok(combineWorldAreas('intersection', land(circlingRing(points([0, -30]), 'north')), land(circlingRing(points([0, 20]), 'south'))));
    expect(worldAreaDeg2(between)).toBeCloseTo(360 * 50, 9);
    expect(kinds(between)).toEqual(['south+south']);
    expect(ok(combineWorldAreas('union', rest, inner))).toHaveLength(1);
    expect(kinds(ok(combineWorldAreas('union', rest, inner)))).toEqual(['north']);
  });

  it('一周と普通: 東西の端をまたぐ面を足す・引く・穴をあける・島を作る', () => {
    const joined = ok(combineWorldAreas('union', cap, land(box(170, 30, -170, 60))));
    expect(kinds(joined)).toEqual(['north']);
    expect(all(joined)).toHaveLength(COAST.length + 4);
    const bitten = ok(combineWorldAreas('difference', cap, land(box(170, 30, -170, 60))));
    expect(kinds(bitten)).toEqual(['north']);
    const holed = ok(combineWorldAreas('difference', cap, land(box(170, 60, -170, 70))));
    expect(kinds(holed)).toEqual(['north+ordinary']);
    expect(all(holed)).toHaveLength(COAST.length + 4);
    const apart = ok(combineWorldAreas('union', cap, land(box(170, -10, -170, 10))));
    expect(kinds(apart)).toEqual(['north', 'ordinary']);
    const common = ok(combineWorldAreas('intersection', cap, land(box(170, 30, -170, 60))));
    expect(kinds(common)).toEqual(['ordinary']);
  });

  it('西へ半周以上続く境界の辺も、端まで正しくたどる', () => {
    const between = land(circlingRing(points([0, -30]), 'north'), circlingRing(points([0, 60]), 'north'));
    const cut = ok(combineWorldAreas('difference', between, land(box(-60, 30, -30, 70))));
    expect(worldAreaDeg2(cut)).toBeCloseTo(360 * 90 - 30 * 30, 9);
    expect(kinds(cut)).toEqual(['north+north']);
  });

  it('交点がちょうど半目盛りにあって周の写しごとに丸めが違っても、輪につながる', () => {
    const round = land(circlingRing(points([-150, 60], [-30, 60], [100, 60]), 'north'));
    for (let k = 0; k < 600; k += 1) {
      const west = Math.round((-179.9 + k * 0.0823457) * 1e7) / 1e7;
      const odd = (2 * ((k * 37) % 5000) + 1) / 1e7;
      const wedge = land(ordinaryRing([[west, 59], [west + odd, 61], [west + 20, 61], [west + 20, 59]].map(([lon, lat]) =>
        createCoordinate(Math.round(lon! * 1e7) / 1e7, lat!))));
      const rest = ok(combineWorldAreas('difference', round, wedge));
      const common = ok(combineWorldAreas('intersection', round, wedge));
      expect(kinds(rest)).toEqual(['north']);
      // 差と積を別々に計算しても、切り口の点は一致する。
      const inputs = new Set(sorted([...all(round), ...all(wedge)]));
      const cutsOf = (area: WorldArea) => sorted(all(area)).filter((key) => !inputs.has(key));
      expect(cutsOf(common)).toHaveLength(2);
      expect(cutsOf(rest)).toEqual(expect.arrayContaining(cutsOf(common)));
      const pieces = ok(divideWorldArea(round, { points: wedge[0]!.outer.points, closed: true }));
      const [a, b] = pieces.map((piece) => new Set(sorted(all([piece])))) as [Set<string>, Set<string>];
      expect([...a].filter((key) => b.has(key))).toHaveLength(4);
    }
  });

  it('普通の面 2 つの和が世界を一周すると、一周の輪郭と一周の穴になる', () => {
    const joined = ok(combineWorldAreas('union', land(box(-120, 10, 40, 40)), land(ordinaryRing(points(
      [40, 10], [140, 10], [-120, 10], [-120, 40], [140, 40], [40, 40],
    )))));
    expect(kinds(joined)).toEqual(['north+north']);
    expect(worldAreaDeg2(joined)).toBeCloseTo(360 * 30, 9);
    expect(sorted(all(joined))).toEqual(
      sorted(points([-120, 10], [40, 10], [140, 10], [-120, 40], [40, 40], [140, 40])),
    );
  });

  it('一周する土地を南北に切り抜くと、普通の輪郭になる', () => {
    const between = ok(combineWorldAreas('difference', land(circlingRing(points([0, 10]), 'north')), land(circlingRing(points([0, 40]), 'north'))));
    const cut = ok(combineWorldAreas('difference', between, land(box(170, 0, -170, 50))));
    expect(kinds(cut)).toEqual(['ordinary']);
    expect(worldAreaDeg2(cut)).toBeCloseTo(340 * 30, 9);
  });

  it('経度 -180 度と +180 度の両方に頂点を持つ普通の輪（B665）は、一周の輪郭になる', () => {
    const wide = land(ordinaryRing(points(
      [-180, -70], [-90, -65], [0, -70], [90, -65], [180, -70],
      [180, -90], [90, -90], [0, -90], [-90, -90], [-180, -90],
    )));
    const result = ok(normalizedWorldArea(wide));
    expect(kinds(result)).toEqual(['south']);
    expect(sorted(all(result))).toEqual(sorted(points([-180, -70], [-90, -65], [0, -70], [90, -65])));
    expect(worldAreaDeg2(result)).toBeCloseTo(worldAreaDeg2(wide), 9);
  });

  it('3 つの国が北極点で接する形を足すと一周の輪郭に、1 つを引くと極に角を持つ普通の輪郭になる', () => {
    const pole = createCoordinate(0, 90);
    const sector = (west: number, east: number): WorldArea =>
      land(ordinaryRing([...points([west, 60], [east, 60]), pole]));
    const two = ok(combineWorldAreas('union', sector(0, 120), sector(120, -120)));
    expect(kinds(two)).toEqual(['ordinary']);
    expect(sorted(all(two))).toEqual(sorted(points([0, 60], [120, 60], [-120, 60], [-120, 90], [120, 90], [0, 90])));
    expect(worldAreaDeg2(two)).toBeCloseTo(240 * 30, 9);
    const three = ok(combineWorldAreas('union', two, sector(-120, 0)));
    expect(kinds(three)).toEqual(['north']);
    expect(sorted(all(three))).toEqual(sorted(points([0, 60], [120, 60], [-120, 60])));
    const again = ok(combineWorldAreas('difference', three, sector(-120, 0)));
    expect(kinds(again)).toEqual(['ordinary']);
    expect(sorted(all(again))).toEqual(sorted(all(two)));
    expect(worldAreaDeg2(again)).toBeCloseTo(240 * 30, 9);
  });

});

describe('世界の全部と、海が普通の穴だけの形', () => {
  const north = land(circlingRing(points([0, 10]), 'north'));
  const south = land(circlingRing(points([0, 20]), 'south'));
  const equator = points([0, 0], [120, 0], [-120, 0]);
  const whole = land(WHOLE_WORLD_RING);
  const { Inside, Outside } = POINT_LOCATION;

  it('線が 1 本も残らない和は、点が 0 個の一周の外周 1 本になる', () => {
    expect(ok(combineWorldAreas('union', north, south))).toEqual(whole);
    expect(ok(combineWorldAreas('union', land(circlingRing(equator, 'north')), land(circlingRing(equator, 'south'))))).toEqual(whole);
    expect(ok(normalizedWorldArea(whole))).toEqual(whole);
    // 極の側の欄が南でも同じ土地で、結果はいつも北と書く。
    expect(ok(normalizedWorldArea(land(circlingRing([], 'south'))))).toEqual(whole);
  });

  it('海が普通の穴だけの形は、点が 0 個の外周と穴になる', () => {
    const lake = box(0, 5, 30, 40);
    const holed = ok(combineWorldAreas('difference', north, land(lake)));
    const rest = ok(combineWorldAreas('difference', south, land(lake)));
    const both = ok(combineWorldAreas('union', holed, rest));
    expect(both).toHaveLength(1);
    expect([both[0]!.outer, both[0]!.holes.length]).toEqual([WHOLE_WORLD_RING, 1]);
    expect(worldAreaDeg2(both)).toBeCloseTo(360 * 180 - 30 * 35, 9);
    // 間の国が北極側と南極側をつなぐ形（設計の例 A2）。
    const caps = [...land(circlingRing(points([-60, 40], [60, 40], [180, 40]), 'north')), ...land(circlingRing(points([-60, -40], [60, -40], [180, -40]), 'south'))];
    const joined = ok(combineWorldAreas('union', caps, land(box(-60, -40, 60, 40))));
    expect([joined.length, joined[0]!.outer, joined[0]!.holes.length]).toEqual([1, WHOLE_WORLD_RING, 1]);
    expect(worldAreaDeg2(joined)).toBeCloseTo(360 * 180 - 240 * 80, 9);
  });

  it('穴の中に島があっても、島と世界の外周を別の片にする', () => {
    const island = land(box(10, 15, 20, 25));
    const sea = ok(combineWorldAreas('difference', whole, land(box(0, 5, 30, 40))));
    const result = ok(combineWorldAreas('union', sea, island));
    expect(result.map(({ outer, holes }) => [outer.points.length, holes.length]).sort()).toEqual([[0, 1], [4, 0]]);
    expect([[15, 20], [5, 20], [180, 0], [0, 90]].map(([lon, lat]) => locateInWorldArea(createCoordinate(lon!, lat!), result)))
      .toEqual([Inside, Outside, Inside, Inside]);
    // 島の中の湖は、世界の外周でなく島の穴になる。
    const pond = ok(combineWorldAreas('difference', result, land(box(13, 18, 16, 22))));
    expect(pond.map(({ outer, holes }) => [outer.points.length, holes.length]).sort()).toEqual([[0, 1], [4, 1]]);
  });

  it('引くと、残った線が外周になり、点が 0 個の外周は残らない', () => {
    const rest = ok(combineWorldAreas('difference', whole, land(circlingRing(points([0, 40], [120, 40], [-120, 40]), 'north'))));
    expect(rest).toHaveLength(1);
    expect([kinds(rest), all(rest).length]).toEqual([['south'], 3]);
    // 極まで届く範囲を引いても、残りは世界の外周と、極に触れる穴。
    const wedge = ok(combineWorldAreas('difference', whole, land(ordinaryRing(points([0, 50], [40, 50], [40, 90], [0, 90])))));
    expect([wedge.length, wedge[0]!.outer, wedge[0]!.holes.length]).toEqual([1, WHOLE_WORLD_RING, 1]);
    expect(worldAreaDeg2(wedge)).toBeCloseTo(360 * 180 - 1600, 9);
    expect(ok(combineWorldAreas('difference', whole, whole))).toEqual([]);
    expect(ok(combineWorldAreas('intersection', whole, north))).toEqual(ok(normalizedWorldArea(north)));
  });

  it('閉じた線と一周する線で分けられ、開いた線では分かれない', () => {
    const inner = points([-20, -10], [20, -10], [20, 10], [-20, 10]);
    const closed = ok(divideWorldArea(whole, { points: inner, closed: true }));
    expect(closed.map(({ outer, holes }) => [outer.points.length, holes.length]).sort()).toEqual([[0, 1], [4, 0]]);
    expect(ok(divideWorldArea(whole, circlingRing(equator, 'north'))).flatMap((piece) => kinds([piece])).sort()).toEqual(['north', 'south']);
    expect(divideWorldArea(whole, { points: inner, closed: false })).toEqual({ ok: false, reason: WORLD_AREA_FAILURE.NotDivided });
  });
});

describe('緯度の円が、ほかの海岸に 1 点だけで接する', () => {
  /** いちばん北の頂点が北緯 60 度にある海岸。 */
  const PEAK = points([-90, 40], [0, 60], [90, 40], [179, 30]);
  const peak = land(circlingRing(PEAK, 'north'));
  const PEAK_DEG2 = worldAreaDeg2(peak);
  const CAP_DEG2 = 360 * 30;

  it('円の書き方や、接する所に円の点があるかどうかによらず、円の北を引ける', () => {
    for (const list of [points([0, 60]), points([70, 60]), points([0, 60], [120, 60], [-120, 60])]) {
      const rest = ok(combineWorldAreas('difference', peak, land(circlingRing(list, 'north'))));
      expect(kinds(rest)).toEqual(['north+north']);
      expect(worldAreaDeg2(rest)).toBeCloseTo(PEAK_DEG2 - CAP_DEG2, 9);
      const common = ok(combineWorldAreas('intersection', peak, land(circlingRing(list, 'south'))));
      expect(worldAreaDeg2(common)).toBeCloseTo(PEAK_DEG2 - CAP_DEG2, 9);
      expect(ok(combineWorldAreas('intersection', peak, land(circlingRing(list, 'north'))))).toHaveLength(1);
    }
  });

  it('接する円で分割した帯は、続けて演算しても円の穴を保つ', () => {
    const pieces = ok(divideWorldArea(peak, circlingRing(points([0, 60]), 'north')));
    expect(kinds(pieces)).toEqual(['north', 'north+north']);
    const band = pieces.filter(({ holes }) => holes.length > 0);
    const far = land(ordinaryRing(points([0, -20], [10, -20], [5, -10])));
    for (const [after, extra] of [[normalizedWorldArea(band), 0], [combineWorldAreas('union', band, far), 50]] as const) {
      expect(worldAreaDeg2(ok(after))).toBeCloseTo(PEAK_DEG2 - CAP_DEG2 + extra, 9);
      expect(locateInWorldArea(createCoordinate(100, 70), ok(after))).toBe('outside');
    }
    const joined = ok(combineWorldAreas('union', band, pieces.filter(({ holes }) => holes.length === 0)));
    expect(kinds(joined)).toEqual(['north']);
    expect(worldAreaDeg2(joined)).toBeCloseTo(PEAK_DEG2, 9);
  });
});

describe('一周する線での分割', () => {
  it('線の点の並びの始点と向きによらず、線の両側の片に分かれる', () => {
    const cap = land(circlingRing(points([81.3157733, 54.0156181], [131.1827126, 36.9784048]), 'south'));
    const line = points([62.3521914, -30], [133.6406094, 30], [-174.0305647, 30], [-76.0908693, -30], [-31.6091998, -30],
      [33.4232448, 30]);
    for (let start = 0; start < line.length; start += 1) {
      const turned = [...line.slice(start), ...line.slice(0, start)];
      for (const list of [turned, [...turned].reverse()]) {
        const pieces = ok(divideWorldArea(cap, circlingRing(list, 'north')));
        expect(kinds(pieces)).toEqual(['south', 'south+south']);
        expect(worldAreaDeg2(pieces)).toBeCloseTo(worldAreaDeg2(cap), 6);
      }
    }
  });
});

describe('一直線に並ぶ点', () => {
  it('周の写しごとに集合演算が残す点が違っても、輪につながり、元の点が全部残る', () => {
    for (const ring of [
      circlingRing(points([65.6368462, -17.9783362], [65.6368462, -14.9995865], [50.7197748, -18.4129328],
        [-2.751677, -19.9707798], [-96.2840354, -12.2074632], [164.6764054, -15.0928997]), 'south'),
      circlingRing(points([79.2682981, 51.9323853], [83.7316042, 51.6125208], [96.6082442, 68.0689362],
        [102.4696062, 50.2696551], [158.7064281, 46.2394227], [-61.0126369, 49.085904]), 'north'),
      ordinaryRing(points([162.8946004, 68.0347753], [-60.5238361, 69.8596607], [76.0577274, 71.6845461], [0, 90])),
    ]) {
      const same = ok(normalizedWorldArea(land(ring)));
      expect(sorted(all(same).filter((p) => p.lat !== 90))).toEqual(sorted(ring.points.filter((p) => p.lat !== 90)));
    }
  });

  it('半周以上の辺に足した点が残る結果にも、続けて演算できる', () => {
    const cap2 = land(circlingRing(points([83.8478242, 46.2838689], [174.653183, 55.3377973]), 'north'));
    const bay = land(ordinaryRing(points([42.1217872, 61.0939353], [29.7908691, 65.9739399], [23.8992319, 52.8695947],
      [31.9931166, 44.3060195], [41.8015631, 45.6644071])));
    const rest = ok(combineWorldAreas('difference', cap2, bay));
    expect(sorted(all(ok(normalizedWorldArea(rest))))).toEqual(sorted(all(rest)));
  });

  // 南極側の土地から、細長い入り江が経度を何周も巻いて上る。入り江の岸は、45 度ごとの頂点が一直線に並ぶ。
  const windingCoast = circlingRing(points([-42.3428861, -20.8509502], [-23.3428861, -20.8509502], [-22.3428861, -27.8509502],
    [22.6571139, -29.6009502], [67.6571139, -31.3509502], [112.6571139, -33.1009502], [157.6571139, -34.8509502],
    [-157.3428861, -36.6009502], [-112.3428861, -38.3509502], [-67.3428861, -40.1009502], [-22.3428861, -41.8509502],
    [22.6571139, -43.6009502], [22.6571139, -37.6009502], [-22.3428861, -35.8509502], [-67.3428861, -34.1009502],
    [-112.3428861, -32.3509502], [-157.3428861, -30.6009502], [157.6571139, -28.8509502], [112.6571139, -27.1009502],
    [67.6571139, -25.3509502], [22.6571139, -23.6009502], [-22.3428861, -21.8509502], [-20.8428861, -20.8509502],
    [57.6571139, -19.8509502], [147.6571139, -20.8509502], [-122.3428861, -18.8509502]), 'south');
  const cap30 = land(circlingRing(points([-49.5794334, -30]), 'north'));

  it('ほかの海岸との交点を丸めると元の頂点が辺から 1 目盛り未満外れる形でも、輪につながる', () => {
    const rest = ok(combineWorldAreas('difference', cap30, land(windingCoast)));
    const common = ok(combineWorldAreas('intersection', cap30, land(windingCoast)));
    expect(worldAreaDeg2(rest) + worldAreaDeg2(common)).toBeCloseTo(360 * 120, 4);
  });

  it('1 目盛り以内の点を戻すとき、辺の途中ならちょうど 1 目盛りでも戻し、端から 1 目盛りの点は戻さない', () => {
    // 上の差は、ちょうど乗る点だけでは輪につながらず、1 目盛り以内の元の頂点も戻してつなげる。
    // 結果には南緯 20.8509502 度を西経 42.3428861 度から 23.3428861 度まで進む辺があり、その南へ 1
    // 目盛り（1e-7 度）の頂点を 3 つ置く。真ん中の点は辺の途中にあるので戻り、両端から辺に沿って 1
    // 目盛りの点は戻らない。3 点は引かれる側の穴の頂点で、穴は引く側の土地の中にあるので、
    // 差そのものは変えない。
    const nearStart = points([-42.342886, -20.8509503], [-42.341886, -20.8519503], [-42.343886, -20.8519503]);
    const nearEnd = points([-23.3428862, -20.8509503], [-23.3438862, -20.8519503], [-23.3448862, -20.8509503]);
    const middle = points([-30, -20.8509503], [-29.999, -20.8519503], [-30.001, -20.8519503]);
    const minuend: WorldArea = [{
      outer: cap30[0]!.outer,
      holes: [ordinaryRing(nearStart), ordinaryRing(nearEnd), ordinaryRing(middle)],
    }];
    const rest = ok(combineWorldAreas('difference', minuend, land(windingCoast)));
    expect(kinds(rest)).toEqual(['north']);
    expect(all(rest)).toContain(middle[0]);
    expect(all(rest)).not.toContain(nearStart[0]);
    expect(all(rest)).not.toContain(nearEnd[0]);
  });
});

describe('一周の穴と同じ海岸線を持つ相手', () => {
  it('穴を持つ土地から、その穴と同じ輪・同じ海岸の一部を持つ隣を、引いても重ねても足しても計算できる', () => {
    const rim = points([19.4816551, 38.691772], [78.2927063, 36.4686393], [128.4184538, 39.2338758], [-178.3063318, 38.5023833],
      [-137.3750725, 36.3174089], [-60.1234567, 40.7654321]);
    const low = circlingRing(points([154.1986683, -4.4281688], [-166.3148232, -7.6076235], [-106.101607, -9.6066029],
      [-17.5597789, -9.9921324], [45.664432, -3.1288964], [121.7906009, -4.2055151]), 'north');
    const band = land(low, circlingRing(rim, 'north'));
    const north = land(circlingRing(rim, 'north'));
    const next = land(ordinaryRing([...rim.slice(0, 4), ...points([-178.3063318, 53.6303672], [100.5876616, 53.6303672],
      [19.4816551, 53.6303672])]));
    expect(ok(combineWorldAreas('intersection', band, north))).toEqual([]);
    expect(ok(combineWorldAreas('intersection', band, next))).toEqual([]);
    for (const other of [north, next]) {
      expect(worldAreaDeg2(ok(combineWorldAreas('difference', band, other)))).toBeCloseTo(worldAreaDeg2(band), 9);
      expect(worldAreaDeg2(ok(combineWorldAreas('union', band, other))))
        .toBeCloseTo(worldAreaDeg2(band) + worldAreaDeg2(other), 6);
    }
    expect(worldAreaDeg2(ok(combineWorldAreas('intersection', band, land(circlingRing(rim, 'south')))))).toBeCloseTo(worldAreaDeg2(band), 9);
  });

  it('岸が 1 目盛りしか離れていない土地どうしの差は、同じ頂点を 2 度参照する輪を返さずに断る', () => {
    const a = land(circlingRing(points([138.7649292, 72.3629308], [-63.5168876, 50.3262413]), 'north'));
    const b = land(circlingRing(points([138.7649292, 72.3629308], [-63.5168877, 50.3262414]), 'north'));
    expect(combineWorldAreas('difference', a, b)).toEqual({ ok: false, reason: 'calculation' });
  });
});

describe('世界を 1 周より長く巻く形', () => {
  /** 経度を `turns` 周進むあいだに緯度が 1 周あたり 20 度上がる、高さ 8 度の帯。 */
  const spiral = (turns: number): WorldRing => {
    const low = Array.from({ length: turns * 9 + 1 }, (_, i): Pair => [((i * 40 + 180) % 360) - 180, -30 + (i * 20) / 9 + (i % 2)]);
    return ordinaryRing(points(...low, ...low.map(([lon, lat]): Pair => [lon, lat + 8]).reverse()));
  };

  it('普通の輪の穴は、どの周にあっても残る', () => {
    const outer = spiral(2);
    for (const [lon, lat] of [[15, -26], [15, -6], [165, -16], [-25, 13]] as const) {
      const hole = box(lon - 1, lat - 1, lon + 1, lat + 1);
      expect(worldRingContainment(outer, hole)).toBe('within');
      const same = ok(normalizedWorldArea(land(outer, hole)));
      expect(kinds(same)).toEqual(['ordinary+ordinary']);
      expect(locateInWorldArea(createCoordinate(lon, lat), same)).toBe('outside');
    }
  });

  it('一周の輪の入り江が巻いていても、点の内外と、線での分割が合う', () => {
    // 海岸（北緯 10 度の辺り）から東へ 3 周巻きながら北へ上る入り江。
    const inlet = Array.from({ length: 25 }, (_, i): Pair => [((i * 45 + 180) % 360) - 180, 11 + (i * 14) / 8 + (i % 2) / 2]);
    const ring = circlingRing(points([-20, 10], [-1, 10], ...inlet.map(([lon, lat]): Pair => [lon, lat + 6]),
      ...[...inlet].reverse(), [1.5, 10], [80, 9], [170, 10], [-100, 8]), 'north');
    expect(isReadableRing(ring)).toBe(true);
    const wide = land(ring);
    for (const lon of [-157.5, -112.5, -67.5, -22.5, 22.5, 67.5, 112.5, 157.5]) {
      const east = (lon + 360) % 360;
      for (const turn of [0, 1, 2]) {
        const lat = 11.25 + ((east + turn * 360) * 14) / 360 + 3;
        expect(locateInWorldArea(createCoordinate(lon, lat), wide), `${String(lon)} ${String(turn)}`).toBe('outside');
        expect(locateInWorldArea(createCoordinate(lon, lat + 7), wide), `${String(lon)} ${String(turn)}`).toBe('inside');
      }
    }
    const pieces = ok(divideWorldArea(wide, circlingRing(points([0, 60]), 'north')));
    expect(kinds(pieces)).toEqual(['north', 'north+north']);
  });
});

describe('半周以上の海岸線に足す点', () => {
  const written = (area: WorldArea): string[] => sorted(all(area));
  const round = (...list: Pair[]): WorldArea => land(circlingRing(points(...list), 'north'));

  it('辺ごとに真ん中の 1 点だけを足す。相手の書き方と演算の種類によらず同じ点になる', () => {
    const bitten = ok(combineWorldAreas('difference', round([0, 60]), land(box(10, 50, 20, 65))));
    expect(kinds(bitten)).toEqual(['north']);
    expect(written(bitten)).toEqual(sorted(points([0, 60], [10, 60], [10, 65], [20, 65], [20, 60], [-170, 60])));
    const joined = ok(combineWorldAreas('union', land(ordinaryRing(points([20, 65], [20, 50], [10, 50], [10, 65]))), round([0, 60])));
    expect(written(joined)).toEqual(sorted(points([0, 60], [10, 60], [10, 50], [20, 50], [20, 60], [-170, 60])));
  });

  it('斜めの辺の真ん中が半目盛りでも、どの向きから数えても同じ点になる', () => {
    const near = (turned: boolean): string[] => {
      const list = points([-100, 41.0000003], [-90, 50.0000002]);
      return written(ok(combineWorldAreas('difference', land(circlingRing(turned ? [...list].reverse() : list, 'north')), land(box(-97, 40, -93, 60)))));
    };
    expect(near(false)).toHaveLength(7);
    expect(near(true)).toEqual(near(false));
  });
});

describe('2 つの一周の輪に挟まれた土地の外周', () => {
  const circle = (lat: number, side: 'north' | 'south'): WorldRing => circlingRing(points([0, lat], [120, lat], [-120, lat]), side);
  const kindOfOnly = (area: WorldArea): string => area
    .map(({ outer, holes }) => [outer, ...holes].flatMap((r) => (r.kind === 'circling' ? [r.poleSide] : [])).join('+'))
    .filter((kind) => kind !== '').join();
  it.each([
    ['北', 60, 70, 80, 'north+north'], ['南', -85, -80, -70, 'south+south'],
    ['赤道をまたぎ、北へ広い', -30, -10, 20, 'north+north'], ['赤道をまたぎ、南へ広い', -30, -20, 10, 'south+south'],
  ] as const)('引き継ぐ外周が無い新しい片は、近い極の側を土地とする輪を外周にする。普通の穴が縁に接しても同じ（%s）', (_, coast, south, north, expected) => {
    // 東西の端が重なる閉じた線で囲んだ帯状の土地。
    const strip = land(ordinaryRing(points([-180, south], [-60, south], [60, south], [180, south], [180, north], [60, north], [-60, north], [-180, north])));
    const middle = (south + north) / 2;
    for (const hole of [
      box(-70, middle - 1, 70, middle + 1), box(-70, south, 70, middle), box(-70, middle, 70, north),
      box(-70, south - 2, 70, middle), box(-70, middle, 70, north + 2),
    ]) {
      expect(kindOfOnly(ok(combineWorldAreas('intersection', land(circle(coast, 'north'), hole), strip)))).toBe(expected);
      const [west, east] = [box(-180, south, 0, north), box(0, south, 180, north)].map((r) => land(ordinaryRing(r.points.flatMap((p, i) => {
        const q = r.points[(i + 1) % 4]!;
        return Math.abs(p.lon - q.lon) < 1 ? [p] : [p, createCoordinate((p.lon + q.lon) / 2, p.lat)];
      }))));
      const cut = [west!, east!].map((half) => ok(combineWorldAreas('difference', half, land(hole))));
      expect(kindOfOnly(ok(combineWorldAreas('union', cut[0]!, cut[1]!)))).toBe(expected);
    }
  });

  const [low, high] = [points([0, -30], [120, -30], [-120, -30]), points([0, 20], [120, 20], [-120, 20])];
  const bite = land(box(100, -40, 140, -20));

  it('元の外周の輪を引き継ぐほうを外周にする。赤道に近いかどうかによらない', () => {
    for (const [outer, hole] of [
      [circlingRing(low, 'north'), circlingRing(high, 'north')],
      [circlingRing(high, 'south'), circlingRing(low, 'south')],
    ] as const) {
      expect(ok(normalizedWorldArea(land(outer, hole)))[0]!.outer).toMatchObject({ poleSide: outer.poleSide });
      const cut = ok(combineWorldAreas('difference', land(outer, hole), bite));
      expect(cut[0]!.outer).toMatchObject({ poleSide: outer.poleSide });
      const pieces = ok(divideWorldArea(land(outer, hole), circlingRing(points([5, 0]), 'north')));
      expect(pieces.some((piece) => sorted(piece.outer.points).join() === sorted(outer.points).join())).toBe(true);
    }
    // 引く側の外周は引き継ぎに数えない。
    const rest = ok(combineWorldAreas('difference', land(circlingRing(low, 'north')), land(circlingRing(high, 'north'))));
    expect(sorted(rest[0]!.outer.points)).toEqual(sorted(low));
  });

  it('外周と穴がどちらも一周の輪の土地へ、穴に接する土地を足しても、外周は変わらない', () => {
    const notched = points([-180, -80], [-60, -80], [-60, -70], [30, -70], [30, -80], [60, -80]);
    const sum = ok(combineWorldAreas('union',
      land(circlingRing(points([-180, -40]), 'south'), circlingRing(notched, 'south')), land(box(-60, -80, 30, -70))));
    expect(sum).toHaveLength(1);
    expect(sum[0]!.outer).toMatchObject({ poleSide: 'south' });
    expect(sorted(sum[0]!.outer.points)).toEqual(sorted(points([-180, -40])));
  });

  it('外周の点が 1 つも残らなくても、穴の点を引き継ぐほうは穴のまま', () => {
    const area = land(circlingRing(points([0, -30]), 'north'), circlingRing(points([0, 20]), 'north'));
    const cut = ok(combineWorldAreas('difference', area, land(box(-10, -40, 10, -20))));
    expect(cut[0]!.outer).toMatchObject({ poleSide: 'north' });
  });

  it('決まらないときは、赤道に近いほうを外周にする', () => {
    const between = ok(combineWorldAreas('intersection', land(circlingRing(low, 'north')), land(circlingRing(high, 'south'))));
    expect(sorted(between[0]!.outer.points)).toEqual(sorted(high));
  });

  it('赤道からの距離も同じときは、南側の輪を外周にする', () => {
    const south = points([0, -25], [120, -25], [-120, -25]);
    const north = points([0, 25], [120, 25], [-120, 25]);
    const between = ok(combineWorldAreas(
      'intersection',
      land(circlingRing(south, 'north')),
      land(circlingRing(north, 'south')),
    ));
    expect(sorted(between[0]!.outer.points)).toEqual(sorted(south));
    expect(sorted(between[0]!.holes[0]!.points)).toEqual(sorted(north));
  });
});

describe('極に触れる角', () => {
  it('極まで届く辺は、極の線の上の点の経度によらず、最後の点からまっすぐ極へ向かう', () => {
    const upTo = (...poles: number[]): WorldArea =>
      land(ordinaryRing(points([0, 60], [40, 60], ...poles.map((lon): Pair => [lon, 90]))));
    for (const area of [upTo(10), upTo(170), upTo(-140), upTo(60, -20), upTo(40, 0), upTo(40, 160, -80, 0)]) {
      expect(worldAreaDeg2(area)).toBeCloseTo(40 * 30, 9);
      expect(cycle(all(ok(normalizedWorldArea(area))))).toBe(cycle(points([0, 60], [40, 60], [40, 90], [0, 90])));
    }
  });

  it('極に触れる角は、演算の後に、両隣の経線の上の 2 点になる', () => {
    const slanted = land(ordinaryRing(points([0, 60], [120, 60], [100, 90], [20, 90])));
    expect(worldAreaDeg2(slanted)).toBeCloseTo(120 * 30, 9);
    const holed = ok(combineWorldAreas('difference', slanted, land(box(40, 50, 50, 55))));
    expect(cycle(all(holed))).toBe(cycle(points([0, 60], [120, 60], [120, 90], [0, 90])));
    const upright = land(ordinaryRing(points([100, 90], [150, 90], [150, 40], [0, 40])));
    const common = ok(combineWorldAreas('intersection', slanted, upright));
    expect(cycle(all(common))).toBe(cycle(points([0, 60], [120, 60], [120, 90], [0, 90])));
    const wide = land(ordinaryRing(points([0, 60], [100, 60], [-160, 60], [-60, 60], [-60, 90], [0, 90])));
    expect(worldAreaDeg2(wide)).toBeCloseTo(300 * 30, 9);
    expect(worldAreaDeg2(ok(normalizedWorldArea(wide)))).toBeCloseTo(300 * 30, 9);
  });

  it('両方の極に触れる形は、幅が半周以上でも、極の線を進む向きの側を土地とする', () => {
    const between = (west: number, east: number): WorldArea =>
      land(ordinaryRing(points([west, -90], [east, 0], [0, 90], [west, 0])));
    const sum = (...parts: WorldArea[]): WorldArea => parts.reduce((a, b) => ok(combineWorldAreas('union', a, b)));
    for (const [area, width] of [
      [sum(between(0, 90), between(90, 170)), 170],
      [sum(between(0, 90), between(90, 180)), 180],
      [sum(between(0, 100), between(100, -100)), 260],
    ] as const) {
      expect(kinds(area)).toEqual(['ordinary']);
      expect(worldAreaDeg2(area)).toBeCloseTo(width * 180, 9);
      const north = ok(combineWorldAreas('intersection', area, land(circlingRing(points([0, 40], [120, 40], [-120, 40]), 'north'))));
      expect(worldAreaDeg2(north)).toBeCloseTo(width * 50, 9);
    }
  });

  it('両方の極に触れる輪は、記録された極の点を順に短いほうでつないだ向きに読む。それで閉じなければ、両隣を短いほうでつなぐ', () => {
    const faces = (north: Pair[], south: Pair[]): WorldArea =>
      land(ordinaryRing(points([100, 0], ...north, [-100, 0], ...south)));
    // 国境は経度 100 度と -100 度。極の点が経度 0 度の側にあれば幅 200 度、180 度の側にあれば幅 160 度。
    expect(worldAreaDeg2(faces([[10, 90]], [[-20, -90]]))).toBeCloseTo(200 * 180, 9);
    expect(worldAreaDeg2(faces([[170, 90]], [[-170, -90]]))).toBeCloseTo(160 * 180, 9);
    // 北と南で側が違い、輪が閉じない。
    expect(worldAreaDeg2(faces([[10, 90]], [[-170, -90]]))).toBeCloseTo(160 * 180, 9);
    // 北極での幅は 120 度、南極での幅は 240 度。どちらのつなぎ方でも閉じない。
    const uneven = land(ordinaryRing(points([0, 90], [0, 10], [-60, -10], [0, -90], [180, -10], [120, 10])));
    expect(normalizedWorldArea(uneven)).toEqual({ ok: false, reason: WORLD_AREA_FAILURE.Unreadable });
  });

  it('同じ極に 2 度触れる輪は、極まで届く湾を除いた土地になる', () => {
    const bay = land(ordinaryRing(points([0, 50], [100, 50], [100, 90], [60, 90], [60, 70], [40, 70], [40, 90], [0, 90])));
    expect(worldAreaDeg2(bay)).toBeCloseTo(100 * 40 - 20 * 20, 9);
    expect(worldAreaDeg2(ok(normalizedWorldArea(bay)))).toBeCloseTo(100 * 40 - 20 * 20, 9);
    expect(locateInWorldArea(createCoordinate(50, 80), bay)).toBe(POINT_LOCATION.Outside);
  });

  it('種類は記録した値で決まる。短いほうでつなぐと一周と読める普通の輪も、普通のまま', () => {
    const wide = points([0, 60], [120, 60], [-120, 60], [0, 90]);
    expect(ringCirclesWorld(wide)).toBe(true);
    expect(kinds(ok(normalizedWorldArea(land(ordinaryRing(wide)))))).toEqual(['ordinary']);
  });
});

describe('読めない輪と線', () => {
  it('向きや種類の決まらない輪と線は、例外でなく理由を返す', () => {
    const refused = { ok: false, reason: WORLD_AREA_FAILURE.Unreadable };
    const unreadable = [
      circlingRing(points([0, 10], [0, 20]), 'north'),
      circlingRing(points([0, 10], [180, 20], [-90, 10]), 'north'),
      circlingRing(points([0, 10], [10, 10], [10, 20]), 'north'),
      ordinaryRing(points([0, 10], [180, 20], [90, 30])),
      ordinaryRing(points([0, 10], [120, 10], [-120, 10])),
      ordinaryRing(points([0, -90], [0, 90], [90, 0])),
    ];
    for (const ring of unreadable) {
      expect(combineWorldAreas('union', cap, land(ring))).toEqual(refused);
      expect(divideWorldArea(land(ring), { points: points([0, 0], [10, 10]), closed: false })).toEqual(refused);
    }
    expect(divideWorldArea(cap, { points: points([0, 20], [180, 80]), closed: false })).toEqual(refused);
    expect(divideWorldArea(cap, { points: points([0, -90], [0, 90]), closed: false })).toEqual(refused);
  });
});

describe('頂点の番号', () => {
  const vertexSeed = (area: WorldArea) => {
    const bodies = all(area).map((coordinate, i) => createVertex(asVertexId(`old-${String(i)}`), coordinate));
    const byKey = new Map(bodies.map((body) => [vertexCoordKey(body.coordinate), [body]]));
    return { bodies, seed: seedFromGroups(byKey, REUSE_ALWAYS) };
  };

  it('元の点は元の番号、新しい点は新しい番号になり、分けた片は切り口と極の番号を共有する', () => {
    const { bodies, seed } = vertexSeed(cap);
    const pieces = ok(divideWorldArea(cap, { points: points([0, 20], [30, 90], [100, 20]), closed: false }));
    const pool = createVertexPool();
    let next = 0;
    const idsOf = pieces.map(({ outer }) =>
      pieceVertexIds(outer.points, () => asVertexId(`new-${String((next += 1))}`), pool, seed, new Map()));
    const old = new Set(bodies.map(({ id }) => id));
    expect(new Set(idsOf.flat().filter((id) => old.has(id)))).toEqual(old);
    expect(pool.vertices.filter(({ id }) => old.has(id)).every((body) => bodies.includes(body))).toBe(true);
    // 両方の片が引く新しい番号は、海岸線との交点 2 つと、その経線の上の極の 2 つ。
    const fresh = idsOf.map((ids) => ids.filter((id) => !old.has(id)));
    expect(fresh[0]!.filter((id) => fresh[1]!.includes(id))).toHaveLength(4);
  });

  it('1 点の輪郭も、元の番号を保つ', () => {
    const { bodies, seed } = vertexSeed(land(circlingRing(points([33, 60]), 'north')));
    const same = ok(normalizedWorldArea(land(circlingRing(points([33, 60]), 'north'))));
    const refuse = () => { throw new Error('no new vertex'); };
    expect(pieceVertexIds(same[0]!.outer.points, refuse, createVertexPool(), seed, new Map())).toEqual([bodies[0]!.id]);
  });
});

describe('4. 分割', () => {
  const line = (...list: Pair[]) => ({ points: points(...list), closed: false });

  it('海岸から極を通って海岸へ抜ける線は、極に角を持つ普通の輪郭 2 つにし、足すと同じ土地の一周の輪郭になる', () => {
    const pieces = ok(divideWorldArea(cap, line([0, 20], [0, 90], [100, 20])));
    expect(kinds(pieces)).toEqual(['ordinary', 'ordinary']);
    expect(pieces.reduce((sum, piece) => sum + worldAreaDeg2([piece]), 0)).toBeCloseTo(worldAreaDeg2(cap), 4);
    const [a, b] = pieces.map((piece) => new Set(sorted(all([piece])))) as [Set<string>, Set<string>];
    expect([...a].filter((key) => b.has(key))).toHaveLength(4);
    const joined = ok(combineWorldAreas('union', [pieces[0]!], [pieces[1]!]));
    expect(kinds(joined)).toEqual(['north']);
    expect(worldAreaDeg2(joined)).toBeCloseTo(worldAreaDeg2(cap), 4);
  });

  it('海岸の一部を切り取る線は、普通の輪郭と一周の輪郭にする。東西の端をまたいでもよい', () => {
    const pieces = ok(divideWorldArea(cap, line([170, 20], [175, 60], [-175, 60], [-170, 20])));
    expect(kinds(pieces)).toEqual(['north', 'ordinary']);
    for (const point of COAST) expect(all(pieces)).toContain(point);
  });

  it('世界を一周する線は、一周の輪郭と、一周の穴を持つ一周の輪郭にする', () => {
    const pieces = ok(divideWorldArea(cap, circlingRing(points([10, 70], [130, 65], [-110, 70]), 'north')));
    expect(kinds(pieces)).toEqual(['north', 'north+north']);
    expect(sorted(all(pieces))).toEqual(sorted([...COAST, ...points([10, 70], [130, 65], [-110, 70]), ...points([10, 70], [130, 65], [-110, 70])]));
  });

  it('閉じた線は、普通の輪郭と、普通の穴を持つ一周の輪郭にする', () => {
    const pieces = ok(divideWorldArea(cap, { points: points([170, 60], [-170, 60], [180, 70]), closed: true }));
    expect(kinds(pieces)).toEqual(['north+ordinary', 'ordinary']);
  });

  it('分けない線は、分けないと答える', () => {
    const notDivided = { ok: false, reason: WORLD_AREA_FAILURE.NotDivided };
    expect(divideWorldArea(cap, line([0, 20], [0, 70]))).toEqual(notDivided);
    expect(divideWorldArea(cap, line([0, 20], [0, 90]))).toEqual(notDivided);
    expect(divideWorldArea(cap, line([0, 20], [50, 20]))).toEqual(notDivided);
    // 2 つの一周の輪に挟まれた土地は、1 本の線で切り開いても 1 つのまま。2 本なら 2 つになる。
    const between = land(circlingRing(points([0, 10]), 'north'), circlingRing(points([0, 40]), 'north'));
    expect(divideWorldArea(between, line([5, 0], [5, 50]))).toEqual(notDivided);
    const two = ok(divideWorldArea(between, line([5, 0], [5, 50], [95, 50], [95, 0])));
    expect(kinds(two)).toEqual(['ordinary', 'ordinary']);
    expect(two.map((piece) => Math.round(worldAreaDeg2([piece]))).sort((p, q) => p - q)).toEqual([2700, 8100]);
  });

  it('穴を通る線は、穴の両側で切れる', () => {
    const holed = land(circlingRing(COAST, 'north'), box(-10, 60, 10, 70));
    const pieces = ok(divideWorldArea(holed, line([0, 20], [0, 90], [100, 20])));
    expect(kinds(pieces)).toEqual(['ordinary', 'ordinary']);
    expect(pieces.reduce((sum, piece) => sum + worldAreaDeg2([piece]), 0)).toBeCloseTo(worldAreaDeg2(holed), 4);
  });
});

describe('内側と外側に分ける', () => {
  // 範囲の辺が斜めの海岸線と浅い角度で交わる。交点は、度のままの計算と格子の整数による計算で 2 目盛り食い
  // 違い、度のままの計算では差の計算だけを拒否する。
  const band = land(
    circlingRing(points([155.108467, -69.236538], [86.008113, -61.358471], [0, -61], [-90, -64], [-180, -70]), 'south'),
    circlingRing(points([-180, -84], [-90, -84], [0, -84], [90, -84]), 'south'),
  );
  const loop = land(ordinaryRing(points([110.8521726, -64.1909191], [125.4160525, -65.8513336], [139.9799324, -67.5117476], [125.4161, -66.9782764])));

  it('片方だけを組み直さず、2 つの片が同じ切り口を同じ座標で持つ', () => {
    const [inside, outside] = cutWorldArea(band, loop).map(ok);
    const original = new Set(sorted([...all(band), ...all(loop)]));
    const cuts = (area: WorldArea): string[] => sorted(all(area)).filter((key) => !original.has(key));
    expect(cuts(inside!)).toHaveLength(2);
    expect(cuts(outside!)).toEqual(cuts(inside!));
    expect(worldAreaDeg2(inside!) + worldAreaDeg2(outside!)).toBeCloseTo(worldAreaDeg2(band), 5);
  });

  it('どちらも断られない形では、共通部分と差をそのまま返す', () => {
    const other = land(box(-20, 30, 20, 80));
    expect(cutWorldArea(cap, other)).toEqual([combineWorldAreas('intersection', cap, other), combineWorldAreas('difference', cap, other)]);
  });

  it('読めない輪は、両方とも断る', () => {
    const unreadable = land(ordinaryRing(points([0, 0], [180, 0], [90, 10])));
    expect(cutWorldArea(cap, unreadable)).toEqual([
      { ok: false, reason: WORLD_AREA_FAILURE.Unreadable }, { ok: false, reason: WORLD_AREA_FAILURE.Unreadable },
    ]);
  });
});

describe('ちょうど 180 度離れた 2 点の輪', () => {
  // 東回りでも西回りでも同じ 2 本の線分なので、2 点の並びと、経度 180 度の表記によらず同じ結果になる。
  const writings: readonly (readonly Pair[])[] = [
    [[0, 50], [180, 70]], [[180, 70], [0, 50]], [[0, 50], [-180, 70]], [[-180, 70], [0, 50]],
  ];
  const probes: readonly Pair[] = [[90, 59.9], [90, 60.1], [-90, 59.9], [-90, 60.1], [0, 51], [180, 69], [180, 71], [45, 55]];
  const summary = (area: WorldArea): unknown => ({
    kinds: kinds(area),
    points: sorted(all(area)),
    area: worldAreaDeg2(area).toFixed(6),
    at: probes.map(([lon, lat]) => locateInWorldArea(createCoordinate(lon, lat), area)),
  });

  it.each(['north', 'south'] as const)('和・差・積・分割・内外・面積が、並びと表記によらず同じになる（%s が土地）', (side) => {
    const others = [box(30, 40, 80, 75), box(170, 60, -170, 80), circlingRing(points([20, 60]), side)];
    const lines = [{ points: points([90, 40], [90, 80], [170, 80], [-90, 80], [-90, 40], [170, 40]), closed: true }, circlingRing(points([0, 60]), 'north')];
    const results = writings.map((writing) => {
      const area = land(circlingRing(points(...writing), side));
      return [
        summary(area),
        ...others.flatMap((other) => (['union', 'difference', 'intersection'] as const).flatMap((op) => [
          summary(ok(combineWorldAreas(op, area, land(other)))),
          ...(op === 'difference' ? [summary(ok(combineWorldAreas(op, land(other), area)))] : []),
        ])),
        ...lines.map((line) => summary(ok(divideWorldArea(area, line)))),
      ];
    });
    for (const result of results.slice(1)) expect(result).toEqual(results[0]);
    expect(results[0]![0]).toMatchObject({
      area: (360 * (side === 'north' ? 30 : 150)).toFixed(6),
      at: side === 'north'
        ? ['outside', 'inside', 'outside', 'inside', 'inside', 'outside', 'inside', 'boundary']
        : ['inside', 'outside', 'inside', 'outside', 'outside', 'inside', 'outside', 'boundary'],
    });
  });
});

describe('面の計算を区切って進める', () => {
  it.each(['union', 'difference', 'intersection'] as const)('%s は、展開・集合演算・縁の取り出しの後で区切り、答えは変わらない', (op) => {
    const other = land(box(0, 30, 50, 60));
    const steps = combineWorldAreasSteps(op, cap, other);
    let pauses = 0;
    let step = steps.next();
    for (; step.done !== true; step = steps.next()) pauses += 1;
    expect(pauses).toBe(3);
    expect(step.value).toEqual(combineWorldAreas(op, cap, other));
  });
});
