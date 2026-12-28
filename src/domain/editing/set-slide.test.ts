// N725-9 集合デルタ拘束 — constrainSetSlide の不変条件 (FR-80 × FR-28 / FR-89).
//
// 裁定 (2026-07-25):「方向は主頂点、量は集合の交叉」。主頂点は今日どおり滑走してジェスチャ
// ベクトル d を決め、随伴は d のスカラー縮小しか要求できない。ここで固定するのは
//   P1 随伴ゼロなら constrainSlide と完全同値 (最強の非退行ゲート)
//   P2 剛体性 (全移動頂点が同一デルタ)
//   P3 排他 (どの移動頂点も静止末端の strict 内部に入らない)
//   P4 単調性 (随伴を増やすとスケールは単調非増加)
//   P5 変位ゼロなら滑走報告なし
//   P7 サブグリッド摂動でも偽衝突・固着が出ない
//   P8 ±360 シームで主頂点と随伴が引き裂かれない

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  constrainSetSlide,
  constrainSlide,
  setDeltaAdmitsSnap,
  type BoundaryEdge,
  type CandidateTerminal,
  type MovingVertexConstraint,
  type ParentContainment,
} from './slide';
import { coord } from './fixtures';
import { pointInPolygon, POINT_LOCATION } from '../geometry/predicates';
import type { GeoPolygon } from '../geometry/types';
import type { WorldCoordinate } from '../coordinate';

/** A terminal occupying lon [10,14] × lat [0,4], with its four ring edges. */
function squareAt(id: string, ox: number, oy: number, size = 4): {
  polygon: GeoPolygon;
  edges: BoundaryEdge[];
  candidate: CandidateTerminal;
} {
  const polygon: GeoPolygon = [
    [coord(ox, oy), coord(ox + size, oy), coord(ox + size, oy + size), coord(ox, oy + size)],
  ];
  const ring = polygon[0]!;
  const edges: BoundaryEdge[] = ring.map((a, i) => ({
    featureId: id,
    edgeKey: `r:${i}`,
    a,
    b: ring[(i + 1) % ring.length]!,
  }));
  return { polygon, edges, candidate: { featureId: id, polygon } };
}

const WALL = squareAt('WALL', 10, 0);

function companion(
  from: WorldCoordinate,
  edges: readonly BoundaryEdge[] = [],
  candidates: readonly CandidateTerminal[] = [],
  containment?: ParentContainment,
): MovingVertexConstraint {
  return containment === undefined
    ? { vertexId: `c@${from.lon},${from.lat}`, from, edges, candidates }
    : { vertexId: `c@${from.lon},${from.lat}`, from, edges, candidates, containment };
}

// ---------------------------------------------------------------------------
// P1 — 随伴ゼロなら constrainSlide と完全同値
// ---------------------------------------------------------------------------

describe('P1 随伴なしの constrainSetSlide は constrainSlide と一致する (完全非退行)', () => {
  it('ランダム入力で position / boundaries / collided がビット単位で一致する', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -20, max: 20, noNaN: true }),
        fc.double({ min: -20, max: 20, noNaN: true }),
        fc.double({ min: -20, max: 20, noNaN: true }),
        fc.double({ min: -20, max: 20, noNaN: true }),
        (sx, sy, tx, ty) => {
          const input = {
            start: coord(sx, sy),
            target: coord(tx, ty),
            edges: WALL.edges,
            candidates: [WALL.candidate],
          };
          const single = constrainSlide(input);
          const set = constrainSetSlide({ ...input, primaryFrom: input.start, companions: [] });
          expect(set.position.lon).toBe(single.position.lon);
          expect(set.position.lat).toBe(single.position.lat);
          expect(set.collided).toBe(single.collided);
          expect(set.boundaries).toEqual(single.boundaries);
          expect(set.retracted).toBe(false);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('随伴が存在しても誰も障害物に触れなければ主頂点の結果はそのまま (量子化もしない)', () => {
    const target = coord(3.123456789, 1.987654321);
    const single = constrainSlide({
      start: coord(0, 0),
      target,
      edges: WALL.edges,
      candidates: [WALL.candidate],
    });
    const set = constrainSetSlide({
      start: coord(0, 0),
      target,
      edges: WALL.edges,
      candidates: [WALL.candidate],
      primaryFrom: coord(0, 0),
      companions: [companion(coord(0, 20))], // 障害物から遠い
    });
    expect(set.position.lon).toBe(single.position.lon);
    expect(set.position.lat).toBe(single.position.lat);
    expect(set.retracted).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// P2 / P3 — 剛体性と排他
// ---------------------------------------------------------------------------

describe('P2/P3 随伴が壁に阻まれると集合ごと縮む', () => {
  it('随伴の障害物が集合全体のデルタを縮め、全員が同一ベクトルで動く', () => {
    // 随伴 (8,2) は東へ 4 動くと WALL(10..14) の内部。壁の左辺 lon=10 で t=0.5。
    const r = constrainSetSlide({
      start: coord(0, 20),
      target: coord(4, 20),
      edges: [],
      candidates: [],
      primaryFrom: coord(0, 20),
      companions: [companion(coord(8, 2), WALL.edges, [WALL.candidate])],
    });
    expect(r.retracted).toBe(true);
    expect(r.delta.dLon).toBeCloseTo(2, 9);
    expect(r.delta.dLat).toBeCloseTo(0, 9);
    expect(r.position.lon).toBeCloseTo(2, 9);
    // P3: 随伴の最終位置は壁の strict 内部ではない。
    const moved = { lon: 8 + r.delta.dLon, lat: 2 + r.delta.dLat };
    expect(pointInPolygon(moved, WALL.polygon)).not.toBe(POINT_LOCATION.Inside);
    // P2: 主頂点と随伴の変位は同一ベクトル。
    expect(r.position.lon - 0).toBeCloseTo(r.delta.dLon, 12);
  });

  it('複数の随伴があれば最も厳しいものが勝つ (交叉 = min)', () => {
    const near = squareAt('NEAR', 9, 0);
    const r = constrainSetSlide({
      start: coord(0, 20),
      target: coord(4, 20),
      edges: [],
      candidates: [],
      primaryFrom: coord(0, 20),
      companions: [
        companion(coord(8, 2), WALL.edges, [WALL.candidate]), // 2.0 まで
        companion(coord(8, 2.5), near.edges, [near.candidate]), // 1.0 まで
      ],
    });
    expect(r.delta.dLon).toBeCloseTo(1, 9);
  });

  it('随伴が既に壁に接していて 1 ミリも動けないならデルタはゼロ、滑走報告もしない (P5)', () => {
    // 随伴を壁の左辺のちょうど上（境界上 = 合法）に置く。東へ 2 動くと壁の厳密な内部に入るので、
    // 許容スカラーは 0 になり、集合ごと 1 ミリも動けない。
    const r = constrainSetSlide({
      start: coord(0, 20),
      target: coord(2, 20),
      edges: [],
      candidates: [],
      primaryFrom: coord(0, 20),
      companions: [companion(coord(10, 2), WALL.edges, [WALL.candidate])],
    });
    expect(r.delta).toEqual({ dLon: 0, dLat: 0 });
    expect(r.collided).toBe(false);
    expect(r.boundaries).toEqual([]);
    expect(r.position).toEqual(coord(0, 20));
  });

  it('引き戻しの原因になった境界が boundaries に載る (強調表示の材料)', () => {
    const r = constrainSetSlide({
      start: coord(0, 20),
      target: coord(4, 20),
      edges: [],
      candidates: [],
      primaryFrom: coord(0, 20),
      companions: [companion(coord(8, 2), WALL.edges, [WALL.candidate])],
    });
    expect(r.boundaries.map((b) => b.featureId)).toContain('WALL');
  });
});

// ---------------------------------------------------------------------------
// P4 — 単調性
// ---------------------------------------------------------------------------

describe('P4 随伴を増やしてもスケールは単調非増加', () => {
  it('随伴の追加が移動量を増やすことはない', () => {
    fc.assert(
      fc.property(fc.double({ min: 0.1, max: 8, noNaN: true }), (dx) => {
        const base = {
          start: coord(0, 20),
          target: coord(dx, 20),
          edges: [] as BoundaryEdge[],
          candidates: [] as CandidateTerminal[],
          primaryFrom: coord(0, 20),
        };
        const few = constrainSetSlide({
          ...base,
          companions: [companion(coord(8, 2), WALL.edges, [WALL.candidate])],
        });
        const more = constrainSetSlide({
          ...base,
          companions: [
            companion(coord(8, 2), WALL.edges, [WALL.candidate]),
            companion(coord(8.5, 2), WALL.edges, [WALL.candidate]),
          ],
        });
        expect(more.delta.dLon).toBeLessThanOrEqual(few.delta.dLon + 1e-12);
      }),
      { numRuns: 200 },
    );
  });
});

// ---------------------------------------------------------------------------
// FR-89 — 随伴の親領域包含
// ---------------------------------------------------------------------------

describe('FR-89 随伴が親領域から出るなら集合ごと親境界で止まる', () => {
  const parent = squareAt('PARENT', 0, 0, 30);
  const containment: ParentContainment = {
    featureId: 'PARENT',
    polygon: parent.polygon,
    edges: parent.edges,
  };

  it('外周に近い随伴が外へ出るドラッグはデルタが縮む', () => {
    const r = constrainSetSlide({
      start: coord(5, 5),
      target: coord(10, 5),
      edges: [],
      candidates: [],
      primaryFrom: coord(5, 5),
      companions: [companion(coord(28, 5), [], [], containment)],
    });
    expect(r.delta.dLon).toBeCloseTo(2, 7);
    expect(r.retracted).toBe(true);
  });

  it('親領域内に収まるなら何も起きない', () => {
    const r = constrainSetSlide({
      start: coord(5, 5),
      target: coord(6, 5),
      edges: [],
      candidates: [],
      primaryFrom: coord(5, 5),
      companions: [companion(coord(20, 5), [], [], containment)],
    });
    expect(r.retracted).toBe(false);
    expect(r.position).toEqual(coord(6, 5));
  });
});

// ---------------------------------------------------------------------------
// 必須1 [HIGH] — 棄権の巻き添え + FULL デルタ親多角形 + scale>=1 バイパス
// ---------------------------------------------------------------------------

describe('必須1 親リング頂点を選択に加えても随伴の FR-28 判定が生き残る', () => {
  const OBS = squareAt('OBS', 22, 9, 2); // 静止末端 [22,24]×[9,11]

  /**
   * 穴の頂点の親は外周リング [0,0]-[30,30]。外周の O_BR(30,0) と O_TR(30,30) が選択に入っており、
   * 随伴として一緒に動く。近傍クエリはこの外周を「全移動頂点 = FULL デルタ位置」として反映する
   * （`polygon`）。そのため旧コードは、随伴 H_BR の確定済み位置 (28,10) を FULL デルタで縮んだ外周
   * [0..25] の外にあると誤認して棄権し、FR-28 も巻き添えで無効化していた。`regionAtScaledDelta` は
   * 確定済みの外周を s·d だけずらした「s 一貫」形を返す。
   */
  function holeContainment(fullDeltaLon: number): ParentContainment {
    return {
      featureId: 'OUTER',
      // 旧近傍クエリが焼き込む FULL デルタ形 (O_BR/O_TR が +fullDeltaLon)。
      polygon: [
        [
          coord(0, 0),
          coord(30 + fullDeltaLon, 0),
          coord(30 + fullDeltaLon, 30),
          coord(0, 30),
        ],
      ],
      // 静止辺だけ (左辺 O_TL→O_BL)。O_BR/O_TR に接する 3 辺は HB4-2 で落ちている。
      edges: [{ featureId: 'OUTER', edgeKey: 'parent:left', a: coord(0, 30), b: coord(0, 0) }],
      // s 一貫: committed 外周 [0..30] の右 2 頂点を offset だけ動かす。
      regionAtScaledDelta: (offset) => [
        [
          coord(0, 0),
          { lon: 30 + offset.lon, lat: 0 + offset.lat },
          { lon: 30 + offset.lon, lat: 30 + offset.lat },
          coord(0, 30),
        ],
      ],
    };
  }

  it('随伴 H_BR は obs の strict 内部に入らない (棄権の巻き添え根治・RED→GREEN)', () => {
    // 主頂点 H_BL(10,10) を西へ5。d = (-5,0)。full delta lon = -5。
    const r = constrainSetSlide({
      start: coord(10, 10),
      target: coord(5, 10),
      edges: [],
      candidates: [],
      primaryFrom: coord(10, 10),
      companions: [
        companion(coord(28, 10), OBS.edges, [OBS.candidate], holeContainment(-5)), // 穴 BR
        companion(coord(30, 0)), // 外周 BR (それ自体は無拘束)
        companion(coord(30, 30)), // 外周 TR (それ自体は無拘束)
      ],
    });
    const movedHBR = { lon: 28 + r.delta.dLon, lat: 10 + r.delta.dLat };
    // 旧コード: 棄権 → d=-5 のまま → H_BR=(23,10) が obs の strict 内部 (RED)。
    expect(pointInPolygon(movedHBR, OBS.polygon)).not.toBe(POINT_LOCATION.Inside);
    // obs 右辺 lon=24 で止まる ⇒ d=-4 (穴2頂点だけ選んだ場合と一致)。
    expect(r.delta.dLon).toBeCloseTo(-4, 7);
    expect(r.retracted).toBe(true);
  });

  it('偽ブロックしない (固着): 親外周ごと剛体移動する穴頂点は最後まで自由に動く', () => {
    // 外周 [0,0]-[10,10] の全頂点が選択に入り、穴頂点も同じ +3 で動く ⇒ 穴は常に内側。
    const movingParent: ParentContainment = {
      featureId: 'OUTER2',
      polygon: [[coord(3, 0), coord(13, 0), coord(13, 10), coord(3, 10)]], // FULL デルタ (東へ3)
      edges: [], // 全辺が移動頂点に接する = 静止辺なし
      regionAtScaledDelta: (offset) => [
        [
          { lon: 0 + offset.lon, lat: 0 + offset.lat },
          { lon: 10 + offset.lon, lat: 0 + offset.lat },
          { lon: 10 + offset.lon, lat: 10 + offset.lat },
          { lon: 0 + offset.lon, lat: 10 + offset.lat },
        ],
      ],
    };
    const r = constrainSetSlide({
      start: coord(5, 5),
      target: coord(8, 5), // 東へ3
      edges: [],
      candidates: [],
      primaryFrom: coord(5, 5),
      companions: [companion(coord(9, 5), [], [], movingParent)], // 東の縁に近い穴頂点
    });
    expect(r.retracted).toBe(false);
    expect(r.delta.dLon).toBeCloseTo(3, 9);
  });

  it('FR-89 も生きている: 親が動かない側では随伴が親境界で止まる (偽許容しない)', () => {
    // 外周は静止 (regionAtScaledDelta が offset を無視)。随伴 (28,5) が東へ出ようとする。
    const fixedParent: ParentContainment = {
      featureId: 'OUTER3',
      polygon: [[coord(0, 0), coord(30, 0), coord(30, 30), coord(0, 30)]],
      edges: [{ featureId: 'OUTER3', edgeKey: 'right', a: coord(30, 0), b: coord(30, 30) }],
      // 親頂点は選択外 = 動かない。offset を無視して committed 形を返す。
      regionAtScaledDelta: () => [[coord(0, 0), coord(30, 0), coord(30, 30), coord(0, 30)]],
    };
    const r = constrainSetSlide({
      start: coord(5, 5),
      target: coord(10, 5), // 東へ5
      edges: [],
      candidates: [],
      primaryFrom: coord(5, 5),
      companions: [companion(coord(28, 5), [], [], fixedParent)],
    });
    // 外周 lon=30 で止まる ⇒ d=+2。
    expect(r.delta.dLon).toBeCloseTo(2, 7);
    expect(r.retracted).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// P7 — サブグリッド摂動 (HB4-2 教訓 #1 と同型)
// ---------------------------------------------------------------------------

describe('P7 サブグリッド摂動で偽衝突も固着も起きない', () => {
  it('±4.9e-8 の摂動を掛けても随伴が壁を越えず、かつ前進が消えない', () => {
    const perturbations = [-4.9e-8, -1e-8, 0, 1e-8, 4.9e-8];
    for (const px of perturbations) {
      for (const py of perturbations) {
        const r = constrainSetSlide({
          start: coord(0, 20),
          target: { lon: 4 + px, lat: 20 + py },
          edges: [],
          candidates: [],
          primaryFrom: coord(0, 20),
          companions: [companion(coord(8, 2), WALL.edges, [WALL.candidate])],
        });
        const moved = { lon: 8 + r.delta.dLon, lat: 2 + r.delta.dLat };
        expect(pointInPolygon(moved, WALL.polygon)).not.toBe(POINT_LOCATION.Inside);
        // 固着しない: 壁までの 2° は必ず進める。
        expect(r.delta.dLon).toBeGreaterThan(1.9);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 必須4 [MED-6] — 解析的 firstContact が load-bearing (MUT-B 殺傷)
// ---------------------------------------------------------------------------

describe('必須4 薄い壁を随伴が「飛び越え」ても firstContact で引き戻される', () => {
  it('端点は壁の外でも、掃過セグメントが壁を貫くので delta.dLon=2 に縮む', () => {
    // 随伴 from=(8,2)・d=(+4,0)。薄い壁 [10,10.5]×[0,4]。端点 (12,2) は x=12>10.5 で壁の外
    // (= 点判定だけなら合法)。左辺 lon=10 を t=0.5 で貫くので firstContact が s=0.5 に縮める。
    // MUT-B (firstContact を undefined 固定) では端点合法のまま s=1 → 壁をトンネルして RED。
    const wall = {
      polygon: [[coord(10, 0), coord(10.5, 0), coord(10.5, 4), coord(10, 4)]] as GeoPolygon,
      edges: [
        { featureId: 'THIN', edgeKey: 'r:0', a: coord(10, 0), b: coord(10.5, 0) },
        { featureId: 'THIN', edgeKey: 'r:1', a: coord(10.5, 0), b: coord(10.5, 4) },
        { featureId: 'THIN', edgeKey: 'r:2', a: coord(10.5, 4), b: coord(10, 4) },
        { featureId: 'THIN', edgeKey: 'r:3', a: coord(10, 4), b: coord(10, 0) },
      ] as BoundaryEdge[],
    };
    const r = constrainSetSlide({
      start: coord(0, 20),
      target: coord(4, 20),
      edges: [],
      candidates: [],
      primaryFrom: coord(0, 20),
      companions: [companion(coord(8, 2), wall.edges, [{ featureId: 'THIN', polygon: wall.polygon }])],
    });
    expect(r.delta.dLon).toBeCloseTo(2, 9);
    expect(r.retracted).toBe(true);
    // 端点 (from + full delta) は確かに壁の外 (点判定だけでは素通りしてしまう配置であることの確認)。
    expect(pointInPolygon({ lon: 12, lat: 2 }, wall.polygon)).not.toBe(POINT_LOCATION.Inside);
  });
});

// ---------------------------------------------------------------------------
// P8 — ±360 シーム
// ---------------------------------------------------------------------------

describe('P8 ±360 シームでも主頂点と随伴が引き裂かれない', () => {
  it('押した点が記録と別の周（+360 度の写し）でも、返す移動量は短いほうの差 (ブランチは変わらない)', () => {
    // 記録が東経 179.9 度の主の頂点を、1 周先の写し（539.9 度）で押して、東へ 0.2 度引く。
    const r = constrainSetSlide({
      start: coord(539.9, 0),
      target: coord(540.1, 0),
      edges: [],
      candidates: [],
      primaryFrom: coord(179.9, 0),
      companions: [companion(coord(179.9, 5))],
    });
    // 実移動は +0.2° 東。障害物がないので縮まない = constrainSlide の結果そのもの。
    expect(r.retracted).toBe(false);
    expect(r.delta.dLon).toBeCloseTo(0.2, 9);
    expect(r.position.lon).toBeCloseTo(540.1, 9);
  });

  it('シーム越えで随伴が壁に当たれば、引いた向きのまま縮む (地球一周しない)', () => {
    // 随伴は (179.95, 5)。壁を (180.05..184.05) に置くと、東へ 0.2 動いたところで内部へ入る。目標は押した点と同じ
    // 連続の経度で渡す（画面の点から来る値。継ぎ目を東へ越えると 180.1 で、-179.9 には折り返されない）。折り返した
    // 目標 -179.9 は、西へ 359.8 度引いたのと同じ入力になる（B659）。
    const seamWall = squareAt('SEAM', 180.05, 3);
    const r = constrainSetSlide({
      start: coord(179.9, 0),
      target: coord(180.1, 0),
      edges: [],
      candidates: [],
      primaryFrom: coord(179.9, 0),
      companions: [companion(coord(179.95, 5), seamWall.edges, [seamWall.candidate])],
    });
    expect(r.delta.dLon).toBeGreaterThan(0);
    expect(r.delta.dLon).toBeLessThanOrEqual(0.2 + 1e-9);
    expect(Math.abs(r.delta.dLon)).toBeLessThan(180); // 地球一周ぶん飛んでいない
  });
});

// ---------------------------------------------------------------------------
// B659 — 半周を超える移動
// ---------------------------------------------------------------------------

describe('B659 半周を超える移動でも、集合は引いた向きに測る', () => {
  // 主の頂点 (0,0) と一緒に動く頂点 (0,2)。押した点と目標は連続した同じ経度（画面上の点から得られる
  // 値）。記録上の座標が押した点と別の周にある主の頂点（［180度中心］の西経の頂点）も同じ。
  it('記録が西経 170 度の主の頂点を、東経 190 度の表示で押して東へ 200 度引くとき、西の壁では止まらない', () => {
    const west = squareAt('WEST', -194, 0);
    const r = constrainSetSlide({
      start: coord(190, 0),
      target: coord(390, 0),
      edges: [],
      candidates: [],
      primaryFrom: coord(-170, 0),
      companions: [companion(coord(-170, 2), west.edges, [west.candidate])],
    });
    expect(r.retracted).toBe(false);
    expect(r.position.lon).toBe(390);
  });

  const drag = (targetLon: number, wall: ReturnType<typeof squareAt>) =>
    constrainSetSlide({
      start: coord(0, 0),
      target: coord(targetLon, 0),
      edges: [],
      candidates: [],
      primaryFrom: coord(0, 0),
      companions: [companion(coord(0, 2), wall.edges, [wall.candidate])],
    });

  it('東へ 200 度引くとき、西の壁では止まらない（反対向きに測らない）', () => {
    const r = drag(200, squareAt('WEST', -24, 0));
    expect(r.retracted).toBe(false);
    expect(r.position.lon).toBe(200);
  });

  it('西へ 200 度引くとき、東の壁では止まらない', () => {
    const r = drag(-200, squareAt('EAST', 20, 0));
    expect(r.retracted).toBe(false);
    expect(r.position.lon).toBe(-200);
  });

  it('東へ 200 度引くとき、東の壁の手前で止まる', () => {
    const r = drag(200, squareAt('EAST', 20, 0));
    expect(r.retracted).toBe(true);
    expect(r.delta.dLon).toBeCloseTo(20, 6);
    expect(r.position.lon).toBeCloseTo(20, 6);
  });

  it('西へ 200 度引くとき、西の壁の手前で止まる', () => {
    const r = drag(-200, squareAt('WEST', -24, 0));
    expect(r.retracted).toBe(true);
    expect(r.delta.dLon).toBeCloseTo(-20, 6);
    expect(r.position.lon).toBeCloseTo(-20, 6);
  });

  it('ちょうど半周（180 度）でも、引いた向きの壁で止まる', () => {
    const r = drag(180, squareAt('EAST', 20, 0));
    expect(r.retracted).toBe(true);
    expect(r.delta.dLon).toBeCloseTo(20, 6);
  });

  it('東へ 300 度引くとき、190 度先の壁の手前で止まる（止まる位置が半周を超えていても、引いた向きのまま）', () => {
    // 壁は経度 190〜194 度。壁の写しは、画面と同じに 1 周手前（-170〜-166 度）にも渡す。
    const far = squareAt('FAR', 190, 0);
    const copy = squareAt('FAR', -170, 0);
    const r = constrainSetSlide({
      start: coord(0, 0),
      target: coord(300, 0),
      edges: [],
      candidates: [],
      primaryFrom: coord(0, 0),
      companions: [companion(coord(0, 2), [...far.edges, ...copy.edges], [far.candidate, copy.candidate])],
    });
    expect(r.retracted).toBe(true);
    expect(r.position.lon).toBeCloseTo(190, 6);
    // 返す移動量は、確定が出し直すのと同じ短いほうの差（東へ 190 度は、西へ 170 度と同じ点）。
    expect(r.delta.dLon).toBeCloseTo(-170, 6);
    for (const wall of [far, copy]) {
      expect(pointInPolygon({ lon: 0 + r.delta.dLon, lat: 2 }, wall.polygon)).not.toBe(POINT_LOCATION.Inside);
      expect(pointInPolygon({ lon: 360 + r.delta.dLon, lat: 2 }, wall.polygon)).not.toBe(POINT_LOCATION.Inside);
    }
  });
});

// ---------------------------------------------------------------------------
// B984 — 着いた先も、引いた向きの周で比べる
// ---------------------------------------------------------------------------

describe('B984 半周を超えて引いた先を、反対回りの位置で比べない', () => {
  const ring = [[0, 0], [100, 0], [200, 0], [300, 0], [300, 30], [200, 30], [100, 30], [0, 30]].map(([x, y]) => coord(x!, y!));
  const parent: ParentContainment = { featureId: 'P', polygon: [ring], edges: ring.map((a, i) => ({ featureId: 'P', edgeKey: `r:${i}`, a, b: ring[(i + 1) % ring.length]! })) };
  const hole = (from: number): MovingVertexConstraint => ({ ...companion(coord(from + 5, 10)), containment: parent });
  const drag = (from: number, to: number) => constrainSetSlide({
    start: coord(from, 10), target: coord(to, 10), edges: [], candidates: [], containment: parent, primaryFrom: coord(from, 10), companions: [hole(from)],
  });

  it.each([[10, 191], [10, 260], [280, 99], [280, 30]])('親の中を %s 度から %s 度まで動ける', (from, to) => {
    const r = drag(from, to);
    expect([r.position.lon, r.retracted]).toEqual([to, false]);
  });

  it('行った先が親の外なら、親の縁で止まる', () => {
    const r = drag(10, 298);
    expect(r.position.lon).toBeCloseTo(295, 5);
    expect(r.retracted).toBe(true);
  });

  it.each([[200, true], [250, true], [294, true], [298, false]])('吸着で %s 度へ運んでよいか: %s', (to, admits) => {
    expect(setDeltaAdmitsSnap(coord(10, 10), coord(to, 10), [hole(10)], to - 10)).toBe(admits);
  });

  it('引いた先で面の中へ入る吸着は断る', () => {
    const wall = squareAt('E', 200, 8);
    expect(setDeltaAdmitsSnap(coord(0, 0), coord(202, 0), [companion(coord(0, 10), [], [wall.candidate])], 202)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// B872 — 境界の上から境界の上へ、面の中や親の外を通る移動
// ---------------------------------------------------------------------------

describe('B872 一緒に動く頂点が、境界の上から面の中や親の外を通って反対側へ抜けない', () => {
  const edgesOf = (id: string, ring: readonly WorldCoordinate[]): BoundaryEdge[] =>
    ring.map((a, i) => ({ featureId: id, edgeKey: `r:${i}`, a, b: ring[(i + 1) % ring.length]! }));
  const at = (points: readonly (readonly [number, number])[]): WorldCoordinate[] => points.map(([x, y]) => coord(x, y));
  /** 主の頂点は障害物の無い所に置き、`from` の頂点だけが面や親に当たる。 */
  const move = (d: readonly [number, number], c: MovingVertexConstraint) => constrainSetSlide({
    start: coord(0, -40), target: coord(d[0], -40 + d[1]), edges: [], candidates: [], primaryFrom: coord(0, -40), companions: [c],
  });
  const DIAMOND = at([[5, 10], [7, 8], [9, 10], [7, 12]]);
  const beside = (from: readonly [number, number], ring = DIAMOND) =>
    companion(coord(from[0], from[1]), edgesOf('A', ring), [{ featureId: 'A', polygon: [ring] }]);

  it.each([[4, 0], [5, 0], [2, 0], [1e-7, 0]])('角から面の中へ向かう移動 (%s, %s) は、動かない', (x, y) => {
    const r = move([x, y], beside([5, 10]));
    expect(r.delta).toEqual({ dLon: 0, dLat: 0 });
    expect(r.boundaries).toEqual([]);
  });

  it('面の外から来た頂点は、角で止まる', () => {
    expect(move([5, 0], beside([4, 10])).delta.dLon).toBeCloseTo(1, 7);
  });

  it('辺の途中から、向かいの辺の途中へも抜けない', () => {
    expect(move([4, 0], beside([10, 2], WALL.polygon[0] as WorldCoordinate[])).delta.dLon).toBe(0);
  });

  it.each<readonly [string, readonly [number, number], readonly [number, number]]>([
    ['角から離れる', [5, 10], [-3, 0]],
    ['角から、面の外を斜めに', [5, 10], [1, 3]],
    ['斜めの辺に沿って', [5, 10], [2, 2]],
    ['斜めの辺に沿って、辺の途中から', [6, 11], [0.5, 0.5]],
    ['辺の途中から離れる', [6, 11], [-1, 1]],
  ])('%s移動は、止めない', (_, from, d) => {
    const r = move(d, beside(from));
    expect([r.delta.dLon, r.delta.dLat]).toEqual([expect.closeTo(d[0], 7), expect.closeTo(d[1], 7)]);
    expect(r.retracted).toBe(false);
  });

  /** 上から切れ込みの入った親。切れ込みの先は (10,8)。 */
  const NOTCHED = at([[0, 0], [20, 0], [20, 20], [10.2, 20], [10.2, 12], [11, 10], [10, 8], [9, 10], [9.8, 12], [9.8, 20], [0, 20]]);
  const parentOf = (ring: readonly WorldCoordinate[]): ParentContainment => ({ featureId: 'P', polygon: [ring], edges: edgesOf('P', ring) });

  it('親の切れ込みの片方の縁から、向こうの縁へ抜けない', () => {
    expect(move([1, 0], companion(coord(9.5, 9), [], [], parentOf(NOTCHED))).delta.dLon).toBe(0);
    expect(move([-1, 0], companion(coord(9.5, 9), [], [], parentOf(NOTCHED))).delta.dLon).toBeCloseTo(-1, 7);
  });

  it('親も一緒に動くときは、途中の親の形で見る', () => {
    // 西の辺と東の辺だけが動く親。途中の点 (5,5) は、動く前の東の辺 (4) の外、動いた後の西の辺 (9) の外にある。
    const region = (dx: number): GeoPolygon => [at([[-1 + dx, 0], [4 + dx, 0], [4 + dx, 10], [-1 + dx, 10]])];
    const parent: ParentContainment = { featureId: 'P', polygon: region(10), edges: [], regionAtScaledDelta: (o) => region(o.lon) };
    const r = move([10, 0], companion(coord(0, 5), [], [], parent));
    expect(r.retracted).toBe(false);
    expect(r.delta.dLon).toBe(10);
  });

  it('吸着で全体を動かすときも、面を通り抜ける吸着は受けない', () => {
    const primary = coord(0, -40);
    expect(setDeltaAdmitsSnap(primary, coord(4, -40), [beside([5, 10])], 4)).toBe(false);
    expect(setDeltaAdmitsSnap(primary, coord(8, -40), [beside([4, 10])], 8)).toBe(false);
    expect(setDeltaAdmitsSnap(primary, coord(-3, -40), [beside([5, 10])], -3)).toBe(true);
    expect(setDeltaAdmitsSnap(primary, coord(1, -40), [beside([4, 10])], 1)).toBe(true);
  });
});
