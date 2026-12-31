import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { CIRCLING_PROBLEM } from '../world-ring/circling-draft';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { isReadableRing, locateInWorldArea } from '../world-ring/world-ring';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { POLE_SIDE } from '../ring';
import { timePointYearMonthDay } from '../time/time-point';
import { createVertexStore } from '../vertex';

import { besideFirst, canCircleWorld, circleWorld, drawnToward, drawnVertices, flipLandSide, firstPointWithin, pressFirst, readCircling } from './circling-draft';
import { assembleAddProposal } from './proposal';
import { ADD_TOOL_KIND, canConfirm, PARENT_UNSET, placeVertex, startSession, undoVertex, UNDO_RESULT, type AddSession } from './session';
import { CONFIRM_STATUS, confirmShape, SHAPE_REJECT } from './shape-draft';

type Pair = readonly [number, number];
const C = (lon: number, lat: number) => ({ lon, lat });
const face = (points: readonly Pair[]): AddSession =>
  points.reduce((s, [lon, lat]) => placeVertex(s, C(lon, lat)), startSession(ADD_TOOL_KIND.Face));
const coast: readonly Pair[] = [[-150, 62], [-90, 55], [-30, 66], [30, 50], [90, 64], [150, 58]];

const confirmed = (session: AddSession) => {
  const r = confirmShape(session);
  if (r.status !== CONFIRM_STATUS.Ok || r.draft.kind !== ADD_TOOL_KIND.Face) throw new Error(JSON.stringify(r));
  return r.draft;
};
const rejectedKind = (session: AddSession) => {
  const r = confirmShape(session);
  return r.status === CONFIRM_STATUS.Rejected ? r.rejection.kind : 'ok';
};

describe('面の作図から一周の輪郭を決める', () => {
  it('最初の点のすぐ横に置いた点を取り消すと、前に最初の点を押した所が角に戻る', () => {
    const toPole = (s: AddSession) => placeVertex(placeVertex(s, C(180, -90)), C(-180, -90));
    const pressed = placeVertex(pressFirst(face([[-180, -60], [-90, -70], [0, -58], [90, -68]]), null), C(170, -75));
    const beside = placeVertex(besideFirst(pressed), C(180, -60.5));
    const corners = (s: AddSession) => drawnVertices(toPole(s)).filter((v) => v.coordinate.lon === 180 && v.coordinate.lat === -60).length;
    expect(corners(beside)).toBe(0);
    const undone = undoVertex(beside);
    expect(undone.kind === UNDO_RESULT.Removed && corners(undone.session)).toBe(1);
  });

  it('3 点以上は、短いほうでつないで世界を一周すれば一周の輪郭になる', () => {
    expect(readCircling(face(coast))?.ring.poleSide).toBe(POLE_SIDE.North);
    expect(readCircling(face(coast.map(([lon, lat]) => [lon, -lat])))?.ring.poleSide).toBe(POLE_SIDE.South);
    expect(readCircling(face([[0, 0], [10, 0], [10, 10]]))).toBeNull();
  });

  it('一周と決められるのは、面の作図で 1〜2 点を置いた間だけ', () => {
    expect(canCircleWorld(startSession(ADD_TOOL_KIND.Face))).toBe(false);
    expect(canCircleWorld(face([[20, -60]]))).toBe(true);
    expect(canCircleWorld(face([[-90, 40], [60, 65]]))).toBe(true);
    expect(canCircleWorld(face(coast.slice(0, 3)))).toBe(false);
    expect(canCircleWorld(placeVertex(startSession(ADD_TOOL_KIND.Line), C(20, -60)))).toBe(false);
  });

  it('1〜2 点は、一周と決めたときだけ一周の輪郭になる', () => {
    for (const points of [[[20, -60]], [[-90, 40], [60, 65]]] as const) {
      const session = face(points);
      expect(readCircling(session)).toBeNull();
      expect(canConfirm(session)).toBe(false);
      expect(rejectedKind(session)).toBe(SHAPE_REJECT.TooFewVertices);
      const circled = circleWorld(session);
      expect(canConfirm(circled)).toBe(true);
      expect(confirmed(circled)).toMatchObject({ vertices: session.vertices });
    }
    expect(confirmed(circleWorld(face([[20, -60]]))).circlingSide).toBe(POLE_SIDE.South);
  });

  it('一周と決めた後に 3 点目を置くと、形から決め直す', () => {
    const session = circleWorld(face([[0, 0], [10, 0]]));
    const draft = confirmed(placeVertex(session, C(10, 10)));
    expect(draft.circlingSide).toBeUndefined();
  });

  it('点を全部取り消すと、一周の印と選んだ側が消える', () => {
    const undone = undoVertex(flipLandSide(circleWorld(face([[20, -60]]))));
    if (undone.kind !== UNDO_RESULT.Removed) throw new Error('unreachable');
    expect(undone.session).toEqual(startSession(ADD_TOOL_KIND.Face));
  });

  it('側は、地図の上で狭いほうの極にする。同じ広さなら北極側', () => {
    // 点の数は南半球のほうが多いが、海岸線の道のりは北に長い。
    const session = face([[-179, 60], [-60, 60], [60, 60], [170, -10], [172, -11], [174, -10]]);
    expect(readCircling(session)?.ring.poleSide).toBe(POLE_SIDE.North);
    expect(readCircling(circleWorld(face([[0, 0]])))?.ring.poleSide).toBe(POLE_SIDE.North);
  });

  it('南北が同じ広さの斜めの一周は北側になり、南へ 1 目盛り寄せると南側になる', () => {
    for (const lon of [0, 360, -360, 179.5]) {
      const draw = (lat: number) => circleWorld(face([[lon, 80.1], [lon + 1, lat]]));
      expect(confirmed(draw(-80.1)).circlingSide).toBe(POLE_SIDE.North);
      expect(confirmed(draw(-80.1000001)).circlingSide).toBe(POLE_SIDE.South);
      expect(confirmed(flipLandSide(draw(-80.1))).circlingSide).toBe(POLE_SIDE.South);
    }
  });

  it('選んだ側は、点を足しても変わらない。もう一度押すと戻る', () => {
    const flipped = flipLandSide(face(coast));
    expect(confirmed(flipped).circlingSide).toBe(POLE_SIDE.South);
    expect(confirmed(placeVertex(flipped, C(170, 60))).circlingSide).toBe(POLE_SIDE.South);
    expect(confirmed(flipLandSide(flipped)).circlingSide).toBe(POLE_SIDE.North);
  });

  it('一周しない形では、反対側にする操作は何もしない', () => {
    const session = face([[0, 0], [10, 0], [10, 10]]);
    expect(flipLandSide(session)).toBe(session);
  });

  it('最初の点に重ねた最後の点は記録しない', () => {
    expect(confirmed(face([...coast, [-150, 62]])).vertices).toHaveLength(coast.length);
  });

  it('ちょうど半周の辺には、置いた向きのまま点を 1 つ足す', () => {
    const draft = confirmed(face([[-170, 60], [10, 70], [100, 60]]));
    expect(draft.vertices.map((v) => v.coordinate)).toEqual([C(-170, 60), C(-80, 65), C(10, 70), C(100, 60)]);
  });

  it('丸めでちょうど半周になる辺にも点を足す（丸める前は半周に足りない）', () => {
    const draft = confirmed(face([[-170, 60], [9.99999999, 70], [100, 60]]));
    expect(draft.vertices).toHaveLength(4);
  });

  it('最初の点に重ねて閉じて 2 点の輪になる形は、ちょうど半周の辺でも点を足さない', () => {
    // 2 点の輪はそのまま読めるので分割しない。分割すると、残る閉じる辺もちょうど半周の 3 点の
    // 輪になり、自己交差する形として拒否されてしまう。
    const draft = confirmed(face([[0, 60], [180, 70], [360, 60]]));
    expect(draft.vertices.map((v) => v.coordinate)).toEqual([C(0, 60), C(180, 70)]);
    expect(draft.circlingSide).toBe(POLE_SIDE.North);
  });

  it.each([
    ['極に置いた 1 点', circleWorld(face([[0, 90]])), CIRCLING_PROBLEM.PolePoint],
    ['2 点の経度が同じ', circleWorld(face([[20, 40], [20, 60]])), CIRCLING_PROBLEM.SameLongitude],
    ['世界を 2 周する', face([0, 90, 180, 270, 360, 450, 540, 630].map((lon) => [lon, 40 + lon / 30])), CIRCLING_PROBLEM.SelfIntersecting],
    ['途中で自分と交わる', face([[-150, 60], [-90, 60], [-30, 70], [-60, 70], [-60, 50], [30, 60], [90, 60], [150, 60]]), CIRCLING_PROBLEM.SelfIntersecting],
  ])('%s 形は、理由を分けて断る', (_name, session, kind) => {
    expect(rejectedKind(session)).toBe(kind);
  });
});

it('3 点以上の並びに極の点があれば、一周の輪郭と読まない（極へまっすぐ向かって閉じる）', () => {
  expect(readCircling(face([[-150, 70], [-30, 90], [90, 75]]))).toBeNull();
  expect(firstPointWithin(face([[-150, 70], [-30, 90], [90, 75]]), C(-150, 70), 2)).toBeNull();
});

describe('最初の点に戻るクリック', () => {
  it('一周していて届く範囲なら最初の点の座標を返す。形の周に合わせる', () => {
    expect(firstPointWithin(face(coast), C(-149, 61), 2)).toEqual(C(210, 62));
    expect(firstPointWithin(face(coast), C(-148, 62), 2)).toEqual(C(210, 62));
    expect(firstPointWithin(face(coast), C(-140, 61), 2)).toBeNull();
  });

  it('ちょうど 3 点で一周していても、届く範囲なら最初の点を返す', () => {
    expect(firstPointWithin(face([[-150, 62], [-30, 66], [90, 64]]), C(-149, 61), 2)).toEqual(C(210, 62));
  });

  it('一周していない形と、一周と決めた 1〜2 点では返さない', () => {
    expect(firstPointWithin(face([[0, 0], [10, 0], [10, 10]]), C(0, 0), 2)).toBeNull();
    expect(firstPointWithin(circleWorld(face([[0, 0]])), C(0, 0), 2)).toBeNull();
  });
});

describe('最初の点を押して閉じた後に、続けて点を置く（B665）', () => {
  it.each([90, -90])('極の経度にかかわらず、閉じるクリックを省いたときと同じ周で続きを描く（緯度 %s）', (pole) => {
    const lat = Math.sign(pole) * 50;
    const start: Pair[] = [[0, lat], [100, lat], [170, pole]];
    const closed = face([...start, start[0]!]);
    const next = C(-60, lat);
    expect(drawnToward(closed, next).vertices).toEqual(face(start).vertices);
    const continued = placeVertex(closed, next);
    const direct = placeVertex(face(start), next);
    expect(drawnVertices(continued)).toEqual(direct.vertices);
    expect(confirmed(continued)).toEqual(confirmed(direct));
  });

  it('続きが一周する長さになれば、いったん除いた点を左右の端の角として予告と確定に使う', () => {
    const short = face([[-180, -60], [-180, -90], [180, -90], [180, -60], [90, -68]]);
    expect(drawnVertices(short)).toHaveLength(4);
    const next = C(-10, -58);
    expect(drawnToward(short, next).vertices).toEqual(short.vertices);
    const full = placeVertex(short, next);
    expect(drawnVertices(full)).toEqual(full.vertices);
    expect(confirmed(full).circlingSide).toBe(POLE_SIDE.South);
  });

  const closed = (points: readonly (readonly [number, number])[]) => pressFirst(face(points), null);
  const at = (session: AddSession) => drawnVertices(session).map(({ coordinate }) => [coordinate.lon, coordinate.lat]);
  const line = [[-180, -60], [-90, -70], [0, -58], [90, -68]] as const;

  it.each([
    ['極', [[180, -90]]],
    ['最初の点の真下から折り返す点', [[180, -80], [0, -80]]],
    ['最初の点より先から折り返す点', [[-150, -80], [60, -80], [-60, -80]]],
    ['最後の点と最初の点の間から折り返す点', [[140, -80], [0, -80]]],
    ['最後の点の手前から折り返す点', [[60, -80], [-60, -80]]],
  ] as const)('%sに置くと、押した最初の点が角になる', (_, more) => {
    const s = more.reduce((acc, [lon, lat]) => placeVertex(acc, C(lon, lat)), closed(line));
    expect(at(s).slice(4, 5)).toEqual([[180, -60]]);
    expect(at(s)).toHaveLength(5 + more.length);
  });

  it.each([['最後の点と最初の点の間', 140, 140], ['最後の点の真下', 90, 90], ['最後の点の手前', 60, 60], ['最初の点より先', -150, 210]])(
    '%sに 1 点置いただけでは、海岸線に点を足した形である', (_, lon, placed) => {
      expect(at(placeVertex(closed(line), C(lon, -75)))).toEqual([...line.map((p) => [...p]), [placed, -75]]);
    });

  it('もう一度押したら、後の点だけを角の後の点と数える。取り消すと、前に押した後の状態に戻る', () => {
    const once = placeVertex(closed(line), C(140, -62));
    const twice = placeVertex(pressFirst(once, null), C(180, -90));
    expect(at(twice)).toEqual([...line.map((p) => [...p]), [140, -62], [180, -60], [180, -90]]);
    const back = [1, 2].reduce((s) => {
      const undone = undoVertex(s);
      if (undone.kind !== 'removed') throw new Error('取り消していない');
      return undone.session;
    }, twice);
    expect(back).toEqual(closed(line));
  });

  it('最初の点が吸着しておらず、そこに隣の頂点があれば、角がその頂点を使う', () => {
    const near = { featureId: asFeatureId('N'), vertexId: asVertexId('n1'), bodyCoordinate: C(-180, -60) };
    const corner = (s: AddSession) => drawnVertices(placeVertex(s, C(180, -90)))[4];
    expect(corner(pressFirst(face(line), near))).toMatchObject({ coordinate: C(180, -60), sharedVertexId: 'n1', sharedVertexCoordinate: C(-180, -60) });
    expect(corner(pressFirst(face(line), { ...near, bodyCoordinate: C(-179, -60) }))).toEqual({ coordinate: C(180, -60) });
  });

  it.each([['角を足した', [180, -90]], ['角を足さない', [140, -62]]] as const)('%s 1 回の配置は、1 回の取り消しで、置く前の状態に戻る', (_, next) => {
    const before = closed(line);
    const undone = undoVertex(placeVertex(before, C(next[0], next[1])));
    if (undone.kind !== 'removed') throw new Error('取り消していない');
    expect(undone.session).toEqual(before);
    // 置き直すと、取り消しをはさまないときと同じ形になる。
    expect(at(placeVertex(undone.session, C(180, -90)))).toEqual(at(placeVertex(before, C(180, -90))));
    const twice = undoVertex(undone.session);
    expect(twice.kind === 'removed' && at(twice.session)).toEqual(line.slice(0, 3).map((p) => [...p]));
  });

  it('最後の点がもう最初の点と同じ場所にあれば、角を足さない', () => {
    expect(at(placeVertex(closed([...line, [180, -60]]), C(180, -90)))).toEqual([...line.map((p) => [...p]), [180, -60], [180, -90]]);
  });

  it('角は、最初の点が吸着した頂点を持たない。取り消すと、閉じた印も消える', () => {
    const start = placeVertex(startSession(ADD_TOOL_KIND.Face), C(-180, -60), asFeatureId('N'), asVertexId('n1'), null, C(-180, -60));
    const near = { featureId: asFeatureId('N'), vertexId: asVertexId('n1'), bodyCoordinate: C(-180, -60) };
    const s = placeVertex(pressFirst(line.slice(1).reduce((acc, [lon, lat]) => placeVertex(acc, C(lon, lat)), start), near), C(180, -90));
    expect(drawnVertices(s)[4]).toEqual({ coordinate: C(180, -60) });
    const undone = undoVertex(closed(line));
    if (undone.kind !== 'removed') throw new Error('取り消していない');
    expect(at(placeVertex(undone.session, C(180, -90)))).toHaveLength(4);
  });
});

describe('一周の輪郭の追加の提案', () => {
  it.each([
    ['海岸線', face(coast), C(0, 90), C(0, -90)],
    ['1 点の円', circleWorld(face([[20, -60]])), C(0, -90), C(0, 90)],
    ['2 点の輪', circleWorld(face([[-90, 40], [60, 65]])), C(0, 90), C(0, -90)],
    ['ちょうど 180 度離れた 2 点の輪', circleWorld(face([[-90, 40], [90, 65]])), C(0, 90), C(0, -90)],
    ['吸着先が別の周に記録されている点を含む輪',
      placeVertex(face(coast.slice(0, 5).map(([lon, lat]) => [lon + 360, lat])), C(510, 58), asFeatureId('g'), asVertexId('g1'), null, C(150, 58)),
      C(0, 90), C(0, -90)],
    ['反対側にした海岸線', flipLandSide(face(coast)), C(0, -90), C(0, 90)],
    ['半周の辺を割った輪', face([[-170, 60], [10, 70], [100, 60]]), C(0, 90), C(0, -90)],
    ['地図を 1 周送って描いた海岸線', face(coast.map(([lon, lat]) => [lon + 720, lat])), C(0, 90), C(0, -90)],
  ])('%s は、保存する座標から同じ土地を読み直せる', (_name, session, inside, outside) => {
    let n = 0;
    const proposal = assembleAddProposal({
      draft: confirmed(session),
      properties: { attributes: createBasicAttributes('国 A', 1, 2), color: createColorInfo(true, '#fff', '#0ff', '#000') },
      parent: PARENT_UNSET,
      currentTime: timePointYearMonthDay(1500, 1, 1),
      ids: { nextFeatureId: () => asFeatureId('f'), nextVertexId: () => asVertexId(`v${++n}`) },
      nextRingId: () => asRingId('r'),
    });
    const { feature, vertices } = proposal.snapshot;
    if (!('shape' in feature) || feature.shape === undefined) throw new Error('shape');
    const area = resolveWorldArea(feature.shape, createVertexStore(vertices));
    expect(area).toHaveLength(1);
    expect(isReadableRing(area![0]!.outer)).toBe(true);
    expect(locateInWorldArea(inside, area!)).toBe('inside');
    expect(locateInWorldArea(outside, area!)).toBe('outside');
  });
});
