// カメラだけの範囲の計算。描画・当たり判定へ渡す片の経度は変えない。
import type { WorldCoordinate } from '../../domain/coordinate';
import { anchorLonToRef, commonLonFrameForSpans, LONGITUDE_PERIOD } from '../../domain/geo/seam';
import type { GeoMultiPolygon } from '../../domain/geometry/types';
import { ringBBox } from '../../domain/spatial/bbox';
import { WORLD_RING_KIND, worldPieceOutline, type WorldArea } from '../../domain/world-ring/world-ring';
import type { WorldBounds } from '../../render';

/** 既に連続した線・点の範囲。線は先に開いた経路として経度を連続化する。 */
export function boundsOfCoords(coords: readonly WorldCoordinate[]): WorldBounds | null {
  const box = ringBBox(coords);
  return box === undefined ? null : { minLon: box.minX, maxLon: box.maxX, minLat: box.minY, maxLat: box.maxY };
}

/** 各片が連続した形を受け取る。穴は外周の内側なので、外周の範囲を縮めない。 */
export function boundsOfAreaParts(aligned: GeoMultiPolygon): WorldBounds[] {
  const parts: WorldBounds[] = [];
  for (const [outer] of aligned) {
    if (outer === undefined) continue;
    const box = boundsOfCoords(outer);
    if (box !== null) parts.push(box);
  }
  return parts;
}

/** 世界を一周する輪を持つ面の片ごとの範囲。一周の片は、経度は 1 周ちょうど、緯度は塗りの端（極か、一周の穴）まで。 */
export function boundsOfWorldParts(area: WorldArea): WorldBounds[] {
  return area.flatMap((piece) => {
    const { bands, rings } = worldPieceOutline(piece);
    if (piece.outer.kind !== WORLD_RING_KIND.Circling) return boundsOfAreaParts([[rings[0]!.points]]);
    const lats = bands.flatMap(({ coast, to }) => [...coast.map((p) => p.lat), ...(typeof to === 'number' ? [to] : to.map((p) => p.lat))]);
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const lat of lats) {
      minLat = Math.min(minLat, lat);
      maxLat = Math.max(maxLat, lat);
    }
    return [{ minLon: -LONGITUDE_PERIOD / 2, maxLon: LONGITUDE_PERIOD / 2, minLat, maxLat }];
  });
}

/**
 * 全区間を覆う最も狭い経度の範囲を返す。先に地物ごとの範囲を作ってから合成すると本来の空白まで
 * 埋めてしまうため、全体表示には全地物の元の区間を渡す。経度の空白の選択には、面の集合演算と同じ
 * 走査を使う。範囲が決まったら元の範囲を整数周だけずらす（丸めた範囲や頂点の点列から幅を
 * 推測しない）。
 */
export function coverWorldBounds(parts: readonly WorldBounds[]): WorldBounds | null {
  if (parts.length === 0) return null;
  const frame = commonLonFrameForSpans(parts);
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const part of parts) {
    minLat = Math.min(minLat, part.minLat);
    maxLat = Math.max(maxLat, part.maxLat);
    if (frame.wraps) continue;
    const center = (part.minLon + part.maxLon) / 2;
    const shift = Math.round((anchorLonToRef(center, frame.ref) - center) / LONGITUDE_PERIOD) * LONGITUDE_PERIOD;
    minLon = Math.min(minLon, part.minLon + shift);
    maxLon = Math.max(maxLon, part.maxLon + shift);
  }
  if (frame.wraps || maxLon - minLon >= LONGITUDE_PERIOD) {
    return { minLon: -LONGITUDE_PERIOD / 2, maxLon: LONGITUDE_PERIOD / 2, minLat, maxLat };
  }
  return { minLon, maxLon, minLat, maxLat };
}
