// U06 の演算後における不変条件の再検査（技術方針 R2 の防御層の後半）。
// `polygon-clipping` から返されたマルチポリゴンをドメインへ戻す前に、このアプリのドメイン不変条件を
// 満たすか再び検証する。違反があっても例外は投げず、無視もしない。
// 呼び出し側には理由付きの判別共用体の拒否結果を返す（./boolean-ops を参照）。
// これにより FR-32 および FR-25 禁止条件を例外ではなくテスト可能な戻り値として扱える（仕様 §実装
// 方針「結果型の設計（判別共用体）」、教訓 5.26）。
//
// 強制する不変条件（受け入れ基準 2）:
// - すべてのリングが 3 頂点以上を持つこと。
// - 量子化後のリングに長さ 0 の辺が無いこと。
// - 量子化の座標の格子上で全頂点が同一直線上に並ぶリングが無いこと（面積を持たないため。B409）。
// - どのリングも自己交差しないこと。
// - 領土リングと穴リングの階層が整合していること。各ポリゴン片の穴リングが外周の内側に
//   収まっていることを検証する。結果はポリゴン片ごとに外周と穴の平坦なリストになるため、
//   穴が浮いたリングになっていないことを確認する。
//
// 純粋関数であり、引数の変更や副作用は行わない。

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
   * リングの全頂点が量子化の座標の格子上で 1 本の直線上にあり、面積を囲めない（B409）。
   * SelfIntersection とは別の種別にしている。格子上で同一直線上の点でも浮動小数点座標ではわずかに
   * 直線から外れるため、浮動小数点での自己交差検査をすり抜けることがある。
   * また、自己交差検査で検出されたとしても「自己交差」という分類は不正確であり、
   * 実態は面積が無いことにある。集合演算の出口ではこの検査の前にそうしたリングを除外する
   * （./boolean-ops）。この種別は、分割の復元などこの検査を直接呼ぶ呼び出し側に返される。
   */
  CollinearRing: 'collinear-ring',
  /** リングが自己交差している（単純でない）。 */
  SelfIntersection: 'self-intersection',
  /** 穴リングがそのポリゴンの外周の内側に収まっていない。 */
  HoleNotContained: 'hole-not-contained',
  /** ポリゴン片に外周リングが無い。 */
  MissingOuterRing: 'missing-outer-ring',
  /**
   * 別々のポリゴン片の外周どうしが重なっている、または同じポリゴン内の 2 つの穴リングどうしが
   * 重なっている。マルチポリゴン型の契約（types.ts）では、ポリゴン片どうしが互いに
   * 重ならないことと、穴どうしが重ならないことを要求している。
   * 重なりがある場合は、計算ライブラリまたは手作業の編集によって矛盾したマルチポリゴンが
   * 作られたことを意味する。
   */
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
  /**
   * 関係に関する違反（OverlappingPieces）で関与する 2 つ目のポリゴン片とリングのインデックス。
   * 単一リングの違反では省略される。
   */
  readonly otherPolygonIndex?: number;
  readonly otherRingIndex?: number;
}

function checkRing(ring: GeoRing): InvariantViolationKind | undefined {
  if (ring.length < 3) return INVARIANT_VIOLATION.TooFewVertices;
  if (ringHasZeroLengthEdge(ring)) return INVARIANT_VIOLATION.ZeroLengthEdge;
  // 自己交差検査より先に同一直線判定を行う（B409）。同一直線上のリングは自分自身の上に
  // 折り返すため、浮動小数点座標がちょうど直線上にある場合は自己交差検査にも引っかかるが、
  // 報告すべき本質は面積が無いことである。また、格子上で同一直線上の点は浮動小数点ではわずかに
  // 直線からずれるため、この判定が無いと有効なポリゴン片や穴として通過してしまう。
  if (ringIsCollinear(ring)) return INVARIANT_VIOLATION.CollinearRing;
  if (ringSelfIntersects(ring)) return INVARIANT_VIOLATION.SelfIntersection;
  return undefined;
}

/**
 * 2 つの外接矩形が面積を共有するか判定する。境界での接触だけでは共有とみなさない。
 * 土地も重ならない。
 */
function boxesShareArea(a: CellBox, b: CellBox): boolean {
  return a.west < b.east && b.west < a.east && a.south < b.north && b.south < a.north;
}

/**
 * 演算結果のマルチポリゴン全体を検証し、違反の一覧を返す。空配列なら有効である。
 * すべてのポリゴン片とすべてのリングを検査し、省略しない（教訓 5.1）。
 * 空のマルチポリゴンは有効とする（教訓 5.18。空の結果も正しい値である）。
 *
 * 各リングの構造検査（`checkRing`。O(n²) の自己交差検査を含む）は 1 回だけ計算してキャッシュし、
 * 包含検査と重なり検査で再利用する（Codex の性能指摘に対応。
 * 以前はリングごとに 2 回または 3 回実行していた）。
 */
export function checkMultiPolygonInvariants(mp: GeoMultiPolygon): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  // ポリゴン片とリングごとの構造検査結果のキャッシュ。1 回だけ計算する。
  const ringStatus: (InvariantViolationKind | undefined)[][] = [];
  // リングどうしの関係は保存用の座標の格子の整数値で比較する（./ring-relation）。
  // 比較する相手があるときだけ変換する。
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

    // 包含検査。各穴リング（インデックス 1 以上）は外周の内側に収まっていなければならない。
    // 外周自体が正常な場合のみ実行する。自己交差する外周に対する包含判定は意味を
    // 持たないためである。キャッシュしたリングの検査結果を再利用する。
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
 * 別々のポリゴン片のうち、領土部分が重なり合う組を検出する。先に外周の外接矩形で絞り込む。
 * {@link landsOverlap} は穴を考慮するため、別のポリゴン片の穴の内側に入れ子になった外周リングを持つ
 * 正当な飛び地（types.ts を参照）は違反として検出されない。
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
