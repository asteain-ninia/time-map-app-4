// 小さい地図で見えない細さの重なりを、どこにあってどれだけ細いかが分かる形に直す純粋関数。
//
// 集合演算は呼ばない。見つけた重なりの形（`Conflict.overlap`）と、2 件の輪の座標だけから測る。
// 重なりの判定と、確定の結果は変えない。

import { createCoordinate, type WorldCoordinate } from '../../domain/coordinate';
import type { GeoParams } from '../../domain/geo/geo-params';
import { equirectangularDistanceKm } from '../../domain/geo/geodesy';
import { wrapLonDeg } from '../../domain/geo/longitude';
import { POINT_LOCATION, pointInPolygon } from '../../domain/geometry/predicates';
import type { GeoMultiPolygon, GeoPolygon, GeoRing } from '../../domain/geometry/types';
import { DEFAULT_SCREEN_SIZES } from '../../render/feature-layer';

/**
 * 小さい地図で、これより細い重なりは見えないとみなす（CSS px）。輪郭線の幅の 2 倍。重なりの
 * 両側の輪郭線が内側へ半分ずつ掛かるので、これより細いと、重なりの色は輪郭線より細くしか
 * 残らない（幅 2.3px の重なりで、かすかに見える程度）。
 */
export const THIN_OVERLAP_MAX_PX = 2 * DEFAULT_SCREEN_SIZES.strokeWidthPx;

/** 地図での見え方。 */
export const OVERLAP_VISIBILITY = {
  /** 1 ピクセルに満たない。 */
  Subpixel: 'subpixel',
  /** 1 ピクセル以上あるが、輪郭線に隠れる。 */
  UnderOutline: 'under-outline',
  Visible: 'visible',
} as const;
export type OverlapVisibility = (typeof OVERLAP_VISIBILITY)[keyof typeof OVERLAP_VISIBILITY];

/** 幅 `widthPx`（CSS px）の重なりの見え方。 */
export function overlapVisibility(widthPx: number): OverlapVisibility {
  if (widthPx < 1) return OVERLAP_VISIBILITY.Subpixel;
  return widthPx < THIN_OVERLAP_MAX_PX ? OVERLAP_VISIBILITY.UnderOutline : OVERLAP_VISIBILITY.Visible;
}

interface Vec {
  readonly x: number;
  readonly y: number;
}

/** 細い重なりの片 1 つ。向きと長さは、地図の座標（度）の上で測る。 */
export interface ThinPiece {
  /** 外周。 */
  readonly ring: GeoRing;
  /** 片の中ほど（経度・緯度）。 */
  readonly center: Vec;
  /** 幅（度）。片の全体が収まる、いちばん細い帯の幅。 */
  readonly widthDeg: number;
  /** 長さ（度）。幅と直角の向きに測る。 */
  readonly lengthDeg: number;
  /** 長さの向き（単位ベクトル）。 */
  readonly along: Vec;
  /** 幅の向き（単位ベクトル）。 */
  readonly across: Vec;
}

function convexHull(ring: GeoRing): Vec[] {
  const points = ring.map((p) => ({ x: p.lon, y: p.lat })).sort((p, q) => p.x - q.x || p.y - q.y);
  const turn = (o: Vec, a: Vec, b: Vec): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (source: readonly Vec[]): Vec[] => {
    const out: Vec[] = [];
    for (const p of source) {
      while (out.length >= 2 && turn(out[out.length - 2]!, out[out.length - 1]!, p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(points), ...half([...points].reverse())];
}

/** 片を測る。点が 3 つ未満か、全部が同じ点なら null。 */
function measurePiece(ring: GeoRing): ThinPiece | null {
  if (ring.length < 3) return null;
  const hull = convexHull(ring);
  const n = hull.length;
  if (n < 2) return null;
  let widthDeg = Number.POSITIVE_INFINITY;
  let along: Vec = { x: 1, y: 0 };
  // 凸包の辺ごとに、その辺からいちばん遠い点までの距離を測り、いちばん小さいものを幅にする。
  let far = 1 % n;
  for (let i = 0; i < n; i += 1) {
    const a = hull[i]!;
    const b = hull[(i + 1) % n]!;
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const length = Math.hypot(ex, ey);
    if (length === 0) continue;
    const off = (p: Vec): number => Math.abs((p.x - a.x) * ey - (p.y - a.y) * ex);
    for (let step = 0; step < n && off(hull[(far + 1) % n]!) > off(hull[far]!); step += 1) far = (far + 1) % n;
    const width = off(hull[far]!) / length;
    if (width < widthDeg) {
      widthDeg = width;
      along = { x: ex / length, y: ey / length };
    }
  }
  if (!Number.isFinite(widthDeg)) return null;
  const across: Vec = { x: -along.y, y: along.x };
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const p of hull) {
    const u = p.x * along.x + p.y * along.y;
    const v = p.x * across.x + p.y * across.y;
    minU = Math.min(minU, u);
    maxU = Math.max(maxU, u);
    minV = Math.min(minV, v);
    maxV = Math.max(maxV, v);
  }
  const u = (minU + maxU) / 2;
  const v = (minV + maxV) / 2;
  return {
    ring,
    center: { x: u * along.x + v * across.x, y: u * along.y + v * across.y },
    widthDeg,
    lengthDeg: maxU - minU,
    along,
    across,
  };
}

/**
 * 重なりの片が全部、倍率 `zoom`（1 度あたりの CSS px）の地図で {@link THIN_OVERLAP_MAX_PX} より
 * 細いなら、その片を返す。1 つでも太い片があれば null（見えている重なりの見た目は変えない）。
 */
export function thinOverlapPieces(overlap: GeoMultiPolygon, zoom: number): readonly ThinPiece[] | null {
  if (!Number.isFinite(zoom) || zoom <= 0) return null;
  const pieces: ThinPiece[] = [];
  for (const polygon of overlap) {
    const outer = polygon[0];
    if (outer === undefined) continue;
    const piece = measurePiece(outer);
    if (piece === null) continue;
    if (piece.widthDeg * zoom >= THIN_OVERLAP_MAX_PX) return null;
    pieces.push(piece);
  }
  return pieces.length === 0 ? null : pieces;
}

/** 2 件のどちらか。重なりの a と b。 */
export type ThinSide = 'a' | 'b';

/** 片方の面が、もう片方の頂点を飛ばして結んでいる形。 */
export interface SkippedVertices {
  /** 頂点を飛ばして結んでいる側。 */
  readonly by: ThinSide;
  /** 飛ばされた頂点（もう片方の面の頂点）。 */
  readonly vertices: readonly WorldCoordinate[];
}

/** 経度を [-180, 180) にそろえる。もう範囲にある値は、計算を通さない（末尾の桁を変えない）。 */
const foldLon = (lon: number): number => (lon >= -180 && lon < 180 ? lon : wrapLonDeg(lon));

interface Occurrence {
  readonly ring: GeoRing;
  readonly index: number;
}

/** `piece` の頂点ごとに、`shape` の輪のどこに同じ点があるか。 */
function occurrencesIn(piece: GeoRing, shape: GeoMultiPolygon): Occurrence[][] {
  const byLon = new Map<number, number[]>();
  piece.forEach((p, i) => {
    const lon = foldLon(p.lon);
    byLon.set(lon, [...(byLon.get(lon) ?? []), i]);
  });
  const found: Occurrence[][] = piece.map(() => []);
  for (const polygon of shape) {
    for (const ring of polygon) {
      for (let index = 0; index < ring.length; index += 1) {
        const q = ring[index]!;
        const candidates = byLon.get(foldLon(q.lon));
        if (candidates === undefined) continue;
        for (const i of candidates) if (piece[i]!.lat === q.lat) found[i]!.push({ ring, index });
      }
    }
  }
  return found;
}

/**
 * `sparse` の側が、`full` の側の頂点を飛ばして結んだ片か。そうなら、飛ばされた頂点の添字を返す。
 *
 * 片の頂点が全部 `full` の 1 つの輪に続けて並び、`sparse` はその両端だけを 1 本の辺で結んでいる
 * 形だけを認める。交点でできた角が 1 つでもあれば認めない。
 */
function skippedIn(piece: GeoRing, full: Occurrence[][], sparse: Occurrence[][]): number[] | null {
  const m = piece.length;
  if (full.some((found) => found.length !== 1)) return null;
  const ring = full[0]![0]!.ring;
  if (full.some((found) => found[0]!.ring !== ring)) return null;
  const ends: number[] = [];
  for (let i = 0; i < m; i += 1) {
    const found = sparse[i]!;
    if (found.length > 1) return null;
    if (found.length === 1) ends.push(i);
  }
  if (ends.length !== 2) return null;
  const [s, e] = [sparse[ends[0]!]![0]!, sparse[ends[1]!]![0]!];
  if (s.ring !== e.ring) return null;
  const apart = (i: number, j: number, length: number): number => Math.min((i - j + length) % length, (j - i + length) % length);
  if (apart(s.index, e.index, s.ring.length) !== 1 || apart(ends[0]!, ends[1]!, m) !== 1) return null;
  // 片の輪を 1 周する間、`full` の輪で隣どうしでない組は、両端を結ぶ 1 本だけ。
  let jumps = 0;
  for (let i = 0; i < m; i += 1) {
    const j = (i + 1) % m;
    if (apart(full[i]![0]!.index, full[j]![0]!.index, ring.length) === 1) continue;
    if (!(ends.includes(i) && ends.includes(j))) return null;
    jumps += 1;
  }
  // 3 点の片は、`full` の輪が三角形そのものでない限り、両端の組だけが隣でない。
  if (jumps > 1) return null;
  if (jumps === 0 && ring.length !== m) return null;
  return piece.map((_, i) => i).filter((i) => !ends.includes(i));
}

/**
 * 重なりの片が全部、片方の面がもう片方の頂点を飛ばして結んだためにできた形か。確実に見分けられる
 * ときだけ返し、片ごとに飛ばした側が違うときと、穴のある片があるときは null。
 */
export function skippedVertices(
  overlap: GeoMultiPolygon,
  a: GeoMultiPolygon,
  b: GeoMultiPolygon,
): SkippedVertices | null {
  let by: ThinSide | undefined;
  const vertices: WorldCoordinate[] = [];
  for (const polygon of overlap) {
    const piece = polygon[0];
    if (piece === undefined || polygon.length !== 1 || piece.length < 3) return null;
    const inA = occurrencesIn(piece, a);
    const inB = occurrencesIn(piece, b);
    const byB = skippedIn(piece, inA, inB);
    const byA = byB === null ? skippedIn(piece, inB, inA) : null;
    const side: ThinSide | undefined = byB !== null ? 'b' : byA !== null ? 'a' : undefined;
    if (side === undefined || (by !== undefined && by !== side)) return null;
    by = side;
    for (const i of (byB ?? byA)!) vertices.push(piece[i]!);
  }
  return by === undefined || vertices.length === 0 ? null : { by, vertices };
}

/** 拡大図の頂点の印（図の中の px）。 */
export interface ThinFigureVertex extends Vec {
  /** 飛ばされた頂点か。 */
  readonly skipped: boolean;
}

/** 重なりの所だけを大きく描いた図。座標は、図の左上を原点にした px。 */
export interface ThinFigure {
  readonly widthPx: number;
  readonly heightPx: number;
  /** 幅の向きにだけ掛けた倍率。1 なら、どの向きも同じ倍率。 */
  readonly stretch: number;
  /** SVG のパス（even-odd で塗る）。 */
  readonly aPath: string;
  readonly bPath: string;
  readonly overlapPath: string;
  readonly vertices: readonly ThinFigureVertex[];
  /** 番号札を置く点。相手と重ならない所が図の中に見つかった側だけ。 */
  readonly tagAt: { readonly a?: Vec; readonly b?: Vec };
}

/** 図の幅（CSS px）に対する高さの下限の割合。横に長い重なりでも、これより低くしない。 */
const FIGURE_MIN_ASPECT = 0.5;
/** 引き伸ばした後の、長さに対する幅の割合。 */
const FIGURE_STRETCHED_RATIO = 0.3;
/** 長さに対する幅がこれより小さければ、幅の向きに引き伸ばす。 */
const FIGURE_STRETCH_BELOW_RATIO = 0.15;
/** 重なりのまわりに空ける余白（長いほうの辺に対する割合）。 */
const FIGURE_MARGIN = 0.22;
/** 図の外へ出た輪を切る位置（図の端から外へ、px）。切り口の線を図の外に置く。 */
const FIGURE_CLIP_OUTSET_PX = 16;
/** 図に打つ頂点の印の上限。超えたら、飛ばされた頂点だけを打つ。 */
const FIGURE_MAX_VERTICES = 300;
/** 番号札を重なりの縁から離す距離（px）。 */
const FIGURE_TAG_OFFSETS_PX = [16, 30] as const;

/** 輪を、図の外側の矩形で切る（Sutherland–Hodgman）。 */
function clipToBox(ring: readonly Vec[], minX: number, minY: number, maxX: number, maxY: number): Vec[] {
  const cut = (source: readonly Vec[], inside: (p: Vec) => boolean, cross: (p: Vec, q: Vec) => Vec): Vec[] => {
    const out: Vec[] = [];
    for (let i = 0; i < source.length; i += 1) {
      const p = source[i]!;
      const q = source[(i + 1) % source.length]!;
      const pIn = inside(p);
      const qIn = inside(q);
      if (pIn) out.push(p);
      if (pIn !== qIn) out.push(cross(p, q));
    }
    return out;
  };
  const atX = (x: number) => (p: Vec, q: Vec): Vec => ({ x, y: p.y + ((q.y - p.y) * (x - p.x)) / (q.x - p.x) });
  const atY = (y: number) => (p: Vec, q: Vec): Vec => ({ x: p.x + ((q.x - p.x) * (y - p.y)) / (q.y - p.y), y });
  let out = cut(ring, (p) => p.x >= minX, atX(minX));
  out = cut(out, (p) => p.x <= maxX, atX(maxX));
  out = cut(out, (p) => p.y >= minY, atY(minY));
  return cut(out, (p) => p.y <= maxY, atY(maxY));
}

const pathOf = (ring: readonly Vec[]): string =>
  ring.length < 3 ? '' : `M${ring.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('L')}Z`;

interface Placed {
  readonly polygon: GeoPolygon;
  /** 図の枠に合わせて足す経度（360 の整数倍）。 */
  readonly shift: number;
}

/**
 * 片 `focus` のまわりを大きく描く図を作る。地図と同じ向きのまま、長さに比べて幅が小さすぎる片
 * だけ、幅の向きに引き伸ばす（回さないので、小さい地図の印と同じ向きに見える）。
 */
export function buildThinFigure(
  focus: ThinPiece,
  overlap: GeoMultiPolygon,
  a: GeoMultiPolygon,
  b: GeoMultiPolygon,
  options: {
    readonly widthPx: number;
    readonly skipped?: readonly WorldCoordinate[];
    /** 番号札を置く点を探すか。 */
    readonly withTags?: boolean;
  },
): ThinFigure {
  const { along, across, center } = focus;
  const thin = focus.widthDeg > 0 && focus.widthDeg < focus.lengthDeg * FIGURE_STRETCH_BELOW_RATIO;
  const stretch = thin ? (focus.lengthDeg * FIGURE_STRETCHED_RATIO) / focus.widthDeg : 1;
  // 中心からのずれを、幅の向きの成分だけ `stretch` 倍にする。
  const stretched = (dx: number, dy: number): Vec => {
    const extra = (dx * across.x + dy * across.y) * (stretch - 1);
    return { x: dx + extra * across.x, y: dy + extra * across.y };
  };
  const halfU = focus.lengthDeg / 2;
  const halfV = (focus.widthDeg * stretch) / 2;
  const halfX = Math.abs(along.x) * halfU + Math.abs(across.x) * halfV;
  const halfY = Math.abs(along.y) * halfU + Math.abs(across.y) * halfV;
  const margin = Math.max(halfX, halfY) * 2 * FIGURE_MARGIN || 1e-9;
  const viewW = 2 * (halfX + margin);
  const viewH = 2 * (halfY + margin);
  const widthPx = options.widthPx;
  const heightPx = Math.round(widthPx * Math.min(1, Math.max(FIGURE_MIN_ASPECT, viewH / viewW)));
  const scale = Math.min(widthPx / viewW, heightPx / viewH);
  const toFigure = (lon: number, lat: number): Vec => {
    const p = stretched(lon - center.x, lat - center.y);
    return { x: widthPx / 2 + p.x * scale, y: heightPx / 2 - p.y * scale };
  };
  /** 図の中の点を、地図の座標へ戻す。 */
  const toWorld = (x: number, y: number): Vec => {
    const px = (x - widthPx / 2) / scale;
    const py = (heightPx / 2 - y) / scale;
    const less = (px * across.x + py * across.y) * (1 / stretch - 1);
    return { x: center.x + px + less * across.x, y: center.y + py + less * across.y };
  };

  const out = FIGURE_CLIP_OUTSET_PX;
  const corners = [toWorld(-out, -out), toWorld(widthPx + out, -out), toWorld(widthPx + out, heightPx + out), toWorld(-out, heightPx + out)];
  const windowBox = {
    minLon: Math.min(...corners.map((p) => p.x)),
    maxLon: Math.max(...corners.map((p) => p.x)),
    minLat: Math.min(...corners.map((p) => p.y)),
    maxLat: Math.max(...corners.map((p) => p.y)),
  };

  /** 図の枠に掛かる片を、掛かる周（±360 度）ごとに選ぶ。 */
  const placedIn = (shape: GeoMultiPolygon): Placed[] => {
    const placed: Placed[] = [];
    for (const polygon of shape) {
      const outer = polygon[0];
      if (outer === undefined || outer.length === 0) continue;
      let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
      for (const p of outer) {
        minLon = Math.min(minLon, p.lon);
        maxLon = Math.max(maxLon, p.lon);
        minLat = Math.min(minLat, p.lat);
        maxLat = Math.max(maxLat, p.lat);
      }
      if (maxLat < windowBox.minLat || minLat > windowBox.maxLat) continue;
      for (const shift of [-360, 0, 360]) {
        if (maxLon + shift < windowBox.minLon || minLon + shift > windowBox.maxLon) continue;
        placed.push({ polygon, shift });
      }
    }
    return placed;
  };

  const skippedKeys = new Set((options.skipped ?? []).map((p) => `${String(foldLon(p.lon))},${String(p.lat)}`));
  const dots = new Map<string, ThinFigureVertex>();
  let dotsOverflow = false;
  const pathsOf = (placed: readonly Placed[], collectDots: boolean): string => {
    let d = '';
    for (const { polygon, shift } of placed) {
      for (const ring of polygon) {
        const points = ring.map((p) => toFigure(p.lon + shift, p.lat));
        if (collectDots) {
          points.forEach((p, i) => {
            if (p.x < 0 || p.x > widthPx || p.y < 0 || p.y > heightPx) return;
            const source = ring[i]!;
            const skipped = skippedKeys.has(`${String(foldLon(source.lon))},${String(source.lat)}`);
            if (!skipped && dots.size >= FIGURE_MAX_VERTICES) {
              dotsOverflow = true;
              return;
            }
            const key = `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
            if (!dots.has(key) || skipped) dots.set(key, { x: p.x, y: p.y, skipped });
          });
        }
        d += pathOf(clipToBox(points, -out, -out, widthPx + out, heightPx + out));
      }
    }
    return d;
  };

  const placedA = placedIn(a);
  const placedB = placedIn(b);
  const aPath = pathsOf(placedA, true);
  const bPath = pathsOf(placedB, true);
  const overlapPath = pathsOf(placedIn(overlap), false);
  const vertices = [...dots.values()].filter((dot) => !dotsOverflow || dot.skipped);

  const tagAt: { a?: Vec; b?: Vec } = {};
  if (options.withTags === true) {
    const contains = (placed: readonly Placed[], p: Vec): boolean =>
      placed.some(({ polygon, shift }) =>
        pointInPolygon(createCoordinate(p.x - shift, p.y), polygon) === POINT_LOCATION.Inside);
    // 重なりの両側へ、幅の向きに離れた点を順に試す。
    const direction: Vec = { x: across.x, y: -across.y };
    const half = halfV * scale;
    for (const offset of FIGURE_TAG_OFFSETS_PX) {
      for (const sign of [1, -1]) {
        const at: Vec = {
          x: widthPx / 2 + sign * (half + offset) * direction.x,
          y: heightPx / 2 + sign * (half + offset) * direction.y,
        };
        if (at.x < 8 || at.x > widthPx - 8 || at.y < 8 || at.y > heightPx - 8) continue;
        const world = toWorld(at.x, at.y);
        if (Math.abs(world.y) > 90) continue;
        const inA = contains(placedA, world);
        const inB = contains(placedB, world);
        if (inA && !inB && tagAt.a === undefined) tagAt.a = at;
        if (inB && !inA && tagAt.b === undefined) tagAt.b = at;
      }
    }
  }

  return { widthPx, heightPx, stretch, aPath, bPath, overlapPath, vertices, tagAt };
}

/** 細い重なりの説明に要る値。 */
export interface ThinOverlapView {
  /** 細い片の全部（小さい地図に印を付ける）。 */
  readonly pieces: readonly ThinPiece[];
  /** いちばん幅の広い片の幅（度）。 */
  readonly widthDeg: number;
  /** 同じ幅を、惑星の上の長さ（m）で。測地の設定が渡らなければ undefined。 */
  readonly widthMetres: number | undefined;
  /** 小さい地図での見え方。1 ピクセルに満たないか、輪郭線に隠れるか。 */
  readonly onMinimap: Exclude<OverlapVisibility, 'visible'>;
  /** 本体の地図を倍率の上限まで拡大したときの見え方。上限が渡らなければ undefined。 */
  readonly atMaxZoom: OverlapVisibility | undefined;
  /** いちばん幅の広い片の拡大図。 */
  readonly figure: ThinFigure;
  /** 描いている面が、相手の頂点を飛ばして結んでいるときだけ。飛ばした側と、飛ばした頂点の数。 */
  readonly skipped: { readonly by: ThinSide; readonly count: number } | undefined;
}

export interface ThinOverlapOptions {
  /** 小さい地図の倍率（1 度あたりの CSS px）。 */
  readonly zoom: number;
  /** 拡大図の幅（CSS px）。 */
  readonly figureWidthPx: number;
  readonly geoParams?: GeoParams | undefined;
  /** 本体の地図の倍率の上限（1 度あたりの CSS px）。 */
  readonly mapMaxZoom?: number | undefined;
  /** 追加ツールで描いている面の側。その面が頂点を飛ばしたときだけ、直し方を案内する。 */
  readonly drawn?: ThinSide | undefined;
  /** 拡大図に番号札を置くか。 */
  readonly withTags?: boolean | undefined;
}

/** 片の幅を、片の中ほどで幅の向きに測った地図の上の長さ（m）。測れなければ undefined。 */
function widthInMetres(piece: ThinPiece, geoParams: GeoParams): number | undefined {
  const { center, across, widthDeg } = piece;
  const lat = Math.max(-90, Math.min(90, center.y));
  const sign = Math.abs(lat + across.y * widthDeg) <= 90 ? 1 : -1;
  const from = createCoordinate(center.x, lat);
  const to = createCoordinate(center.x + sign * across.x * widthDeg, lat + sign * across.y * widthDeg);
  const metres = equirectangularDistanceKm(from, to, geoParams) * 1000;
  return Number.isFinite(metres) ? metres : undefined;
}

/**
 * 重なりが小さい地図で見えない細さなら、説明に要る値を返す。普通の太さなら null。
 * `a`・`b` は、重なりと同じ経度の並びにそろえた形。
 */
export function thinOverlapView(
  overlap: GeoMultiPolygon,
  a: GeoMultiPolygon,
  b: GeoMultiPolygon,
  options: ThinOverlapOptions,
): ThinOverlapView | null {
  const pieces = thinOverlapPieces(overlap, options.zoom);
  if (pieces === null) return null;
  const widest = pieces.reduce((best, piece) => (piece.widthDeg > best.widthDeg ? piece : best));
  const skip = options.drawn === undefined ? null : skippedVertices(overlap, a, b);
  const skipped = skip !== null && skip.by === options.drawn ? skip : null;
  const { mapMaxZoom } = options;
  return {
    pieces,
    widthDeg: widest.widthDeg,
    widthMetres: options.geoParams === undefined ? undefined : widthInMetres(widest, options.geoParams),
    onMinimap: widest.widthDeg * options.zoom < 1 ? OVERLAP_VISIBILITY.Subpixel : OVERLAP_VISIBILITY.UnderOutline,
    atMaxZoom:
      mapMaxZoom === undefined || !Number.isFinite(mapMaxZoom) || mapMaxZoom <= 0
        ? undefined
        : overlapVisibility(widest.widthDeg * mapMaxZoom),
    figure: buildThinFigure(widest, overlap, a, b, {
      widthPx: options.figureWidthPx,
      ...(skipped === null ? {} : { skipped: skipped.vertices }),
      ...(options.withTags === true ? { withTags: true } : {}),
    }),
    skipped: skipped === null ? undefined : { by: skipped.by, count: skipped.vertices.length },
  };
}
