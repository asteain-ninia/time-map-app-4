// 集合演算の結果の検査。次のことを調べ、反していれば理由を返す（例外にはしない）。
// - どの輪も頂点が 3 つ以上あり、長さ 0 の辺が無い。
// - 全部の頂点が一直線に並ぶ輪が無い。
// - 輪が自分と交わらない。
// - 穴が外周の内側にある。
// - 面どうし、穴どうしが重ならない。

import { ringHasZeroLengthEdge, ringIsCollinear, ringSelfIntersects } from './predicates';
import {
  cellRingStrictlyContains,
  landsOverlap,
  toCellPolygon,
  type CellBox,
  type CellPolygon,
} from './ring-relation';
import type { GeoMultiPolygon, GeoRing } from './types';

export const INVARIANT_VIOLATION = {
  /** リングの頂点数が 3 未満で、面積を囲めない。 */
  TooFewVertices: 'too-few-vertices',
  /** 量子化後のリングに長さ 0 の辺がある。 */
  ZeroLengthEdge: 'zero-length-edge',
  /**
   * 全部の頂点が、格子の上で一直線にある。倍精度ではわずかにずれるので、自己交差の検査では
   * 見つからないことがある。集合演算は先に取り除くので、これが返るのは、
   * 検査を直に呼んだときだけ。
   */
  CollinearRing: 'collinear-ring',
  /** リングが自己交差している（単純でない）。 */
  SelfIntersection: 'self-intersection',
  /** 穴リングがそのポリゴンの外周の内側に収まっていない。 */
  HoleNotContained: 'hole-not-contained',
  /** ポリゴン片に外周リングが無い。 */
  MissingOuterRing: 'missing-outer-ring',
  /** 面どうしの土地か、同じ面の穴どうしが重なっている。 */
  OverlappingPieces: 'overlapping-pieces',
} as const;

export type InvariantViolationKind =
  (typeof INVARIANT_VIOLATION)[keyof typeof INVARIANT_VIOLATION];

export interface InvariantViolation {
  readonly kind: InvariantViolationKind;
  /** 違反のあるポリゴン片のマルチポリゴン内でのインデックス。 */
  readonly polygonIndex: number;
  /** 違反のあるリングのポリゴン内でのインデックス（該当する場合。0 は外周）。 */
  readonly ringIndex?: number;
  /** 重なりの、もう片方の面と輪の番号。 */
  readonly otherPolygonIndex?: number;
  readonly otherRingIndex?: number;
}

function checkRing(ring: GeoRing): InvariantViolationKind | undefined {
  if (ring.length < 3) return INVARIANT_VIOLATION.TooFewVertices;
  if (ringHasZeroLengthEdge(ring)) return INVARIANT_VIOLATION.ZeroLengthEdge;
  // 自己交差より先に調べる。一直線の輪は自己交差にもなるが、直すべきなのは面積が無いこと。
  if (ringIsCollinear(ring)) return INVARIANT_VIOLATION.CollinearRing;
  if (ringSelfIntersects(ring)) return INVARIANT_VIOLATION.SelfIntersection;
  return undefined;
}

/** 2 つの外接矩形が重なるか。接するだけなら重ならない。 */
function boxesShareArea(a: CellBox, b: CellBox): boolean {
  return a.west < b.east && b.west < a.east && a.south < b.north && b.south < a.north;
}

/**
 * 形の全体を調べ、違反の一覧を返す。空なら正しい。面が無いのも正しい。輪ごとの検査は重いので、
 * 1 回だけ行って使い回す。
 */
export function checkMultiPolygonInvariants(mp: GeoMultiPolygon): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  // ポリゴン片とリングごとの構造検査結果のキャッシュ。1 回だけ計算する。
  const ringStatus: (InvariantViolationKind | undefined)[][] = [];
  // 輪どうしは、格子の整数で比べる（./ring-relation）。比べる相手があるときだけ変換する。
  const cellPolygons = mp.map((poly) => (mp.length > 1 || poly.length > 1 ? toCellPolygon(poly) : []));

  for (let p = 0; p < mp.length; p += 1) {
    const poly = mp[p];
    if (poly === undefined) {
      ringStatus.push([]);
      continue;
    }
    const statuses: (InvariantViolationKind | undefined)[] = [];
    for (let r = 0; r < poly.length; r += 1) {
      const ring = poly[r];
      const status = ring === undefined ? undefined : checkRing(ring);
      statuses.push(status);
      if (status !== undefined) {
        violations.push({ kind: status, polygonIndex: p, ringIndex: r });
      }
    }
    ringStatus.push(statuses);

    const outer = poly[0];
    if (outer === undefined) {
      violations.push({ kind: INVARIANT_VIOLATION.MissingOuterRing, polygonIndex: p });
      continue;
    }

    // 穴が外周の内側にあるか。外周が正しいときだけ調べる。
    if (statuses[0] === undefined) {
      for (let r = 1; r < poly.length; r += 1) {
        const hole = cellPolygons[p]?.[r];
        const outerCells = cellPolygons[p]?.[0];
        if (hole === undefined || outerCells === undefined || statuses[r] !== undefined) continue;
        if (!cellRingStrictlyContains(outerCells, hole)) {
          violations.push({
            kind: INVARIANT_VIOLATION.HoleNotContained,
            polygonIndex: p,
            ringIndex: r,
          });
        }
      }
    }

    // このポリゴン片内の穴リングどうしが重ならないことを検査する（穴の非重複契約）。
    checkHolesDisjoint(cellPolygons[p] ?? [], p, statuses, violations);
  }

  // 別々のポリゴン片の内部どうしが重ならないことを検査する（ポリゴン片の非重複契約）。
  checkPiecesDisjoint(cellPolygons, ringStatus, violations);

  return violations;
}

/** 1 つのポリゴン内で内部が重なり合う 2 つの穴リングを検出する。先に外接矩形で絞り込む。 */
function checkHolesDisjoint(
  poly: CellPolygon,
  polygonIndex: number,
  statuses: (InvariantViolationKind | undefined)[],
  violations: InvariantViolation[],
): void {
  for (let r = 1; r < poly.length; r += 1) {
    const hole = poly[r];
    if (hole === undefined || statuses[r] !== undefined) continue;
    const bb = hole.box;
    if (bb === undefined) continue;
    for (let s = r + 1; s < poly.length; s += 1) {
      const other = poly[s];
      if (other === undefined || statuses[s] !== undefined) continue;
      if (other.box === undefined || !boxesShareArea(bb, other.box)) continue;
      if (landsOverlap([hole], [other])) {
        violations.push({
          kind: INVARIANT_VIOLATION.OverlappingPieces,
          polygonIndex,
          ringIndex: r,
          otherPolygonIndex: polygonIndex,
          otherRingIndex: s,
        });
      }
    }
  }
}

/**
 * 土地の重なる面の組を探す。先に外接矩形で絞る。{@link landsOverlap} は穴を考えるので、
 * 穴の中の飛び地は重なりにならない。
 */
function checkPiecesDisjoint(
  mp: readonly CellPolygon[],
  ringStatus: (InvariantViolationKind | undefined)[][],
  violations: InvariantViolation[],
): void {
  // 正常な外周リングを持つポリゴン片とその外接矩形を、あらかじめ 1 回だけ計算しておく。
  const pieces: { index: number; poly: CellPolygon; box: CellBox }[] = [];
  for (let p = 0; p < mp.length; p += 1) {
    const poly = mp[p];
    const box = poly?.[0]?.box;
    if (poly === undefined || box === undefined || ringStatus[p]?.[0] !== undefined) continue;
    pieces.push({ index: p, poly, box });
  }
  for (let i = 0; i < pieces.length; i += 1) {
    const a = pieces[i]!;
    for (let j = i + 1; j < pieces.length; j += 1) {
      const b = pieces[j]!;
      if (!boxesShareArea(a.box, b.box)) continue;
      if (landsOverlap(a.poly, b.poly)) {
        violations.push({
          kind: INVARIANT_VIOLATION.OverlappingPieces,
          polygonIndex: a.index,
          ringIndex: 0,
          otherPolygonIndex: b.index,
          otherRingIndex: 0,
        });
      }
    }
  }
}

/** マルチポリゴンがすべての不変条件を満たすとき真を返す。 */
export function isMultiPolygonValid(mp: GeoMultiPolygon): boolean {
  return checkMultiPolygonInvariants(mp).length === 0;
}
