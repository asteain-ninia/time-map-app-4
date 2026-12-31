// 同じ id の頂点が、すべての歴史の錨で同じ座標を持つかを調べる。頂点を動かすときは
// id を付け替えるので、いつも成り立つはずである。テストだけが使う。
//
// - 食い違い: 同じ id が、別の点を持つ（`samePointKey` が違う）。
// - 書き方の違い: 同じ点だが、値が違う（経度 180 と -180 など）。誤りとはせず、一覧にするだけ。
//
// 読み込みの検査（`detectVertexDivergence`）は、同じ年に効いている記録どうしだけを比べる。
// こちらは、すべての年を比べる。

import { coordinatesEqual, type WorldCoordinate } from './coordinate';
import { samePointKey } from './geo/seam';
import { idToString, type AnchorId, type FeatureId, type VertexId } from './ids';
import type { FeatureHistory } from './persistence/serialize';
import type { TimePoint } from './time/time-point';

/** 同じ id の頂点が 1 つ見つかった場所（その錨を持つ履歴の地物・錨・錨の開始・座標）。 */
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
  /** 同じ id が別の点を持つもの。テストは、これが空であることを確かめる。 */
  readonly divergences: readonly VertexCoordinateDivergence[];
  /** 同じ点だが、値が違うもの。 */
  readonly notationSplits: readonly VertexCoordinateDivergence[];
}

/**
 * すべての歴史の錨の頂点を調べる。地物が使っていない頂点も含む。結果は id の順で、
 * 見つかった場所は歴史の並び、錨の並びの順。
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
