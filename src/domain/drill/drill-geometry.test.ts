// U27 — drill geometry tests (受け入れ基準 1 / 5 / 6 / 7 / 8 / 10).

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { difference, union, isOk, type GeoMultiPolygon } from '../geometry/index';
import { RING_KIND } from '../ring';
import { timePointYear } from '../time/time-point';
import { DRILL_STATUS, drillRegion } from './drill';
import {
  checkDrillable,
  DRILL_CHECK_STATUS,
  DRILL_REJECT,
} from './drill-geometry';
import {
  aggregate,
  bowTieRegion,
  centralRegion,
  escapingRegion,
  freshIdPorts,
  squareLeaf,
  unitSquare,
} from './fixtures';

/** Total positive area of a multi-polygon (outer − holes). */
function area(mp: GeoMultiPolygon): number {
  let total = 0;
  for (const poly of mp) {
    poly.forEach((ring, i) => {
      let sum = 0;
      const n = ring.length;
      for (let k = 0; k < n; k += 1) {
        const a = ring[k]!;
        const b = ring[(k + 1) % n]!;
        sum += a.lon * b.lat - b.lon * a.lat;
      }
      const ringArea = Math.abs(sum) / 2;
      total += i === 0 ? ringArea : -ringArea;
    });
  }
  return total;
}

describe('checkDrillable — 妥当性検証 (受け入れ6 / 7)', () => {
  it('集約地物は拒否される (FR-35 / 受け入れ7)', () => {
    const { store } = unitSquare();
    const res = checkDrillable(aggregate(), store, centralRegion());
    expect(res.status).toBe(DRILL_CHECK_STATUS.NotDrillable);
    if (res.status === DRILL_CHECK_STATUS.NotDrillable) {
      expect(res.reason).toBe(DRILL_REJECT.NotTerminal);
    }
  });

  it('3 頂点未満の指定領域は拒否される (受け入れ6)', () => {
    const { feature, store } = unitSquare();
    const res = checkDrillable(feature, store, [createCoordinate(3, 3), createCoordinate(7, 7)]);
    expect(res).toMatchObject({ reason: DRILL_REJECT.DegenerateRegion });
  });

  it('目盛りの上で一直線に並ぶ指定領域は面積がないとして拒否される (B409 の残り)', () => {
    // 目盛り (1e-7 度) の上ではちょうど一直線だが、倍精度の値ではわずかに外れる組。自己交差の判定は
    // 通ってしまうので、一直線の判定で先に拒否する。
    const { feature, store } = unitSquare();
    const res = checkDrillable(feature, store, [
      createCoordinate(2, 2),
      createCoordinate(2.1, 2.3),
      createCoordinate(2.3, 2.9),
    ]);
    expect(res).toMatchObject({ reason: DRILL_REJECT.NoArea });
  });

  it('倍精度でもちょうど一直線の指定領域は、自己交差とは言わず面積がないとして拒否される (B409 の残り)', () => {
    const { feature, store } = unitSquare();
    const res = checkDrillable(feature, store, [
      createCoordinate(2, 2),
      createCoordinate(4, 4),
      createCoordinate(6, 6),
    ]);
    expect(res).toMatchObject({ reason: DRILL_REJECT.NoArea });
  });

  it('目盛り 1 つ分だけ外れた細い指定領域は穴あけ可能と判定される (B409 の残り)', () => {
    const { feature, store } = unitSquare();
    const res = checkDrillable(feature, store, [
      createCoordinate(2, 2),
      createCoordinate(2.1, 2.3),
      createCoordinate(2.3, 2.9000001),
    ]);
    expect(res.status).toBe(DRILL_CHECK_STATUS.Drillable);
  });

  it('4 点が一直線に並ぶ指定領域も面積がないとして拒否される (B409 の残り)', () => {
    const { feature, store } = unitSquare();
    const res = checkDrillable(feature, store, [
      createCoordinate(2, 2),
      createCoordinate(4, 3),
      createCoordinate(6, 4),
      createCoordinate(8, 5),
    ]);
    expect(res).toMatchObject({ reason: DRILL_REJECT.NoArea });
  });

  it('全部同じ点の指定領域も面積がないとして拒否される (B409 の残り)', () => {
    const { feature, store } = unitSquare();
    const res = checkDrillable(feature, store, [
      createCoordinate(5, 5),
      createCoordinate(5, 5),
      createCoordinate(5, 5),
    ]);
    expect(res).toMatchObject({ reason: DRILL_REJECT.NoArea });
  });

  it('自己交差する指定領域は拒否される (受け入れ6)', () => {
    const { feature, store } = unitSquare();
    const res = checkDrillable(feature, store, bowTieRegion());
    expect(res).toMatchObject({ reason: DRILL_REJECT.SelfIntersecting });
  });

  it('外周境界をはみ出す指定領域は、土地の所だけをくり抜く', () => {
    const { feature, store } = unitSquare();
    const res = checkDrillable(feature, store, escapingRegion());
    expect(res.status).toBe(DRILL_CHECK_STATUS.Drillable);
    if (res.status !== DRILL_CHECK_STATUS.Drillable) return;
    expect(area(res.newRegion)).toBeCloseTo(12, 6);
    expect(area(res.holedOriginal)).toBeCloseTo(88, 6);
  });
});

// 頂点が全て対象の内部にあっても、辺が凹部（対象の外）を横切る指定領域は土地からはみ出している（bughunt#4）。
describe('checkDrillable — 辺が外周を横切る指定領域 (bughunt#4)', () => {
  // U 字形: 中央の凹部 x∈(3,7), y∈(3,10) は対象の外.
  const uShape = () =>
    squareLeaf('u', [
      createCoordinate(0, 0),
      createCoordinate(10, 0),
      createCoordinate(10, 10),
      createCoordinate(7, 10),
      createCoordinate(7, 3),
      createCoordinate(3, 3),
      createCoordinate(3, 10),
      createCoordinate(0, 10),
    ]);

  it('両腕に頂点を置き凹部を跨ぐ指定領域は、両腕の土地だけを 1 つの新しい地物にする', () => {
    const { feature, store } = uShape();
    const res = checkDrillable(feature, store, [
      createCoordinate(1, 5),
      createCoordinate(9, 5),
      createCoordinate(9, 8),
      createCoordinate(1, 8),
    ]);
    expect(res.status).toBe(DRILL_CHECK_STATUS.Drillable);
    if (res.status !== DRILL_CHECK_STATUS.Drillable) return;
    expect(res.newRegion).toHaveLength(2);
    expect(area(res.newRegion)).toBeCloseTo(12, 6);
    expect(area(res.holedOriginal)).toBeCloseTo(60, 6);
  });

  it('同じ U 字の片腕に収まる指定領域は従来どおり穴あけできる', () => {
    const { feature, store } = uShape();
    const res = checkDrillable(feature, store, [
      createCoordinate(0.5, 4),
      createCoordinate(2.5, 4),
      createCoordinate(2.5, 8),
      createCoordinate(0.5, 8),
    ]);
    expect(res.status).toBe(DRILL_CHECK_STATUS.Drillable);
    if (res.status !== DRILL_CHECK_STATUS.Drillable) return;
    expect(res.newRegion.length).toBe(1);
    expect(area(res.newRegion)).toBeCloseTo(8, 6);
  });

  it('外周に内側から接するだけの指定領域は、その全部をくり抜く', () => {
    const { feature, store } = unitSquare();
    const res = checkDrillable(feature, store, [
      createCoordinate(0, 3),
      createCoordinate(4, 3),
      createCoordinate(4, 7),
      createCoordinate(0, 7),
    ]);
    expect(res.status).toBe(DRILL_CHECK_STATUS.Drillable);
    if (res.status !== DRILL_CHECK_STATUS.Drillable) return;
    expect(area(res.newRegion)).toBeCloseTo(16, 6);
  });
});

describe('checkDrillable — 穴形成 + 新領域 (受け入れ1 / 5)', () => {
  it('内部の指定領域から穴付き原末端と新領域を算出する', () => {
    const { feature, store } = unitSquare();
    const res = checkDrillable(feature, store, centralRegion());
    expect(res.status).toBe(DRILL_CHECK_STATUS.Drillable);
    if (res.status !== DRILL_CHECK_STATUS.Drillable) return;

    // 穴付き原末端は1ピース・2リング (territory + hole).
    expect(res.holedOriginal.length).toBe(1);
    expect(res.holedOriginal[0]!.length).toBe(2);
    // 新領域は1ピース・1リング (territory only).
    expect(res.newRegion.length).toBe(1);
    expect(res.newRegion[0]!.length).toBe(1);
  });

  it('新地物の領土 == 元末端の穴 (受け入れ5: 新地物と穴の対応)', () => {
    const { feature, store } = unitSquare();
    const res = checkDrillable(feature, store, centralRegion());
    if (res.status !== DRILL_CHECK_STATUS.Drillable) throw new Error('expected drillable');

    // 新領域の面積 == くり抜いた穴の面積 ([3,7]² = 16).
    expect(area(res.newRegion)).toBeCloseTo(16, 6);

    // 元末端の元形状 == 穴付き原末端 + 新地物 (くり抜いた分が過不足なく新地物).
    const recombined = union(res.holedOriginal, res.newRegion);
    expect(isOk(recombined)).toBe(true);
    if (isOk(recombined)) {
      expect(area(recombined.result)).toBeCloseTo(100, 4); // 元の [0,10]² = 100.
    }
  });

  it('穴付き原末端の実効面積 == 元 − 穴 (100 − 16 = 84)', () => {
    const { feature, store } = unitSquare();
    const res = checkDrillable(feature, store, centralRegion());
    if (res.status !== DRILL_CHECK_STATUS.Drillable) throw new Error('expected drillable');
    expect(area(res.holedOriginal)).toBeCloseTo(84, 4);
  });
});

describe('複数片の保持 (受け入れ8 / 教訓5.1)', () => {
  it('原末端を実際に複数領土ピースへ分断する指定領域でも全片を保持する', () => {
    // 受け入れ8の固有シナリオ: a region that BRIDGES the target edge-to-edge so the
    // difference splits the surviving original into TWO separate territory pieces
    // (飛び地) — not a single piece with a hole. A full-width interior bar
    // [0,10]×[4.5,5.5] touches the left/right外周 only (no crossing/はみ出し: its
    // vertices sit on the boundary, its edge midpoints are strictly inside), so it is
    // 包含 valid, yet U06 difference necessarily returns two pieces (top + bottom).
    const { feature, store } = unitSquare();
    const bar = [
      createCoordinate(0, 4.5),
      createCoordinate(10, 4.5),
      createCoordinate(10, 5.5),
      createCoordinate(0, 5.5),
    ];
    const res = checkDrillable(feature, store, bar);
    expect(res.status).toBe(DRILL_CHECK_STATUS.Drillable);
    if (res.status !== DRILL_CHECK_STATUS.Drillable) return;

    // 飛び地分岐が実行される: the holed original is genuinely MULTIPLE pieces, each a
    // standalone territory (no piece dropped, no piece collapsed into a hole).
    expect(res.holedOriginal.length).toBeGreaterThanOrEqual(2);
    res.holedOriginal.forEach((piece) => {
      // Each surviving piece is an独立した領土 (outer ring only, ≥3 頂点).
      expect(piece.length).toBe(1);
      expect(piece[0]!.length).toBeGreaterThanOrEqual(3);
    });

    // ALL pieces contribute to area conservation (片落とし禁止): top 45 + bottom 45 +
    // carved bar 10 == 元の 100. If any piece were dropped this sum would shrink.
    const piecesArea = res.holedOriginal.reduce((acc, piece) => acc + area([piece]), 0);
    expect(piecesArea).toBeCloseTo(90, 4);
    const recombined = union(res.holedOriginal, res.newRegion);
    expect(isOk(recombined)).toBe(true);
    if (isOk(recombined)) expect(area(recombined.result)).toBeCloseTo(100, 4);
  });

  it('proposal 側で複数領土ピースが個別の領土リングとして materialise される (受け入れ8)', () => {
    // The geometry's multi-piece飛び地 must survive into the assembled proposal as
    // SEPARATE territory rings — nestRingsByContainment must NOT fold them into one
    // another (top-level outer pieces have no container ⇒ each stays a territory).
    const { feature, store } = unitSquare();
    const bar = [
      createCoordinate(0, 4.5),
      createCoordinate(10, 4.5),
      createCoordinate(10, 5.5),
      createCoordinate(0, 5.5),
    ];
    const drilled = drillRegion({
      target: feature,
      store,
      region: bar,
      editBaseTime: timePointYear(1500),
      newProperties: {
        attributes: createBasicAttributes('新地物', 1500, 1600),
        color: createColorInfo(true, '#abc', '#0f0', '#000'),
      },
      ids: freshIdPorts(),
    });
    expect(drilled.status).toBe(DRILL_STATUS.Drilled);
    if (drilled.status !== DRILL_STATUS.Drilled) return;
    const { proposal } = drilled;

    // Both飛び地 survive as territory rings on the holed original (no hole rings: the
    // bridge produced two disjoint territories, not a territory-with-hole).
    const holedRings = proposal.holedShape.rings;
    const territories = holedRings.filter((r) => r.kind === RING_KIND.Territory);
    expect(territories.length).toBeGreaterThanOrEqual(2);
    expect(holedRings.every((r) => r.kind === RING_KIND.Territory)).toBe(true);
  });

  it('差演算結果の全リングが原形状の再構成に寄与する', () => {
    const { feature, store } = unitSquare();
    const res = checkDrillable(feature, store, centralRegion());
    if (res.status !== DRILL_CHECK_STATUS.Drillable) throw new Error('drillable');
    // The carved region differenced back out of the original equals the holed shape.
    const back = difference(
      [[[createCoordinate(0, 0), createCoordinate(10, 0), createCoordinate(10, 10), createCoordinate(0, 10)]]],
      res.newRegion,
    );
    expect(isOk(back)).toBe(true);
    if (isOk(back)) expect(area(back.result)).toBeCloseTo(area(res.holedOriginal), 4);
  });
});

// --- 1 辺で経度 180 度以上を渡る辺 (N-51 / 技術方針 §6.8) --------------------
//
// 保存形式は「隣り合う頂点は最短方向で繋がっている」と仮定して経度を連続量へ戻すので、
// 1 辺で 180 度以上を渡る形は保存して読み直すと必ず別の形になる。追加の道具では既に
// 断っているので、穴あけでも同じ関門を通す (増分 3 の手直し / 教訓 5.29 単一真実源)。

/** 横に長いが 1 辺はどれも 90 度以下 ―― それ自体は保存できる面。 */
function wideLeaf() {
  return squareLeaf('wide', [
    createCoordinate(-170, 0),
    createCoordinate(-90, 0),
    createCoordinate(0, 0),
    createCoordinate(90, 0),
    createCoordinate(170, 0),
    createCoordinate(170, 10),
    createCoordinate(90, 10),
    createCoordinate(0, 10),
    createCoordinate(-90, 10),
    createCoordinate(-170, 10),
  ]);
}

/** 穴あけの提案を組み、穴をあけた元の面と新しい地物が引く頂点の id を全部集める。 */
function drillProposalVertexIds(
  feature: ReturnType<typeof squareLeaf>['feature'],
  store: ReturnType<typeof squareLeaf>['store'],
  region: readonly ReturnType<typeof createCoordinate>[],
): ReadonlySet<string> {
  const drilled = drillRegion({
    target: feature,
    store,
    region,
    editBaseTime: timePointYear(1500),
    newProperties: {
      attributes: createBasicAttributes('新地物', 1500, 1600),
      color: createColorInfo(true, '#abc', '#0f0', '#000'),
    },
    ids: freshIdPorts(),
  });
  if (drilled.status !== DRILL_STATUS.Drilled) throw new Error('穴をあけられない');
  const { proposal } = drilled;
  const shapes = [proposal.holedShape, proposal.newFeature.shape];
  return new Set(shapes.flatMap((s) => s.rings.flatMap((r) => r.vertexIds.map(String))));
}

/**
 * 緯度 -90 の行を通って経度 -180..179 を一周する面（実データの area-188 の形）。南の行は 90 度ごとの
 * 頂点で戻るので、1 辺はどれも 90 度以下。面積は北の折れ線と緯度 -90 の間の台形 4 つ。
 */
function polarCapLeaf() {
  return squareLeaf('pole', [
    createCoordinate(-180, -70),
    createCoordinate(-90, -65),
    createCoordinate(0, -70),
    createCoordinate(90, -65),
    createCoordinate(179, -70),
    createCoordinate(179, -90),
    createCoordinate(90, -90),
    createCoordinate(0, -90),
    createCoordinate(-90, -90),
    createCoordinate(-180, -90),
  ]);
}
const POLAR_CAP_AREA = (90 * 45) / 2 * 3 + (89 * 45) / 2;

describe('checkDrillable — 集合演算が消した一直線上の頂点を挿し直し、長い辺を作らない (N-51・B273)', () => {
  it('横長の面に穴をあけても、外周が 1 本の長い辺に化けず、形と頂点の id が残る', () => {
    // 集合演算は一直線上に並ぶ途中の頂点を削除し、穴と関係のない上下の外周を−170°→170° の 1
    // 本にする。元の頂点を挿入し直すので、どの辺も 90 度以下のまま。
    const { feature, store } = wideLeaf();
    const region = [
      createCoordinate(-5, 3),
      createCoordinate(5, 3),
      createCoordinate(5, 7),
      createCoordinate(-5, 7),
    ];
    const res = checkDrillable(feature, store, region);
    if (res.status !== DRILL_CHECK_STATUS.Drillable) throw new Error(res.status);
    expect(area(res.holedOriginal)).toBeCloseTo(340 * 10 - 40, 6);
    expect(area(res.newRegion)).toBeCloseTo(40, 6);
    const ids = drillProposalVertexIds(feature, store, region);
    for (const id of ['wide-v1', 'wide-v2', 'wide-v3', 'wide-v6', 'wide-v7', 'wide-v8']) {
      expect(ids.has(id)).toBe(true);
    }
  });

  it('南極点の行で世界を一周する面に、小さな四角の穴をあけられる', () => {
    const { feature, store } = polarCapLeaf();
    const region = [
      createCoordinate(0, -88),
      createCoordinate(1, -88),
      createCoordinate(1, -87),
      createCoordinate(0, -87),
    ];
    const res = checkDrillable(feature, store, region);
    if (res.status !== DRILL_CHECK_STATUS.Drillable) throw new Error(res.status);
    expect(area(res.holedOriginal)).toBeCloseTo(POLAR_CAP_AREA - 1, 6);
    expect(area(res.newRegion)).toBeCloseTo(1, 6);
    const ids = drillProposalVertexIds(feature, store, region);
    for (const id of ['pole-v6', 'pole-v7', 'pole-v8']) expect(ids.has(id)).toBe(true);
  });

  it('長い辺が穴をあけた面にしか無くても、穴の縁の上の範囲の点は両方の面に戻る（穴の縁の頂点が食い違わない）', () => {
    const { feature, store } = polarCapLeaf();
    // 範囲の点 (0.5,-88) は南の縁の途中にある。新しい面には長い辺が無い。
    const region = [
      createCoordinate(0, -88),
      createCoordinate(0.5, -88),
      createCoordinate(1, -88),
      createCoordinate(1, -87),
      createCoordinate(0, -87),
    ];
    const res = checkDrillable(feature, store, region);
    if (res.status !== DRILL_CHECK_STATUS.Drillable) throw new Error(res.status);
    for (const mp of [res.holedOriginal, res.newRegion]) {
      const has = mp.some((poly) => poly.some((ring) => ring.some((p) => p.lon === 0.5 && p.lat === -88)));
      expect(has).toBe(true);
    }
  });

  it('格子の上でちょうど 180 度になる辺は、浮動小数の差が 180 をわずかに下回っても長い辺として断る', () => {
    // 経度 80〜430°（緯度 0〜10°）の面。上下の辺の 170・260・350° に途中の頂点がある（保存は畳んだ値）。
    // 範囲の最後の点は集合演算で 269.9° に丸まり、閉じる辺 89.9°→269.9° は格子の上でちょうど 180 度になる。
    // ところが 269.9 − 89.9 は 179.99999999999997 なので、度の差で比べると通ってしまっていた（GPT の審査）。
    const { feature, store } = squareLeaf('turn', [
      createCoordinate(80, 0),
      createCoordinate(170, 0),
      createCoordinate(-100, 0),
      createCoordinate(-10, 0),
      createCoordinate(70, 0),
      createCoordinate(70, 10),
      createCoordinate(-10, 10),
      createCoordinate(-100, 10),
      createCoordinate(170, 10),
      createCoordinate(80, 10),
    ]);
    const res = checkDrillable(feature, store, [
      createCoordinate(89.9, 5),
      createCoordinate(249.9, 2),
      createCoordinate(419.9, 5),
      createCoordinate(269.89999996, 8),
    ]);
    expect(res.status).toBe(DRILL_CHECK_STATUS.NotDrillable);
    if (res.status === DRILL_CHECK_STATUS.NotDrillable) expect(res.reason).toBe(DRILL_REJECT.DrawnLongEdge);
  });

  it('日付変更線をまたぐ普通の面に穴をあけるのは断られない (誤爆防止)', () => {
    // 代表値では 160° の隣に −170° が来る面。連続経度では [160,190] の幅 30 度の面で、長い辺は 1
    // 本もない。折り返した値のまま計算すると 330 度に見えてしまうので、この形が正しく
    // 処理されることをテストで担保する（long-edge.ts の「入力は連続経度」の契約）。
    const { feature, store } = squareLeaf('seam', [
      createCoordinate(160, 0),
      createCoordinate(-170, 0),
      createCoordinate(-170, 10),
      createCoordinate(160, 10),
    ]);
    const res = checkDrillable(feature, store, [
      createCoordinate(175, 3),
      createCoordinate(-175, 3),
      createCoordinate(-175, 7),
      createCoordinate(175, 7),
    ]);
    expect(res.status).toBe(DRILL_CHECK_STATUS.Drillable);
  });
});
