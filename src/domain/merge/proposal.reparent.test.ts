// 穴の先頭の頂点が外周の上に乗っていても、穴を外周の中の輪として扱うこと。
//
// 集合演算が返す穴は、先頭の頂点が継ぎ目や共有する辺で外周の上に乗ることがある。先頭の 1 点だけで
// 内外を決めると、穴が最上位の領土になり、領土と穴の交互の並び（FR-24）が崩れて結合が断られる。
// 集合演算が返す頂点の並びに頼らないように、輪から直接、形を組む段（結合・分割・穴あけが使う
// piece-vertices.ts の buildPieceShape）を呼び出す。

import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import {
  POINT_LOCATION,
  pointInPolygon,
  type GeoMultiPolygon,
} from '../geometry/index';
import { buildPieceShape, createVertexPool } from '../piece-vertices';
import { isAlternationValid, RING_KIND } from '../ring';
import { EMPTY_VERTEX_SEED } from '../vertex-reuse';

import { makeIdPorts } from './fixtures';

const c = createCoordinate;

describe('外周の上に先頭の頂点が乗る穴', () => {
  it('穴の先頭頂点が外環の境界線上に乗っても穴として正しく親付けされ交互階層が保たれる', () => {
    // 20x20 の外周の領土に 10x10 の穴がある。穴の頂点列は、先頭 (0,5) が外周の左辺 (x=0) の上に
    // 乗るように並べてある（seam・共有辺で起こる「境界載り先頭頂点」を整数度で再現）。整数度の
    // 座標は量子化しても変わらないため、境界上に乗った状態はそのまま保たれる。
    const outer = [c(0, 0), c(20, 0), c(20, 20), c(0, 20)];
    const hole = [c(0, 5), c(10, 5), c(10, 15), c(0, 15)];

    // 前提の確認: 穴の先頭頂点は外周の境界線上にある（Inside ではなく Boundary）。
    expect(pointInPolygon(hole[0]!, [outer])).toBe(POINT_LOCATION.Boundary);

    // ドーナツ (外環 + 穴) を 1 ポリゴンとして渡す。整列はこの段の内部で共通アンカーへ
    // 巻き上げ済み。
    const mp: GeoMultiPolygon = [[outer, hole]];

    const built = buildPieceShape(mp, makeIdPorts(), createVertexPool(), EMPTY_VERTEX_SEED);
    const rings = built.shape.rings;

    const territories = rings.filter((r) => r.kind === RING_KIND.Territory);
    const holes = rings.filter((r) => r.kind === RING_KIND.Hole);

    expect(territories).toHaveLength(1);
    expect(holes).toHaveLength(1);

    // 穴はその外環を親に持つ (孤立穴の領土降格ではない)。
    const territory = territories[0]!;
    const punched = holes[0]!;
    expect(territory.parentRingId).toBeUndefined();
    expect(punched.parentRingId).toBe(territory.id);

    // FR-24 の交互の並びが成り立つ。崩れると、結合全体が断られる。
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
