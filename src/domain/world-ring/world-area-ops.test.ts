// 世界を一周する輪郭を含む面の、和・差・積と分割の、手で答えの分かる形。
import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { ringCirclesWorld } from '../geo/long-edge';
import { vertexCoordKey } from '../vertex-weld';
import {
  combineWorldAreas,
  divideWorldArea,
  normalizedWorldArea,
  WORLD_AREA_FAILURE,
  type WorldAreaResult,
} from './world-area-ops';
import { circlingRing, ordinaryRing, worldAreaDeg2, type WorldArea, type WorldRing } from './world-ring';

type Pair = readonly [number, number];
const points = (...list: Pair[]): WorldCoordinate[] => list.map(([lon, lat]) => createCoordinate(lon, lat));
const land = (outer: WorldRing, ...holes: WorldRing[]): WorldArea => [{ outer, holes }];
const box = (west: number, south: number, east: number, north: number): WorldRing =>
  ordinaryRing(points([west, south], [east, south], [east, north], [west, north]));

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
    expect(all(two)).toContain(pole);
    expect(worldAreaDeg2(two)).toBeCloseTo(240 * 30, 9);
    const three = ok(combineWorldAreas('union', two, sector(-120, 0)));
    expect(kinds(three)).toEqual(['north']);
    expect(sorted(all(three))).toEqual(sorted(points([0, 60], [120, 60], [-120, 60])));
    const again = ok(combineWorldAreas('difference', three, sector(-120, 0)));
    expect(kinds(again)).toEqual(['ordinary']);
    expect(all(again).filter((p) => p.lat === 90)).toHaveLength(1);
    expect(worldAreaDeg2(again)).toBeCloseTo(240 * 30, 9);
  });

  it('土地を外から囲む輪郭が残らない結果は、書けないと答える', () => {
    const north = land(circlingRing(points([0, 10]), 'north'));
    const south = land(circlingRing(points([0, 20]), 'south'));
    expect(combineWorldAreas('union', north, south)).toEqual({ ok: false, reason: WORLD_AREA_FAILURE.NoOuterRing });
    const holed = ok(combineWorldAreas('difference', north, land(box(0, 5, 30, 40))));
    const far = ok(combineWorldAreas('difference', south, land(box(0, 5, 30, 40))));
    expect(combineWorldAreas('union', holed, far)).toEqual({ ok: false, reason: WORLD_AREA_FAILURE.NoOuterRing });
  });
});

describe('結果の書き方が決まっていない形の、いまの答え', () => {
  const written = (area: WorldArea): string => all(area).map((p) => `${String(p.lon)},${String(p.lat)}`).join(' ');

  it('1 点の輪郭を削ると、半周以上の海岸線に点が 3 つ増える', () => {
    const bitten = ok(combineWorldAreas('difference', land(circlingRing(points([0, 60]), 'north')), land(box(10, 50, 20, 65))));
    expect(kinds(bitten)).toEqual(['north']);
    expect(written(bitten)).toBe('10,60 10,65 20,65 20,60 105,60 -170,60 -85,60 0,60');
  });

  it('外周を南側の輪にしていた組は、演算を通すと、赤道に近いほうを外周にする組へ変わる', () => {
    const area = land(circlingRing(points([0, -30]), 'north'), circlingRing(points([0, 20]), 'north'));
    const result = ok(normalizedWorldArea(area));
    expect(result[0]!.outer).toMatchObject({ poleSide: 'south', points: points([0, 20]) });
    const chosen = ok(normalizedWorldArea(area, () => 'north'));
    expect(chosen[0]!.outer).toMatchObject({ poleSide: 'north', points: points([0, -30]) });
  });

  it('経線でない辺で極へ入る普通の輪は、極の線の上の点と辺を残す', () => {
    const slanted = land(ordinaryRing(points([0, 60], [120, 60], [100, 90], [20, 90])));
    const result = ok(combineWorldAreas('difference', slanted, land(box(40, 50, 50, 55))));
    expect(written(result)).toBe('100,90 20,90 0,60 120,60');
  });

  it('極の線の上の 1 点へ斜めの辺で入る形と、両方の極に角を持つ半周以上の形は、書けないと答える', () => {
    const poleCorner = { ok: false, reason: WORLD_AREA_FAILURE.PoleCorner };
    const slanted = land(ordinaryRing(points([0, 60], [120, 60], [100, 90], [20, 90])));
    const upright = land(ordinaryRing(points([100, 90], [150, 90], [150, 40], [0, 40])));
    expect(combineWorldAreas('intersection', slanted, upright)).toEqual(poleCorner);
    const between = (west: number, east: number): WorldArea =>
      land(ordinaryRing(points([west, -90], [east, 0], [0, 90], [west, 0])));
    expect(combineWorldAreas('union', between(0, 90), between(90, 180))).toEqual(poleCorner);
    expect(kinds(ok(combineWorldAreas('union', between(0, 90), between(90, 170))))).toEqual(['ordinary']);
  });

  it('半周以上の幅で極に角を持つ普通の輪は、短いほうでつなぐと一周の輪と同じ読みになる', () => {
    const wide = points([0, 60], [120, 60], [-120, 60], [0, 90]);
    expect(ringCirclesWorld(wide)).toBe(true);
    expect(kinds(ok(normalizedWorldArea(land(ordinaryRing(wide)))))).toEqual(['ordinary']);
  });
});

describe('4. 分割', () => {
  const line = (...list: Pair[]) => ({ points: points(...list), closed: false });

  it('海岸から極を通って海岸へ抜ける線は、極に角を持つ普通の輪郭 2 つにし、足すと同じ土地の一周の輪郭になる', () => {
    const pieces = ok(divideWorldArea(cap, line([0, 20], [0, 90], [100, 20])));
    expect(kinds(pieces)).toEqual(['ordinary', 'ordinary']);
    expect(pieces.reduce((sum, piece) => sum + worldAreaDeg2([piece]), 0)).toBeCloseTo(worldAreaDeg2(cap), 4);
    const [a, b] = pieces.map((piece) => new Set(sorted(all([piece])))) as [Set<string>, Set<string>];
    expect([...a].filter((key) => b.has(key))).toHaveLength(3);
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
