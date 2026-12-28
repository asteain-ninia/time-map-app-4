// 頂点の座標の不変条件検査（塊1a前半）。
//
// 不変条件: 同じ番号の頂点の体は、どの履歴・どの錨の頂点表にあっても同じ座標を持つ。
// 頂点不変化（動かすときに新しい番号を発行し、付け替える方式）では、この不変条件が
// 移動経路の後条件になる。本体からは呼ばない。テストの共通部品であり、移動経路の
// 後条件と食い違いの調査に使う。消す判断は、整合検査と一緒に後で判断する。
//
// 比べ方は二段で数える。最終形は表記の割れも違反（ビット単位で同じ座標であること）
// だが、いまは次の二段に分け、後条件は食い違いだけを見る:
// - 食い違い: 同じ番号が本当に別の点を持つ（`samePointKey` が違う）。比べ方は
//   引き継ぎの「動いていないか」と揃える。
// - 表記の割れ: 同じ点だが表記が違う（`coordinatesEqual` が違う。経度 180 と -180、
//   量子化の目盛りの外と上）。表記の統一は発行時の正規化の仕事であり、検査の仕事
//   ではないので、参考として一覧するだけにする。正規化が入った後に表記の割れを
//   違反へ格上げするときは、後条件の側で両方を見る形に変える。
//
// 経度 180 と -180 の割れは、現行の整合検査（`detectVertexDivergence`）では食い違い
// として報告される。この検査で表記の割れに入れることは、その報告を弱めるものでは
// ない（整合検査は変えない）。あちらは同じ歴上点の履歴間だけを見て量子化で比べる
// 検査、こちらは全履歴・全錨を見る検査で、見る範囲も比べ方も別である。

import { coordinatesEqual, type WorldCoordinate } from './coordinate';
import { samePointKey } from './geo/seam';
import { idToString, type AnchorId, type FeatureId, type VertexId } from './ids';
import type { FeatureHistory } from './persistence/serialize';
import type { TimePoint } from './time/time-point';

/** 同じ番号の体が1つ見つかった場所（その錨を持つ履歴の地物・錨・錨の開始・座標）。 */
export interface VertexCoordinateOccurrence {
  readonly featureId: FeatureId;
  readonly anchorId: AnchorId;
  readonly start: TimePoint;
  readonly coordinate: WorldCoordinate;
}

export interface VertexCoordinateDivergence {
  readonly vertexId: VertexId;
  readonly occurrences: readonly VertexCoordinateOccurrence[];
}

export interface VertexCoordinateInvariantReport {
  /** 同じ番号が本当に別の点を持つ（`samePointKey` が違う）。後条件で見るのはこちら。 */
  readonly divergences: readonly VertexCoordinateDivergence[];
  /** 同じ点だが表記が割れている（`coordinatesEqual` が違う）。参考として一覧する。 */
  readonly notationSplits: readonly VertexCoordinateDivergence[];
}

/**
 * 全履歴・全錨の頂点表に含まれるすべての実体を走査し、同じ id の実体の不一致と表記の違いを
 * 一覧にする。地物から参照されているかどうかは問わない（参照されていない実体も不変条件の対象）。
 * 同じ id・同じ表記の実体が何度現れても、見つかった場所をすべて記録する。並び順は決定的で、id の
 * 文字列順とし、見つかった場所は履歴の並び→錨の並びの順とする。暦は受け取らない（時刻の
 * 比較をしない）。
 */
export function checkVertexCoordinateInvariant(
  histories: readonly FeatureHistory[],
): VertexCoordinateInvariantReport {
  const byVertexId = new Map<VertexId, VertexCoordinateOccurrence[]>();
  for (const history of histories) {
    for (const entry of history.series.entries) {
      for (const body of entry.anchor.snapshot.vertices.byId.values()) {
        const occurrence: VertexCoordinateOccurrence = {
          featureId: history.featureId,
          anchorId: entry.anchor.id,
          start: entry.start,
          coordinate: body.coordinate,
        };
        const found = byVertexId.get(body.id);
        if (found === undefined) {
          byVertexId.set(body.id, [occurrence]);
        } else {
          found.push(occurrence);
        }
      }
    }
  }

  const divergences: VertexCoordinateDivergence[] = [];
  const notationSplits: VertexCoordinateDivergence[] = [];
  const vertexIds = [...byVertexId.keys()].sort((a, b) => {
    const x = idToString(a);
    const y = idToString(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
  for (const vertexId of vertexIds) {
    const occurrences = byVertexId.get(vertexId)!;
    if (occurrences.length < 2) continue;
    const first = occurrences[0]!.coordinate;
    const firstKey = samePointKey(first);
    if (occurrences.some((o) => samePointKey(o.coordinate) !== firstKey)) {
      // 別の点と表記の割れが混ざる番号は、食い違いにだけ入れる（二重に数えない）。
      divergences.push({ vertexId, occurrences });
    } else if (occurrences.some((o) => !coordinatesEqual(o.coordinate, first))) {
      notationSplits.push({ vertexId, occurrences });
    }
  }
  return { divergences, notationSplits };
}
