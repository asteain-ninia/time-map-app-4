// 世界を一周する輪郭について、手計算で答えが分かる形の内外・面積・包含・重なり・塗りの形。
import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createGeoParams, deriveBody } from '../geo/geo-params';
import { locatePointInMultiPolygon, POINT_LOCATION } from '../geometry/predicates';
import { RING_CONTAINMENT } from '../geometry/ring-relation';
import { box, land, points } from './fixtures';
import { POLE_CORNER_PROBLEM, poleCornerProblem } from './pole-corner';
import {
  circlingCourse,
  circlingRing,
  locateInWorldArea,
  ordinaryRing,
  worldAreaDeg2,
  exactCellAreaX2,
  worldAreaKm2,
  worldAreaLatRange,
  circlingLabelPoint,
  developedArea,
  worldPieceOutline,
  worldRingContainment,
  worldRingsOverlap,
  WHOLE_WORLD_RING,
  type WorldArea,
  type WorldRing,
} from './world-ring';

const at = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);
const { Inside, Outside, Boundary } = POINT_LOCATION;

/** 途中で経度が戻る入り江のある海岸線（北が土地）。経度 30〜60 度で、緯度 50〜55 度の海が東へ入り込む。 */
const BAY = points([-150, 40], [-50, 45], [60, 40], [60, 50], [20, 50], [20, 55], [70, 55], [150, 40]);

describe('面の緯度の範囲', () => {
  it('一周の外周は土地の側の極まで、普通の外周は頂点までを範囲にする', () => {
    const lake = ordinaryRing(points([0, 60], [10, 60], [5, 70]));
    expect(worldAreaLatRange(land(circlingRing(BAY, 'north'), lake))).toEqual({ south: 40, north: 90 });
    expect(worldAreaLatRange(land(circlingRing(BAY, 'south')))).toEqual({ south: -90, north: 55 });
    expect(worldAreaLatRange(land(lake))).toEqual({ south: 60, north: 70 });
  });

  it('世界の全部は、北極から南極までを範囲にする', () => {
    expect(worldAreaLatRange(land(WHOLE_WORLD_RING))).toEqual({ south: -90, north: 90 });
    expect(worldAreaLatRange(land(WHOLE_WORLD_RING, ordinaryRing(points([0, 60], [10, 60], [5, 70]))))).toEqual({ south: -90, north: 90 });
  });

  it('読めない輪があれば答えない', () => {
    expect(worldAreaLatRange(land(circlingRing(points([0, 60], [0, 70]), 'north')))).toBeUndefined();
  });
});

describe('世界の全部（点が 0 個の一周の外周）', () => {
  const lake = ordinaryRing(points([-30, -10], [30, -10], [30, 10], [-30, 10]));
  /** 日付変更線をまたぐ海。 */
  const far = ordinaryRing(points([170, 40], [-170, 40], [-170, 60], [170, 60]));

  it('極・経度 180 度・どこも土地の中で、穴だけが外になる', () => {
    const spots = points([0, 90], [70, -90], [180, 0], [-180, 50], [0, 0], [123, -45]);
    expect(spots.map((p) => locateInWorldArea(p, land(WHOLE_WORLD_RING)))).toEqual(spots.map(() => Inside));
    expect(spots.map((p) => locateInWorldArea(p, land(WHOLE_WORLD_RING, lake, far)))).toEqual(
      [Inside, Inside, Inside, Outside, Outside, Inside]);
    expect(locateInWorldArea(at(30, 0), land(WHOLE_WORLD_RING, lake))).toBe(Boundary);
  });

  it('面積は世界の全部で、穴の分だけ減る', () => {
    expect(worldAreaDeg2(land(WHOLE_WORLD_RING))).toBeCloseTo(360 * 180, 9);
    expect(worldAreaDeg2(land(WHOLE_WORLD_RING, lake, far))).toBeCloseTo(360 * 180 - 1200 - 400, 9);
    const planet = createGeoParams(40075, 1 / 298.257);
    const half = worldAreaKm2(land(circlingRing(points([0, 0]), 'north')), planet);
    expect(worldAreaKm2(land(WHOLE_WORLD_RING), planet) / half).toBeCloseTo(2, 9);
  });

  it('どの輪も収め、どの輪にも収まらない', () => {
    const rings = [lake, far, circlingRing(points([0, 60]), 'north'), circlingRing(points([0, 60]), 'south'), circlingRing(BAY, 'north')];
    for (const ring of rings) {
      expect(worldRingContainment(WHOLE_WORLD_RING, ring)).toBe('within');
      expect(worldRingContainment(ring, WHOLE_WORLD_RING)).toBe('outside');
      expect([worldRingsOverlap(WHOLE_WORLD_RING, ring), worldRingsOverlap(ring, WHOLE_WORLD_RING)]).toEqual([true, true]);
    }
  });

  it('名前は経度 0 度・赤道に置き、穴があれば、穴の縁を避けた土地の中に置く', () => {
    expect(circlingLabelPoint({ outer: WHOLE_WORLD_RING, holes: [] })).toEqual(at(0, 0));
    const label = circlingLabelPoint({ outer: WHOLE_WORLD_RING, holes: [lake] });
    expect([label, locateInWorldArea(label, land(WHOLE_WORLD_RING, lake))]).toEqual([at(40, 0), Inside]);
  });
});

describe('一周の輪郭の道のり', () => {
  it('1 点は緯度の円、2 点は短いほうで進んだ向きのまま戻る。極にいちばん近い点から始まる', () => {
    expect(circlingCourse(circlingRing(points([30, 60]), 'north'))).toEqual(points([30, 60], [390, 60]));
    expect(circlingCourse(circlingRing(points([170, 60], [-100, 70]), 'north'))).toEqual(
      points([-100, 70], [170, 60], [260, 70]),
    );
    expect(circlingCourse(circlingRing(points([170, 60], [-100, 70]), 'south'))![0]).toEqual(at(170, 60));
  });

  it('一周しない形・どちら回りか決まらない形・極に頂点を持つ形は読まない', () => {
    expect(circlingCourse(circlingRing(points([0, 0], [10, 0], [10, 10]), 'north'))).toBeUndefined();
    expect(circlingCourse(circlingRing(points([0, 10], [0, 20]), 'north'))).toBeUndefined();
    expect(circlingCourse(circlingRing(points([0, 10], [180, 20], [-90, 10]), 'north'))).toBeUndefined();
    expect(circlingCourse(circlingRing(points([0, 60], [120, 90], [-120, 60]), 'north'))).toBeUndefined();
  });

  it('ちょうど 180 度離れた 2 点は、緯度が違っても東回りに 1 周する', () => {
    expect(circlingCourse(circlingRing(points([0, 60], [180, 60]), 'north'))).toEqual(
      points([0, 60], [180, 60], [360, 60]),
    );
    expect(circlingCourse(circlingRing(points([0, 10], [180, 20]), 'north'))).toEqual(
      points([-180, 20], [0, 10], [180, 20]),
    );
    expect(circlingCourse(circlingRing(points([-180, 20], [0, 10]), 'south'))).toEqual(
      points([0, 10], [180, 20], [360, 10]),
    );
  });
});

describe('1. 点の内外', () => {
  it('緯度の円は、どの経度でも極の側が土地', () => {
    const north = land(circlingRing(points([30, 60]), 'north'));
    const south = land(circlingRing(points([30, 60]), 'south'));
    for (const lon of [-180, -179.9999999, 0, 30, 179.9999999, 180, 390]) {
      expect(locateInWorldArea(at(lon, 60.0000001), north)).toBe(Inside);
      expect(locateInWorldArea(at(lon, 59.9999999), north)).toBe(Outside);
      expect(locateInWorldArea(at(lon, 60), north)).toBe(Boundary);
      expect(locateInWorldArea(at(lon, 59.9999999), south)).toBe(Inside);
    }
    expect(locateInWorldArea(at(0, 90), north)).toBe(Inside);
    expect(locateInWorldArea(at(0, -90), north)).toBe(Outside);
    expect(locateInWorldArea(at(0, -90), south)).toBe(Inside);
  });

  it('経度が戻る入り江の中は海、その北と南は土地', () => {
    const area = land(circlingRing(BAY, 'north'));
    expect(locateInWorldArea(at(40, 47), area)).toBe(Inside);
    expect(locateInWorldArea(at(40, 52), area)).toBe(Outside);
    expect(locateInWorldArea(at(40, 56), area)).toBe(Inside);
    expect(locateInWorldArea(at(65, 52), area)).toBe(Outside);
  });

  it('一周の穴・普通の穴・極の角', () => {
    const ringLand = land(circlingRing(points([0, 10]), 'north'), circlingRing(points([50, 40]), 'north'),
      ordinaryRing(points([170, 20], [-170, 20], [-170, 30], [170, 30])));
    expect(locateInWorldArea(at(180, 15), ringLand)).toBe(Inside);
    expect(locateInWorldArea(at(180, 25), ringLand)).toBe(Outside);
    expect(locateInWorldArea(at(0, 41), ringLand)).toBe(Outside);
    expect(locateInWorldArea(at(0, 90), ringLand)).toBe(Outside);
    // 3 つの国が北極点で接する形の 1 つ。極の角へは、両隣の経線に沿って入る。
    const sector = land(ordinaryRing(points([0, 60], [120, 60], [0, 90])));
    expect(locateInWorldArea(at(1, 89.9), sector)).toBe(Inside);
    expect(locateInWorldArea(at(119, 89.9), sector)).toBe(Inside);
    expect(locateInWorldArea(at(-1, 89.9), sector)).toBe(Outside);
    expect(locateInWorldArea(at(121, 89.9), sector)).toBe(Outside);
    expect(locateInWorldArea(at(77, 90), sector)).toBe(Boundary);
  });
});

describe('2. 面積', () => {
  const sphere = createGeoParams(40000, 0);
  const a = deriveBody(sphere).equatorialRadiusKm;
  const capKm2 = (lat: number): number => 2 * Math.PI * a * a * (1 - Math.sin((lat * Math.PI) / 180));

  it('緯度の円は、平面では端までの長方形、惑星の上では球冠になる', () => {
    const cap = land(circlingRing(points([30, -70]), 'south'));
    expect(worldAreaDeg2(cap)).toBeCloseTo(360 * 20, 9);
    expect(worldAreaKm2(cap, sphere) / capKm2(70)).toBeCloseTo(1, 12);
    expect(worldAreaKm2(cap, sphere)).toBeGreaterThan(15_300_000);
    const rest = land(circlingRing(points([30, -70]), 'north'));
    expect((worldAreaKm2(cap, sphere) + worldAreaKm2(rest, sphere)) / (4 * Math.PI * a * a)).toBeCloseTo(1, 12);
  });

  it('2 点の一周は、緯度を変えずに片方を東西へ動かしても面積が変わらない', () => {
    // どの緯度でも、往きと帰りの経度の幅の和は同じ。
    for (const planet of [sphere, createGeoParams(40000, 1 / 300)]) {
      for (const side of ['north', 'south'] as const) {
        const measure = (lon: number) =>
          worldAreaKm2(land(circlingRing(points([0, 0], [lon, 12.0000003]), side)), planet);
        expect(measure(180)).toBeCloseTo(measure(120), 5);
        expect(measure(-180)).toBeCloseTo(measure(120), 5);
      }
    }
  });

  it('入り江・一周の穴・極の角', () => {
    // 段だけの海岸線: 経度 0〜90 度は緯度 50 度、残りは 60 度。
    const step = land(circlingRing(points([0, 60], [0, 50], [90, 50], [90, 60], [-150, 60]), 'north'));
    expect(worldAreaDeg2(step)).toBeCloseTo(360 * 30 + 90 * 10, 9);
    expect(worldAreaKm2(step, sphere) / (capKm2(60) + (capKm2(50) - capKm2(60)) / 4)).toBeCloseTo(1, 12);
    const between = land(circlingRing(points([0, 10]), 'north'), circlingRing(points([50, 40]), 'north'));
    expect(worldAreaDeg2(between)).toBeCloseTo(360 * 30, 9);
    expect(worldAreaKm2(between, sphere) / (capKm2(10) - capKm2(40))).toBeCloseTo(1, 12);
    const sector = land(ordinaryRing(points([0, 60], [120, 60], [0, 90])));
    expect(worldAreaDeg2(sector)).toBeCloseTo(120 * 30, 9);
    expect(worldAreaKm2(sector, sphere) / (capKm2(60) / 3)).toBeCloseTo(1, 12);
    const wide = land(ordinaryRing(points([0, 60], [120, 60], [-120, 60], [0, 90])));
    expect(worldAreaDeg2(wide)).toBeCloseTo(240 * 30, 9);
    expect(worldAreaKm2(wide, sphere) / ((capKm2(60) * 2) / 3)).toBeCloseTo(1, 12);
  });

  it('扁平な惑星でも、2 つに分けた和が全体に合う', () => {
    const flat = createGeoParams(40075, 1 / 298.257);
    const total = worldAreaKm2(land(circlingRing(BAY, 'north')), flat) + worldAreaKm2(land(circlingRing(BAY, 'south')), flat);
    const other = worldAreaKm2(land(circlingRing(points([0, 0]), 'north')), flat) * 2;
    expect(total / other).toBeCloseTo(1, 10);
  });
});

describe('5. 収まりと重なり', () => {
  const north = (lat: number, lon = 0): WorldRing => circlingRing(points([lon, lat]), 'north');
  const south = (lat: number, lon = 0): WorldRing => circlingRing(points([lon, lat]), 'south');
  const { Within, Crosses, Outside: Apart } = RING_CONTAINMENT;

  it('一周どうし', () => {
    expect(worldRingContainment(north(10), north(40, 77))).toBe(Within);
    expect(worldRingContainment(north(40), north(10, 77))).toBe(Apart);
    expect(worldRingContainment(north(10), south(40))).toBe(Apart);
    expect(worldRingContainment(north(10), north(10, 77))).toBe(Within);
    expect(worldRingContainment(circlingRing(BAY, 'north'), north(48))).toBe(Crosses);
    expect(worldRingContainment(circlingRing(BAY, 'north'), south(48))).toBe(Crosses);
    expect(worldRingContainment(circlingRing(BAY, 'north'), north(56))).toBe(Within);
    expect(worldRingsOverlap(north(40), south(40, 5))).toBe(false);
    expect(worldRingsOverlap(north(40), south(40.0000001, 5))).toBe(true);
    expect(worldRingsOverlap(north(40), north(80))).toBe(true);
  });

  it('一周と普通。普通の輪は東西の端をまたいでもよい', () => {
    expect(worldRingContainment(north(10), box(170, 20, -170, 30))).toBe(Within);
    expect(worldRingContainment(north(10), box(170, 10, -170, 30))).toBe(Within);
    expect(worldRingContainment(north(10), box(170, 5, -170, 30))).toBe(Crosses);
    expect(worldRingContainment(north(10), box(170, 0, -170, 5))).toBe(Apart);
    expect(worldRingContainment(box(170, 5, -170, 30), north(10))).toBe(Crosses);
    expect(worldRingContainment(box(170, 20, -170, 30), north(10))).toBe(Apart);
    // 入り江にちょうどはまる島は、重ならず、収まりもしない。
    const island = ordinaryRing(points([60, 50], [60, 55], [20, 55], [20, 50]));
    expect(worldRingContainment(circlingRing(BAY, 'north'), island)).toBe(Apart);
    expect(worldRingsOverlap(circlingRing(BAY, 'north'), island)).toBe(false);
    expect(worldRingsOverlap(island, circlingRing(BAY, 'south'))).toBe(true);
    expect(worldRingContainment(box(150, 0, -150, 40), box(-175, 10, -160, 20))).toBe(Within);
  });

  it('3 つの国が北極点で接する形は、互いに重ならない', () => {
    const sector = (west: number, east: number): WorldRing => ordinaryRing(points([west, 60], [east, 60], [0, 90]));
    const three = [sector(0, 120), sector(120, -120), sector(-120, 0)];
    three.forEach((ring, i) => {
      expect(worldRingContainment(north(60), ring)).toBe(Within);
      expect(worldRingsOverlap(ring, three[(i + 1) % 3]!)).toBe(false);
    });
  });
});

describe('6. 塗りの形と輪郭線', () => {
  const area: WorldArea = land(circlingRing(BAY, 'north'), circlingRing(points([0, 70]), 'north'),
    ordinaryRing(points([170, 60], [-170, 60], [-170, 65], [170, 65])));

  it('塗りは画面の範囲のどこでも内外の答えと合い、上の端まで届く', () => {
    const cap = land(circlingRing(BAY, 'north'));
    for (const shown of [area, cap]) {
      const fill = developedArea(shown, -300, 420);
      for (let lon = -299.5; lon < 420; lon += 7) {
        for (let lat = -88.5; lat < 90; lat += 4) {
          expect(locatePointInMultiPolygon(at(lon, lat), fill)).toBe(locateInWorldArea(at(lon, lat), shown));
        }
      }
    }
  });

  it('一周の外周と一周の穴は間の帯になり、海岸線は記録した頂点だけで、始まりの 360 度東で終わる', () => {
    const { bands, rings } = worldPieceOutline(area[0]!);
    expect(bands).toHaveLength(1);
    const { coast, to } = bands[0]!;
    const key = (p: WorldCoordinate): string => `${String(((p.lon % 360) + 360) % 360)},${String(p.lat)}`;
    expect(new Set(coast.map(key))).toEqual(new Set(BAY.map(key)));
    expect(to).toEqual(points([0, 70], [360, 70]));
    expect(coast[coast.length - 1]!.lon - coast[0]!.lon).toBe(360);
    expect(rings).toHaveLength(1);
    expect(rings[0]!.lines).toEqual([{ points: rings[0]!.points, closed: true }]);
  });

  it('世界の全部の帯は、地図の端の線なので線を引かない印が付く', () => {
    expect(worldPieceOutline({ outer: WHOLE_WORLD_RING, holes: [] }).bands[0]!.unlined).toBe(true);
    expect(worldPieceOutline({ outer: circlingRing(points([0, 70]), 'north'), holes: [] }).bands[0]!.unlined).toBeUndefined();
  });

  it('一周の穴が無ければ、帯は記録した極の側の端まで届く', () => {
    expect(worldPieceOutline({ outer: circlingRing(points([0, 70]), 'north'), holes: [] }).bands[0]!.to).toBe(90);
    expect(worldPieceOutline({ outer: circlingRing(points([0, 70]), 'south'), holes: [] }).bands[0]!.to).toBe(-90);
  });

  it('極の角を持つ普通の輪郭は、極の線に沿う辺を線に入れない', () => {
    const { rings } = worldPieceOutline({ outer: ordinaryRing(points([0, 60], [120, 60], [0, 90])), holes: [] });
    expect(rings[0]!.lines).toEqual([{ points: points([0, 90], [0, 60], [120, 60], [120, 90]), closed: false }]);
  });

  it('名前は、経線に沿った土地の幅がいちばん広い所の真ん中に置く。穴の中には置かない', () => {
    expect(circlingLabelPoint({ outer: circlingRing(points([30, 60]), 'north'), holes: [] })).toEqual(at(0, 75));
    expect(circlingLabelPoint({ outer: circlingRing(points([30, 60]), 'south'), holes: [] })).toEqual(at(0, -15));
    // 経度 0 度の土地は、普通の穴で細くなっている。
    const holed = {
      outer: circlingRing(points([0, 0]), 'north'),
      holes: [circlingRing(points([0, 60]), 'north'), ordinaryRing(points([-5, 10], [5, 10], [5, 50], [-5, 50]))],
    };
    expect(circlingLabelPoint(holed)).toEqual(at(10, 30));
    expect(locateInWorldArea(circlingLabelPoint(area[0]!), area)).toBe(Inside);
  });

  it('名前は、経線に沿う海岸線のちょうど上には置かない', () => {
    // 経度 0〜60 度だけ、海岸線が北緯 20 度まで下がる。測る経度 0 度は、縦の海岸線（北緯 20〜60 度）と重なる。
    const notched = { outer: circlingRing(points([0, 60], [0, 20], [60, 20], [60, 60], [180, 60], [-120, 60]), 'north'), holes: [] };
    expect(locateInWorldArea(at(0, 55), [notched])).toBe(Boundary);
    expect(circlingLabelPoint(notched)).toEqual(at(10, 55));
  });
});

describe('極の角の読み方', () => {
  it('全部が同じ極の点の輪は、面積が無い。両極の点が混ざれば極どうしが隣り合う', () => {
    expect(poleCornerProblem(points([0, 90], [10, 90], [20, 90]))).toBe(POLE_CORNER_PROBLEM.NoArea);
    expect(poleCornerProblem(points([0, -90], [10, -90]))).toBe(POLE_CORNER_PROBLEM.NoArea);
    expect(poleCornerProblem(points([0, 90], [10, -90]))).toBe(POLE_CORNER_PROBLEM.PolesAdjacent);
  });
});

describe('一周の輪の道のりの控え', () => {
  it('同じ輪は 1 度だけ計算し、世界の全部は極の側ごとに分けて覚える', () => {
    const coast = circlingRing(BAY, 'north');
    expect(circlingCourse(coast)).toBe(circlingCourse(coast));
    expect(Object.isFrozen(circlingCourse(coast))).toBe(true);
    expect(circlingCourse(WHOLE_WORLD_RING, 'north')).not.toEqual(circlingCourse(WHOLE_WORLD_RING, 'south'));
  });
});


describe('exactCellAreaX2 — 世界の面の面積を格子の整数で比べる', () => {
  it('世界全部、微小な穴、別の周へ移した普通の面の合計を正確に数える', () => {
    const worldTwice = 12960000000000000000n;
    const hole = ordinaryRing(points([0,0],[1e-7,0],[1e-7,1e-7],[0,1e-7]));
    const island = ordinaryRing(points([359,10],[359.0000002,10],[359.0000002,10.0000001],[359,10.0000001]));
    expect(exactCellAreaX2(land(WHOLE_WORLD_RING))).toBe(worldTwice);
    expect(exactCellAreaX2(land(WHOLE_WORLD_RING, hole))).toBe(worldTwice - 2n);
    expect(exactCellAreaX2(land(island))).toBe(4n);
    expect(exactCellAreaX2([])).toBe(0n);
  });
});
