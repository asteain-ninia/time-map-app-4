// U30 結合 — reparentByContainment 境界堅牢包含 (bughunt2 回帰).
//
// バグハント2回目 発見の固定化: merge/proposal.ts の reparentByContainment は
// alignedRingContains という inner[0] の単一頂点プローブで包含を判定していた。量子化後、
// ドーナツ状 union の穴リング先頭頂点はシーム接合や共有辺で外環境界線上へ落ちやすく、そこ
// では pointInPolygon が Boundary (≠ Inside) を返すため、本当に入れ子の穴を「非包含」と
// 誤判定していた。誤判定すると穴が createTerritoryRing で最上位領土へ降格され (片落とし
// 禁止分岐)、交互不変条件 (FR-24 領土→穴→領土→…) が崩れ、isAlternationValid が false に
// なって LeafOnly 結合が kind 'hierarchy' / MSG_MERGE_INTERNAL で不当に拒否されていた。
//
// 修正で alignedRingContains は geometry の境界堅牢な ringStrictlyContains へ委譲する
// (単一の真実源, knife/proposal.ts と promotion/direct-domain.ts と同一)。本テストはまさに
// その「穴の先頭頂点が外環境界線上に乗る」ケースを実証する。boolean-op による頂点再並びに
// 依存しないよう、整列済みリングから直接 Shape を組む段 (結合も分割・穴あけと同じ
// piece-vertices.ts の buildPieceShape) を呼び出して決定的に検証する (sibling の
// direct-domain.test.ts が buildDirectDomainShape を直接叩くのと同じ構成)。

import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import {
  POINT_LOCATION,
  pointInPolygon,
  type GeoMultiPolygon,
} from '../geometry/index';
import { asFeatureId, asRingId, asVertexId, type RingId, type VertexId, type ShapeToolIdPorts } from '../ids';
import { buildPieceShape, createVertexPool } from '../piece-vertices';
import { isAlternationValid, RING_KIND } from '../ring';
import { EMPTY_VERTEX_SEED } from '../vertex-reuse';


const c = createCoordinate;

function makeIdPorts(): ShapeToolIdPorts {
  let f = 0;
  let v = 0;
  let r = 0;
  return {
    nextFeatureId: () => asFeatureId(`rp-f-${f++}`),
    nextVertexId: (): VertexId => asVertexId(`rp-v-${v++}`),
    nextRingId: (): RingId => asRingId(`rp-r-${r++}`),
  };
}

describe('U30 結合 — reparentByContainment 境界頂点の穴 (bughunt2 回帰)', () => {
  it('穴の先頭頂点が外環の境界線上に乗っても穴として正しく親付けされ交互階層が保たれる', () => {
    // 20x20 の外周の領土に 10x10 の穴がある。穴の頂点列は、先頭 (0,5) が外周の左辺 (x=0) の上に
    // 乗るように並べてある（seam・共有辺で起こる「境界載り先頭頂点」を整数度で再現）。整数度の
    // 座標は量子化しても変わらないため、境界上に乗った状態はそのまま保たれる。
    const outer = [c(0, 0), c(20, 0), c(20, 20), c(0, 20)];
    const hole = [c(0, 5), c(10, 5), c(10, 15), c(0, 15)];

    // 前提の確認: 穴の先頭頂点は外周の境界線上にある（Inside ではなく Boundary）。これが、以前の
    // inner[0] の 1 頂点だけで判定する処理で誤判定が起きていた条件である。
    expect(pointInPolygon(hole[0]!, [outer])).toBe(POINT_LOCATION.Boundary);

    // ドーナツ (外環 + 穴) を 1 ポリゴンとして渡す。整列はこの段の内部で共通アンカーへ
    // 巻き上げ済み。
    const mp: GeoMultiPolygon = [[outer, hole]];

    const built = buildPieceShape(mp, makeIdPorts(), createVertexPool(), EMPTY_VERTEX_SEED);
    const rings = built.shape.rings;

    const territories = rings.filter((r) => r.kind === RING_KIND.Territory);
    const holes = rings.filter((r) => r.kind === RING_KIND.Hole);

    // 修正前は穴が top-level の領土へ誤って昇格して territories=2 / holes=0 になり、交互不変条件が
    // 崩れていた。修正後はちょうど領土 1・穴 1 になる。
    expect(territories).toHaveLength(1);
    expect(holes).toHaveLength(1);

    // 穴はその外環を親に持つ (孤立穴の領土降格ではない)。
    const territory = territories[0]!;
    const punched = holes[0]!;
    expect(territory.parentRingId).toBeUndefined();
    expect(punched.parentRingId).toBe(territory.id);

    // FR-24 交互不変条件が成立する (= LeafOnly 結合が 'hierarchy'/MSG_MERGE_INTERNAL で
    // 不当に拒否されない)。修正前はここが false になり結合全体が拒否されていた。
    expect(isAlternationValid(built.shape)).toBe(true);
  });

  it('境界堅牢化は正当な「親なし」判定を壊さない: 互いに素な 2 外環は両方 top-level 領土', () => {
    // 包含関係のない 2 つの外周の領域は、どちらも親を持たず 2 つの top-level の領土になる（飛び地。
    // 片方を落とさない）。境界上の判定に強い条件式が、包含関係にない状態を正しく保つことを
    // 確認する。
    const pieceA = [c(0, 0), c(10, 0), c(10, 10), c(0, 10)];
    const pieceB = [c(50, 0), c(60, 0), c(60, 10), c(50, 10)];
    const mp: GeoMultiPolygon = [[pieceA], [pieceB]];

    const built = buildPieceShape(mp, makeIdPorts(), createVertexPool(), EMPTY_VERTEX_SEED);
    const rings = built.shape.rings;

    expect(rings).toHaveLength(2);
    expect(rings.every((r) => r.kind === RING_KIND.Territory)).toBe(true);
    expect(rings.every((r) => r.parentRingId === undefined)).toBe(true);
    expect(isAlternationValid(built.shape)).toBe(true);
  });
});
