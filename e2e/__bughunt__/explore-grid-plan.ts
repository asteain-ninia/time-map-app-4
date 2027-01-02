// 探索用の格子の配置。実在する面の外接矩形を保守的に避け、世界座標で固定する。製品の重なり判定を
// 置き換えるものではなく、テスト台本で使う対象を確実に分離するためのもの。
export interface WorldPos { readonly lon: number; readonly lat: number }
export interface WorldRect { readonly west: number; readonly east: number; readonly south: number; readonly north: number }
export interface GridSpec { readonly cols: number; readonly rows: number; readonly half: number; readonly stepX: number; readonly stepY: number }
export interface GridMetrics extends GridSpec { readonly width: number; readonly height: number }
export interface GridCell { readonly row: number; readonly col: number; readonly centre: WorldPos; readonly halfDeg: number }
export type DrawnShapes = Readonly<Record<string, readonly (readonly (readonly (readonly number[])[])[])[]>>;

export function gridMetrics(spec: GridSpec, width: number, height: number): GridMetrics {
  const requestedWidth = (spec.cols - 1) * spec.stepX + 2 * spec.half;
  const requestedHeight = (spec.rows - 1) * spec.stepY + 2 * spec.half;
  // 余白を残す。行間の拡大と地図右下の常設ボタンにも当てない。
  const scale = Math.min(1, width * 0.65 / requestedWidth, height * 0.60 / requestedHeight);
  const half = spec.half * scale;
  if (!(half >= 5)) throw new Error(`格子の点を実際に押せる大きさがありません: half=${half}`);
  return { ...spec, half, stepX: spec.stepX * scale, stepY: spec.stepY * scale,
    width: requestedWidth * scale, height: requestedHeight * scale };
}

/** 描画上の各片の外接矩形。穴も外接矩形の範囲なら安全側に倒す。 */
export function occupiedRects(shapes: DrawnShapes): WorldRect[] {
  const result: WorldRect[] = [];
  for (const pieces of Object.values(shapes)) for (const piece of pieces) {
    let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
    for (const ring of piece) for (const [lon, lat] of ring) {
      if (lon === undefined || lat === undefined || !Number.isFinite(lon) || !Number.isFinite(lat)) {
        throw new Error('描画面に有限でない座標があります。格子の置き場を保証できません');
      }
      west = Math.min(west, lon); east = Math.max(east, lon);
      south = Math.min(south, lat); north = Math.max(north, lat);
    }
    if (!Number.isFinite(west)) throw new Error('描画面に空の片があります');
    result.push({ west, east, south, north });
  }
  return result;
}

/** 連続経度の矩形は±360度のどの複製とも接してはならない。境界接触も避ける。 */
export function disjointFrom(rect: WorldRect, occupied: readonly WorldRect[]): boolean {
  return occupied.every((other) => {
    if (rect.north < other.south || rect.south > other.north) return true;
    const first = Math.ceil((rect.west - other.east) / 360);
    const last = Math.floor((rect.east - other.west) / 360);
    return first > last;
  });
}

export function centreOf(rect: WorldRect): WorldPos {
  return { lon: (rect.east + rect.west) / 2, lat: (rect.north + rect.south) / 2 };
}

/** 現在のカメラの近くの周回へ寄せる。格子の全点を同じ周回に寄せるときにも使う。 */
export function nearestWorldTurn(lon: number, reference: number): number {
  return lon + 360 * Math.round((reference - lon) / 360);
}

/** 広い空き矩形を優先し、同じ大きさなら今のカメラに近い場所を選ぶ。 */
export function findFreeGridRegion(
  occupied: readonly WorldRect[], metrics: GridMetrics, near: WorldPos,
): WorldRect {
  const aspect = metrics.width / metrics.height;
  // 世界の範囲の内側に、後から格子を置く余裕のある矩形を探す。全面を覆う資料なら無理に探さない。
  for (const halfHeight of [50, 40, 30, 24, 18, 12, 8, 5, 3, 2]) {
    const halfWidth = halfHeight * aspect;
    let best: WorldRect | undefined;
    let bestDistance = Infinity;
    for (let lat = -85; lat <= 85; lat += 5) for (let lon = -175; lon <= 175; lon += 5) {
      const rect = { west: lon - halfWidth, east: lon + halfWidth, south: lat - halfHeight, north: lat + halfHeight };
      if (rect.west < -179 || rect.east > 179 || rect.south < -89 || rect.north > 89) continue;
      if (!disjointFrom(rect, occupied)) continue;
      const distance = Math.hypot(nearestWorldTurn(lon, near.lon) - near.lon, lat - near.lat);
      if (distance < bestDistance) { best = rect; bestDistance = distance; }
    }
    if (best !== undefined) return best;
  }
  throw new Error('先に描いた面と交差しない格子の置き場がありません');
}

/** 見つけた領域に格子全体が余裕を持って入るのに必要な倍率。 */
export function minimumGridZoom(metrics: GridMetrics, region: WorldRect): number {
  return Math.max(metrics.width / (region.east - region.west), metrics.height / (region.north - region.south)) * 1.1;
}

/** 最初の倍率で格子を世界へ固定する。以後、カメラを動かしてもこの座標は変えない。 */
export function fixedGrid(metrics: GridMetrics, region: WorldRect, zoom: number): GridCell[][] {
  if (!(zoom >= minimumGridZoom(metrics, region))) throw new Error('格子を空き領域に入れる倍率に達していません');
  const centre = centreOf(region);
  return Array.from({ length: metrics.rows }, (_, row) =>
    Array.from({ length: metrics.cols }, (_, col) => ({
      row, col,
      centre: {
        lon: centre.lon + (col - (metrics.cols - 1) / 2) * metrics.stepX / zoom,
        lat: centre.lat - (row - (metrics.rows - 1) / 2) * metrics.stepY / zoom,
      },
      halfDeg: metrics.half / zoom,
    })),
  );
}

/** 固定された世界セルを、現在のカメラへ投影する。倍率の変化も半径も同じ式で計算する。 */
export function projectGridCell(
  cell: Pick<GridCell, 'centre' | 'halfDeg'>,
  camera: { readonly zoom: number; readonly centerLon: number; readonly centerLat: number },
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): { cx: number; cy: number; half: number } {
  return {
    cx: box.x + box.width / 2 + (nearestWorldTurn(cell.centre.lon, camera.centerLon) - camera.centerLon) * camera.zoom,
    cy: box.y + box.height / 2 - (cell.centre.lat - camera.centerLat) * camera.zoom,
    half: cell.halfDeg * camera.zoom,
  };
}
