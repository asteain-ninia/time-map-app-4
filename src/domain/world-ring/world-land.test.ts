// 世界を一周する輪が関わる土地の引き算・重なり・比較・辺の上の点の除去（技術方針 §6.27）。
// 変異検査（2026-12-26）で生き残った分岐を、手計算で答えの分かる形で固定する。
import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { BOOLEAN_OP } from '../geometry/boolean-ops';
import { asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex } from '../vertex';
import { combineWorldAreas, normalizedWorldArea } from './world-area-ops';
import {
  sameWorldLand,
  shapeKeepsWorldLand,
  subtractWorldLand,
  withoutPassingPoints,
  worldCommonDeg2,
  worldLandWithinRoundingOf,
  worldOverlap,
  worldOverlapDeg2,
} from './world-land';
import { circlingRing, ordinaryRing, WHOLE_WORLD_RING, type WorldArea, type WorldRing } from './world-ring';

type Pair = readonly [number, number];
const at = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);
const points = (...list: Pair[]): WorldCoordinate[] => list.map(([lon, lat]) => at(lon, lat));
const land = (outer: WorldRing, ...holes: WorldRing[]): WorldArea => [{ outer, holes }];
const box = (west: number, south: number, east: number, north: number): WorldArea =>
  land(ordinaryRing(points([west, south], [east, south], [east, north], [west, north])));

/** 北極の点と南極の点が隣り合い、どの経線に沿うかが決まらない面。 */
const poleToPole = (): WorldArea => land(ordinaryRing(points([0, 90], [0, -90], [40, -90], [40, 90])));
/** 極の点が 1 つの面。土地は (10,10)(20,10)(20,90)(10,90)。 */
const poleTip = (): WorldArea => land(ordinaryRing(points([0, 90], [10, 10], [20, 10])));

describe('重なり', () => {
  it('緯度がちょうど接している相手とは、重なりなしと答える', () => {
    expect(worldOverlap(poleTip(), box(0, -20, 30, 10))).toEqual([]);
    expect(worldOverlap(box(0, -20, 30, 10), poleTip())).toEqual([]);
  });

  it('極の点が 1 つの面との重なりは、両隣の経線に挟まれた土地で測る', () => {
    expect(worldOverlapDeg2(poleTip(), box(0, 0, 30, 30))).toBe(10 * 20);
    expect(worldOverlapDeg2(box(0, 0, 30, 30), poleTip())).toBe(10 * 20);
  });

  it('極へ向かう経線の決まらない面とは、重なりを答えない', () => {
    expect(worldOverlap(poleToPole(), box(0, 0, 30, 30))).toBeUndefined();
    expect(worldOverlap(box(0, 0, 30, 30), poleToPole())).toBeUndefined();
  });

  it('読めない輪を持つ面とは、重なりを答えない', () => {
    const unreadable = land(circlingRing(points([0, 60], [0, 70]), 'north'));
    expect(worldOverlap(unreadable, box(0, 0, 30, 30))).toBeUndefined();
    expect(worldOverlap(box(0, 0, 30, 30), unreadable)).toBeUndefined();
  });
});

describe('両方の極に触れる面', () => {
  /** 経度 `west` から東回りに `width` 度の、北極から南極までの土地。極の線には 90 度以下の間隔で点を並べる。 */
  const lune = (west: number, width: number): WorldArea => {
    const steps = Math.ceil(width / 90);
    const along = (lat: number, k: number): Pair => [((west + (width * k) / steps + 540) % 360) - 180, lat];
    const row = Array.from({ length: steps + 1 }, (_, k) => k);
    return land(ordinaryRing(points(
      ...row.map((k) => along(-90, k)), [along(0, steps)[0], 0],
      ...[...row].reverse().map((k) => along(90, k)), [along(0, 0)[0], 0],
    )));
  };

  it.each([160, 180, 200, 340])('幅 %i 度の面は、並びの示す側の土地と重なる', (width) => {
    const cap = land(circlingRing(points([0, 40], [120, 40], [-120, 40]), 'north'));
    expect(worldOverlapDeg2(lune(-100, width), cap)).toBeCloseTo(width * 50, 6);
    expect(worldOverlapDeg2(cap, lune(-100, width))).toBeCloseTo(width * 50, 6);
  });
});

describe('引き算', () => {
  const cap = (lat: number, side: 'north' | 'south'): WorldArea =>
    land(circlingRing(points([0, lat], [90, lat], [180, lat], [-90, lat]), side));

  it('世界の全部から北の極冠を引くと、残りは南側の土地になる', () => {
    const band = land(
      circlingRing(points([0, 80], [90, 80], [180, 80], [-90, 80]), 'south'),
      circlingRing(points([0, -80], [90, -80], [180, -80], [-90, -80]), 'south'),
    );
    for (const wholeWorld of [[...cap(80, 'north'), ...band, ...cap(-80, 'south')], land(WHOLE_WORLD_RING)]) {
      const rest = subtractWorldLand(wholeWorld, cap(80, 'north'));
      expect(rest.kind === 'ok' && sameWorldLand(rest.area, cap(80, 'south'))).toBe(true);
    }
  });

  it('全体の輪を組み直せない土地からは引けない', () => {
    // 三角形の角は、海岸線から 1 目盛り未満だけ北に入る。2 つの断片の和集合は集合演算で拒否されるが、三角形を引いた
    // 残りは作成でき、共通部分も計算できる。全体を作成できなかったことを見落として処理を進めると、作成できなかった
    // 全体の面積を参照しようとして失敗する。
    const north = land(circlingRing(points([-138, 24], [3, 33], [163, 11]), 'north'));
    const triangle = land(ordinaryRing(points([83.0000005, 22], [90.0000005, -50], [78.0000005, -51])));
    const both: WorldArea = [...north, ...triangle];
    expect(normalizedWorldArea(both).ok).toBe(false);
    expect(combineWorldAreas(BOOLEAN_OP.Difference, both, triangle).ok).toBe(true);
    expect(worldCommonDeg2(both, triangle)).toBeDefined();
    expect(subtractWorldLand(both, triangle)).toEqual({ kind: 'rejected' });
  });
});

describe('土地の比較', () => {
  it('中にあるだけでは同じ土地ではない', () => {
    const small = box(0, 0, 10, 10);
    const big = box(-10, -10, 20, 20);
    expect(worldLandWithinRoundingOf(small, big)).toBe(true);
    expect(sameWorldLand(small, big)).toBe(false);
    expect(sameWorldLand(big, small)).toBe(false);
    expect(sameWorldLand(small, box(0, 0, 10, 10))).toBe(true);
  });

  it('丸めの細片より幅のある小さな土地は、面積が小さくても中にあるとは言わない', () => {
    // 0.0001 度四方の土地は、自分と相手の周の長さから決まる面積の許容幅より小さいが、
    // 座標の丸めでできる細片（幅 2 目盛り）よりずっと太い。
    const tiny = box(50, 50, 50.0001, 50.0001);
    expect(worldLandWithinRoundingOf(tiny, box(0, 0, 10, 10))).toBe(false);
  });

  it('記録の形を読み直した土地が計算の結果と違えば、元の土地を保てていない', () => {
    const vertices = points([0, 0], [10, 0], [10, 10], [0, 10]).map((coordinate, i) =>
      createVertex(asVertexId(`v${String(i)}`), coordinate),
    );
    const shape = createShape([createTerritoryRing(asRingId('outer'), vertices.map((v) => v.id))]);
    expect(shapeKeepsWorldLand(shape, vertices, box(0, 0, 10, 10))).toBe(true);
    expect(shapeKeepsWorldLand(shape, vertices, box(0, 0, 20, 20))).toBe(false);
  });
});

describe('辺の上の点の除去', () => {
  const outerPoints = (area: WorldArea): WorldCoordinate[] => [...area[0]!.outer.points];

  it('並びの先頭にある点も、辺の上にあれば除く', () => {
    const area = land(ordinaryRing(points([5, 0], [10, 0], [10, 10], [0, 10], [0, 0])));
    expect(outerPoints(withoutPassingPoints(area, []))).toEqual(points([10, 0], [10, 10], [0, 10], [0, 0]));
  });

  it('除くと 3 点未満になる点は残す', () => {
    const area = land(ordinaryRing(points([0, 0], [5, 0], [10, 0], [15, 0])));
    expect(outerPoints(withoutPassingPoints(area, []))).toEqual(points([0, 0], [5, 0], [15, 0]));
  });

  it('残す点と、極の隣の点は除かない', () => {
    const withMidpoint = land(ordinaryRing(points([0, 0], [5, 0], [10, 0], [10, 10], [0, 10])));
    expect(outerPoints(withoutPassingPoints(withMidpoint, [at(5, 0)]))).toEqual(
      points([0, 0], [5, 0], [10, 0], [10, 10], [0, 10]),
    );
    const meridian = land(ordinaryRing(points([0, 90], [0, 45], [0, 0], [10, 0], [10, 10])));
    expect(outerPoints(withoutPassingPoints(meridian, []))).toEqual(
      points([0, 90], [0, 45], [0, 0], [10, 0], [10, 10]),
    );
    const meridianBack = land(ordinaryRing(points([10, 10], [10, 0], [0, 0], [0, 45], [0, 90])));
    expect(outerPoints(withoutPassingPoints(meridianBack, []))).toEqual(
      points([10, 10], [10, 0], [0, 0], [0, 45], [0, 90]),
    );
  });

  it('両隣がちょうど半周離れている点は、辺の上にあっても除かない', () => {
    // 除くと半周の辺ができ、短いほうでつなぐ読み方が決まらなくなる。
    const area = land(ordinaryRing(points([-90, 0], [0, 0], [90, 0], [90, 10], [-90, 10])));
    expect(outerPoints(withoutPassingPoints(area, []))).toEqual(
      points([-90, 0], [0, 0], [90, 0], [90, 10], [-90, 10]),
    );
    const back = land(ordinaryRing(points([90, 0], [0, 0], [-90, 0], [-90, 10], [90, 10])));
    expect(outerPoints(withoutPassingPoints(back, []))).toEqual(
      points([90, 0], [0, 0], [-90, 0], [-90, 10], [90, 10]),
    );
  });
});

describe('もとから細い飛び地を持つ土地の引き算（B921）', () => {
  it('本土だけを覆っても、覆っていない飛び地は残る', () => {
    const thin = land(ordinaryRing(points([30, 0], [50, 0.0000001], [40, 0.0000001])));
    const cut = subtractWorldLand([...box(0, 0, 10, 10), ...thin], box(-1, -1, 11, 11));
    expect(cut.kind === 'ok' && cut.area.flatMap(({ outer }) => outer.points.map((p) => p.lon)).sort((a, b) => a - b))
      .toEqual([30, 40, 50]);
  });
});
