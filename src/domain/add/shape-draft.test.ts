import { describe, expect, it } from 'vitest';

import { asFeatureId, asVertexId } from '../ids';
import { isOnQuantizeGrid } from '../geometry/quantize';
import { drawnVertices } from './circling-draft';
import { beforeNextPoint } from '../world-ring/circling-draft';

import {
  ADD_TOOL_KIND,
  placeVertex,
  startSession,
} from './session';
import {
  CONFIRM_STATUS,
  SHAPE_REJECT,
  confirmShape,
  draftCoordinates,
  isClosedTool,
} from './shape-draft';
import { MAX_EDGE_LON_SPAN_DEG, longEdgeStartIndexes } from '../geo/long-edge';

const C = (lon: number, lat: number) => ({ lon, lat });

function withVertices(tool: Parameters<typeof startSession>[0], coords: ReadonlyArray<readonly [number, number]>) {
  let s = startSession(tool);
  for (const [lon, lat] of coords) s = placeVertex(s, C(lon, lat));
  return s;
}


const crossCoasts: readonly (readonly [number,number])[] =
  [[0,-79],[19,-90],[-12.3071156,-86],[-47,-83.5556034],[0,-79],[0,-52],[-58.7551773,-2],[22,90],[10,-52]];
describe('両極に届く2本の海岸線が、始点と同じ所を通る場合', () => {
  it.each([
    { name: '正順', points: crossCoasts },
    { name: '逆順', points: [crossCoasts[0]!,...crossCoasts.slice(1).reverse()] },
    { name: '別の同位置点も通る', points: [...crossCoasts.slice(0,-1),[0,-52] as const] },
  ])('$name: 反対の海岸線の角は、閉じただけの点として除かない', ({points}) => {
    const session=withVertices(ADD_TOOL_KIND.Face,points);
    expect(drawnVertices(session)).toEqual(session.vertices);
    expect(beforeNextPoint(session.vertices)).toEqual(session.vertices.slice(0,-1));
    const result=confirmShape(session);
    expect(result.status).toBe(CONFIRM_STATUS.Rejected);
    if(result.status===CONFIRM_STATUS.Rejected)expect(result.rejection.kind).toBe(SHAPE_REJECT.SelfIntersecting);
  });
  it('両極に届いても、同じ海岸線の始点を押して閉じた後は今までどおり',()=>{
    const points=[[-20,0],[-20,-90],[20,0],[20,90],[-20,0],[-22,20]] as const;
    const session=withVertices(ADD_TOOL_KIND.Face,points);
    const drawn=drawnVertices(session);
    expect(drawn.map(v=>v.coordinate)).toEqual(points.filter((_,i)=>i!==4).map(([lon,lat])=>({lon,lat})));
    expect(confirmShape(session).status).toBe(CONFIRM_STATUS.Ok);
  });
});

describe('confirmShape (FR-76 minimum vertices)', () => {
  it('point: 1 vertex confirms', () => {
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Point, [[0, 0]]));
    expect(r.status).toBe(CONFIRM_STATUS.Ok);
  });

  it('point: 0 vertices rejected as too few', () => {
    const r = confirmShape(startSession(ADD_TOOL_KIND.Point));
    expect(r.status).toBe(CONFIRM_STATUS.Rejected);
    if (r.status === CONFIRM_STATUS.Rejected) {
      expect(r.rejection.kind).toBe(SHAPE_REJECT.TooFewVertices);
    }
  });

  it('line: <2 rejected, ≥2 ok', () => {
    expect(confirmShape(withVertices(ADD_TOOL_KIND.Line, [[0, 0]])).status).toBe(
      CONFIRM_STATUS.Rejected,
    );
    const ok = confirmShape(withVertices(ADD_TOOL_KIND.Line, [[0, 0], [1, 1]]));
    expect(ok.status).toBe(CONFIRM_STATUS.Ok);
  });

  it('face: <3 rejected, ≥3 ok', () => {
    expect(
      confirmShape(withVertices(ADD_TOOL_KIND.Face, [[0, 0], [1, 0]])).status,
    ).toBe(CONFIRM_STATUS.Rejected);
    const ok = confirmShape(withVertices(ADD_TOOL_KIND.Face, [[0, 0], [2, 0], [1, 2]]));
    expect(ok.status).toBe(CONFIRM_STATUS.Ok);
  });

  it('too-few rejection carries required/actual for the message (FR-115)', () => {
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Face, [[0, 0]]));
    expect(r.status).toBe(CONFIRM_STATUS.Rejected);
    if (r.status === CONFIRM_STATUS.Rejected) {
      expect(r.rejection.required).toBe(3);
      expect(r.rejection.actual).toBe(1);
    }
  });

  it('face: a self-intersecting ring is rejected (FR-25)', () => {
    // Bowtie: (0,0)-(2,2)-(2,0)-(0,2) self-intersects.
    const r = confirmShape(
      withVertices(ADD_TOOL_KIND.Face, [[0, 0], [2, 2], [2, 0], [0, 2]]),
    );
    expect(r.status).toBe(CONFIRM_STATUS.Rejected);
    if (r.status === CONFIRM_STATUS.Rejected) {
      expect(r.rejection.kind).toBe(SHAPE_REJECT.SelfIntersecting);
    }
  });

  it('D7: 一直線に並んだ 3 点は「面積がありません」で断る（自己交差ではない）', () => {
    // 一直線の 3 点を「面の輪郭が自分自身と交差しています」と断ると、何を直せばよいのか分からない
    // 案内になる。面積が無いことを表示する。
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Face, [[0, 0], [1, 1], [2, 2]]));
    expect(r.status).toBe(CONFIRM_STATUS.Rejected);
    if (r.status === CONFIRM_STATUS.Rejected) {
      expect(r.rejection.kind).toBe(SHAPE_REJECT.NoArea);
    }
  });

  it('D7: 同じ点を 3 つ打った形も「面積がありません」', () => {
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Face, [[1, 1], [1, 1], [1, 1]]));
    expect(r.status).toBe(CONFIRM_STATUS.Rejected);
    if (r.status === CONFIRM_STATUS.Rejected) {
      expect(r.rejection.kind).toBe(SHAPE_REJECT.NoArea);
    }
  });

  it('D7: ふつうの三角形は通る（一直線の判定が広すぎない）', () => {
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Face, [[0, 0], [2, 0], [1, 2]]));
    expect(r.status).toBe(CONFIRM_STATUS.Ok);
  });

  it('B409 の残り: 目盛りの上で一直線に並ぶ 4 点も「面積がありません」で断る', () => {
    // 倍精度の外積では 0 にならない並び（目盛りの整数では一直線）。
    const r = confirmShape(
      withVertices(ADD_TOOL_KIND.Face, [[0, 0.1], [-0.3, -0.2], [-0.6, -0.5], [-0.9, -0.8]]),
    );
    expect(r.status).toBe(CONFIRM_STATUS.Rejected);
    if (r.status === CONFIRM_STATUS.Rejected) {
      expect(r.rejection.kind).toBe(SHAPE_REJECT.NoArea);
    }
  });

  it('B409: 目盛りの外の実座標を目盛りに丸めて一直線とは判定しない', () => {
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Face, [[0, 0], [1, 1], [2, 2.00000001]]));
    expect(r.status).toBe(CONFIRM_STATUS.Ok);
  });

  // 目盛りの上の点は、倍精度の値では一直線からわずかに外れる。どの輪も目盛りの整数ではちょうど一直線。
  it.each([
    { label: '辺どうしが重なる 4 点', points: [[56.9, -37.1], [57.9, -38.9], [58.9, -40.7], [55.4, -34.4]] },
    { label: '倍精度の値では細い四角形になる 4 点', points: [[44.2, -47.7], [43.7, -48.2], [44.3, -47.6], [44.6, -47.3]] },
    { label: '経度 180 度をまたぐ 4 点', points: [[180.4, 31.7], [180, 30.5], [179.4, 28.7], [178.8, 26.9]] },
    { label: '経度 180 度をまたぐ 5 点', points: [[178.3, 47.9], [186.4, 50.6], [181, 48.8], [180.1, 48.5], [177.4, 47.6]] },
    { label: '倍精度の外積がたまたま 0 になる 4 点', points: [[-8.5, -3.1], [-10.6, 2.5], [-11.5, 4.9], [-10, 0.9]] },
  ] as const)('B409: 目盛りの上で一直線に並ぶ$labelは「面積がありません」で断る', ({ points }) => {
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Face, points));
    expect(r.status).toBe(CONFIRM_STATUS.Rejected);
    if (r.status === CONFIRM_STATUS.Rejected) {
      expect(r.rejection.kind).toBe(SHAPE_REJECT.NoArea);
    }
  });

  it('B409: 地図を 1 周送って保存済みの頂点へ吸着した 4 点も、保存の座標が目盛りの上なら目盛りの整数で見る', () => {
    const saved = [C(179.86, 16.28), C(179.5, 15.92), C(179.98, 16.4), C(179.32, 15.74)];
    // 置いた座標は「保存の経度 + 360」で、倍精度の足し算の丸めで目盛りから外れるものがある。
    const placed = saved.map((p) => C(p.lon + 360, p.lat));
    expect(placed.every(isOnQuantizeGrid)).toBe(false);
    let s = startSession(ADD_TOOL_KIND.Face);
    placed.forEach((p, i) => {
      s = placeVertex(s, p, null, null, null, saved[i]);
    });
    const r = confirmShape(s);
    expect(r.status).toBe(CONFIRM_STATUS.Rejected);
    if (r.status === CONFIRM_STATUS.Rejected) {
      expect(r.rejection.kind).toBe(SHAPE_REJECT.NoArea);
    }
  });

  it.each([
    { label: '4 点', points: [[36.63, 24.52], [36.66, 24.79], [36.72, 25.33], [36.6400001, 24.61]] },
    { label: '5 点', points: [[180.31, -57.1000001], [180.23, -57.4200001], [180.25, -57.34], [180.29, -57.18], [180.45, -56.54]] },
  ] as const)('B409: 一直線から 1 目盛りだけ外れた$labelは通る（一直線の判定が広すぎない）', ({ points }) => {
    expect(confirmShape(withVertices(ADD_TOOL_KIND.Face, points)).status).toBe(CONFIRM_STATUS.Ok);
  });

  it('B643: 面積はあっても、斜めの辺の途中を別の頂点が通る5点は自己交差として断る', () => {
    // 元の B409 の5点は、D→E が A を通り、隣接する E→A とも重なっていた。
    const points = [[180.31, -57.1], [180.23, -57.4200001], [180.25, -57.34], [180.29, -57.18], [180.45, -56.54]] as const;
    expect(confirmShape(withVertices(ADD_TOOL_KIND.Face, points))).toMatchObject({
      status: CONFIRM_STATUS.Rejected, rejection: { kind: SHAPE_REJECT.SelfIntersecting },
    });
  });

  it('目盛りの外の点が倍精度の値でちょうど一直線に並ぶ形は「面積がありません」で断る（自己交差ではない）', () => {
    // 2 倍・4 倍は倍精度で丸めが入らないので、3 点はちょうど一直線。素朴な外積は 0 にならない。
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Face, [
      [5.484861736115301, 3.9874383531946225],
      [10.969723472230601, 7.974876706389245],
      [21.939446944461203, 15.94975341277849],
    ]));
    expect(r.status).toBe(CONFIRM_STATUS.Rejected);
    if (r.status === CONFIRM_STATUS.Rejected) {
      expect(r.rejection.kind).toBe(SHAPE_REJECT.NoArea);
    }
  });

  it('目盛りの外の点は倍精度の値のままで見る: ほぼ一直線でも、ちょうど一直線でなければ断らない', () => {
    // 真ん中の点は両端の間を倍精度の計算で内分した点で、線からわずかに外れる（素朴な外積は 0 になる）。
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Face, [
      [17.00444056662824, -11.757097734914627],
      [19.584512376470315, -9.852967823351376],
      [26.030907561174594, -5.095435941436794],
    ]));
    expect(r.status).toBe(CONFIRM_STATUS.Ok);
  });

  it('produces a draft whose coordinates match the placed vertices', () => {
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Line, [[0, 0], [3, 4]]));
    expect(r.status).toBe(CONFIRM_STATUS.Ok);
    if (r.status === CONFIRM_STATUS.Ok) {
      expect(draftCoordinates(r.draft)).toEqual([C(0, 0), C(3, 4)]);
    }
  });
});


// --- N-51: 1 辺で経度 180 度以上を渡る形（技術方針 §6.8）---------------------
//
// 保存形式は「隣り合う頂点は最短方向で繋がっている」と仮定して経度を連続量へ戻すので、
// 1 辺で 180 度以上を渡る形は保存して読み直すと必ず別の形になる。**書く側で止める以外に
// 手が無い**（開発ガイド §5.43 の実例そのもの）。

describe('longEdgeStartIndexes（N-51 / 技術方針 §6.8）', () => {
  it('180 度未満の辺しか無ければ 1 本も返さない', () => {
    expect(longEdgeStartIndexes([C(0, 0), C(170, 0), C(170, 10)], false)).toEqual([]);
  });

  it('ちょうど 180 度の辺も「渡れない」に数える（どちら回りか決まらないため）', () => {
    expect(longEdgeStartIndexes([C(-90, 0), C(90, 0)], false)).toEqual([0]);
    expect(MAX_EDGE_LON_SPAN_DEG).toBe(180);
  });

  it('開いた列では最後の頂点から先頭へ戻る辺を見ない', () => {
    // 0 → 100 → 199 はどの辺も 180 度未満。閉じれば 199 → 0 が 199 度で引っかかる。
    const ring = [C(0, 0), C(100, 1), C(199, 2)];
    expect(longEdgeStartIndexes(ring, false)).toEqual([]);
    expect(longEdgeStartIndexes(ring, true)).toEqual([2]);
  });

  it('閉じるのは面だけ', () => {
    expect(isClosedTool(ADD_TOOL_KIND.Face)).toBe(true);
    expect(isClosedTool(ADD_TOOL_KIND.Line)).toBe(false);
    expect(isClosedTool(ADD_TOOL_KIND.Point)).toBe(false);
  });
});

describe('confirmShape（N-51 の形の検査）', () => {
  it('線: ちょうど 180 度の辺は、短いほうが決まらないので断る', () => {
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Line, [[-90, 0], [90, 0]]));
    expect(r.status).toBe(CONFIRM_STATUS.Rejected);
    if (r.status === CONFIRM_STATUS.Rejected) {
      expect(r.rejection.kind).toBe(SHAPE_REJECT.LongEdge);
      expect(r.rejection.longEdgeCount).toBe(1);
    }
  });

  it('線: 途中に点を打てば同じ形が通る（直し方が実際に効く）', () => {
    const r = confirmShape(
      withVertices(ADD_TOOL_KIND.Line, [[-90, 0], [0, 0], [90, 0]]),
    );
    expect(r.status).toBe(CONFIRM_STATUS.Ok);
  });

  it.each([
    ['線', ADD_TOOL_KIND.Line, [[-100, 0], [100, 0]], [-100, -260]],
    ['面', ADD_TOOL_KIND.Face, [[0, 0], [199, 0], [199, 20], [0, 20]], [0, -161, -161, 0]],
  ] as const)('%s: 180 度を超えて離れた点は短いほうへ置き、確定できる', (_name, tool, points, lons) => {
    const session = withVertices(tool, points);
    expect(session.vertices.map((v) => v.coordinate.lon)).toEqual(lons);
    expect(confirmShape(session).status).toBe(CONFIRM_STATUS.Ok);
  });

  it('点は、直前の点を置き直すだけなので動かさない', () => {
    const session = withVertices(ADD_TOOL_KIND.Point, [[-100, 0], [100, 0]]);
    expect(session.vertices.map((v) => v.coordinate.lon)).toEqual([100]);
  });

  it('面: 幅がちょうど 180 度の四角は断る（上下 2 辺が引っかかる）', () => {
    const r = confirmShape(
      withVertices(ADD_TOOL_KIND.Face, [[0, 0], [180, 0], [180, 20], [0, 20]]),
    );
    expect(r.status).toBe(CONFIRM_STATUS.Rejected);
    if (r.status === CONFIRM_STATUS.Rejected) {
      expect(r.rejection.kind).toBe(SHAPE_REJECT.LongEdge);
      expect(r.rejection.longEdgeCount).toBe(2);
    }
  });

  it('面: 閉じる辺だけが 180 度を超える形は、短いほうでつないで世界を一周する輪郭として通す', () => {
    // 0 → 90 → 181 の閉じる辺 181 → 0 は 181 度なので、短いほうは東回りの 179 度になる（FR-07。B660）。
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Face, [[0, 0], [90, 5], [181, 10]]));
    expect(r).toMatchObject({ status: CONFIRM_STATUS.Ok, draft: { circlingSide: 'north' } });
  });

  it('面: 閉じる辺がちょうど 180 度の形は、長い辺として断る（どちら回りか決まらない）', () => {
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Face, [[0, 0], [90, 20], [180, 10]]));
    expect(r.status).toBe(CONFIRM_STATUS.Rejected);
    if (r.status === CONFIRM_STATUS.Rejected) {
      expect(r.rejection.kind).toBe(SHAPE_REJECT.LongEdge);
      expect(r.rejection.longEdgeCount).toBe(1);
    }
  });

  it('点は辺を持たないので、この検査を素通りする', () => {
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Point, [[179, 0]]));
    expect(r.status).toBe(CONFIRM_STATUS.Ok);
  });
});

it('B420: 同じ共有頂点で線を閉じても、続けて同じ共有頂点を引く辺は断る', () => {
  const at = C(0, 0);
  const snapped = (s: ReturnType<typeof startSession>) =>
    placeVertex(s, at, asFeatureId('other'), asVertexId('shared'), null, at);
  const first = snapped(startSession(ADD_TOOL_KIND.Line));
  const closed = snapped(placeVertex(first, C(10, 0)));
  expect(confirmShape(closed).status).toBe(CONFIRM_STATUS.Ok);
  expect(confirmShape(snapped(closed))).toEqual({
    status: CONFIRM_STATUS.Rejected,
    rejection: { kind: SHAPE_REJECT.RepeatedSharedLineVertex },
  });
  // B420 の残り: 吸着しなくても、直前の点と同じ点へもう一度打てば長さ 0 の辺になるので断る。
  const unsnapped = withVertices(ADD_TOOL_KIND.Line, [[0, 0], [0, 0], [10, 0]]);
  expect(confirmShape(unsnapped)).toEqual({
    status: CONFIRM_STATUS.Rejected,
    rejection: { kind: SHAPE_REJECT.RepeatedSharedLineVertex },
  });
  // 経度の継ぎ目をまたいだ同じ点（180 と -180）も同じ。
  const seam = withVertices(ADD_TOOL_KIND.Line, [[180, 0], [-180, 0], [170, 0]]);
  expect(confirmShape(seam).status).toBe(CONFIRM_STATUS.Rejected);
  // 始点へ戻って閉じる線（隣り合わない同じ点）は今までどおり通る。
  const closedUnsnapped = withVertices(ADD_TOOL_KIND.Line, [[0, 0], [10, 0], [0, 0]]);
  expect(confirmShape(closedUnsnapped).status).toBe(CONFIRM_STATUS.Ok);
});

// B660 / FR-07: 最後の点から最初の点へ短いほうでつなぐと世界を一周する形は、一周の輪郭として確定する。
// 一周する形を平面の輪として判定した結果（面積がない・自己交差）では拒否しない。
describe('confirmShape — 世界を一周する形（B660）', () => {
  it.each([
    ['緯度がそろった輪', 'south', [[-150, -70], [-90, -70], [-30, -70], [30, -70], [90, -70], [150, -70]]],
    ['緯度が上下する輪', 'south', [[-150, -70], [-90, -65], [-30, -72], [30, -68], [90, -75], [150, -66]]],
    ['両端が北の弓なりの輪', 'south', [[-150, -60], [-90, -70], [-30, -75], [30, -75], [90, -70], [150, -60]]],
    ['北極を囲む輪', 'north', [[-150, 70], [-90, 65], [-30, 72], [30, 68], [90, 75], [150, 66]]],
    ['一周して最初の点の上をもう一度押した輪', 'south', [[-150, -70], [-90, -65], [-30, -72], [30, -68], [90, -75], [150, -66], [210, -70]]],
  ] as const)('%s は、一周の輪郭として確定する', (_name, circlingSide, points) => {
    expect(confirmShape(withVertices(ADD_TOOL_KIND.Face, points))).toMatchObject({
      status: CONFIRM_STATUS.Ok, draft: { circlingSide },
    });
  });

  it('地図の下端へ下ろしたが、下端の行に途中の点が無い輪も、普通の輪郭として確定する', () => {
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Face, [
      [-180, -70], [-90, -70], [0, -70], [90, -70], [179.9, -70], [179.9, -90], [-180, -90],
    ]));
    expect(r.status).toBe(CONFIRM_STATUS.Ok);
    expect(r).not.toHaveProperty('draft.circlingSide');
  });

  it('地図の下端まで下ろし、下端の行を途中の点で戻る面は確定できる', () => {
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Face, [
      [-180, -70], [-90, -70], [0, -70], [90, -70], [179.9, -70], [179.9, -90], [90, -90], [0, -90], [-90, -90], [-180, -90],
    ]));
    expect(r.status).toBe(CONFIRM_STATUS.Ok);
  });

  it('閉じる辺がちょうど 180 度の形は、今までどおり長い辺として断る', () => {
    const r = confirmShape(withVertices(ADD_TOOL_KIND.Face, [[-90, 0], [0, 10], [90, 0]]));
    expect(r.status).toBe(CONFIRM_STATUS.Rejected);
    if (r.status === CONFIRM_STATUS.Rejected) expect(r.rejection.kind).toBe(SHAPE_REJECT.LongEdge);
  });

  it('一周しない形の一直線・自己交差は、今までどおりその理由で断る', () => {
    const flat = confirmShape(withVertices(ADD_TOOL_KIND.Face, [[0, 0], [10, 0], [20, 0]]));
    expect(flat.status === CONFIRM_STATUS.Rejected && flat.rejection.kind).toBe(SHAPE_REJECT.NoArea);
    const bow = confirmShape(withVertices(ADD_TOOL_KIND.Face, [[0, 0], [20, 20], [20, 0], [0, 20]]));
    expect(bow.status === CONFIRM_STATUS.Rejected && bow.rejection.kind).toBe(SHAPE_REJECT.SelfIntersecting);
  });
});
