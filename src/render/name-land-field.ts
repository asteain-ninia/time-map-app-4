// 面情報の名前を置くために、土地を格子に塗り、境からの距離と中心線を求める純粋な計算。
//
// 座標は地図と同じ向きの平面（x は経度、y は緯度の符号を逆にした値）で扱い、単位は度とする。
// 格子の大きさは土地の大きさに合わせるので、計算量は国の広さに左右されない。

/** 名前の置き方の計算で使う点。x は経度、y は緯度の符号を逆にした値。 */
export interface PlanePoint {
  readonly x: number;
  readonly y: number;
}

/** 領土リングと穴。周を合わせた穴は外周の左右にはみ出すことがあるので、外周との積を取って引く。 */
export interface LandFieldPart {
  readonly rings: readonly (readonly PlanePoint[])[];
  readonly holesMayOverhang?: boolean;
}

/** 数の格子。`cell` は 1 ますの幅（度）。 */
export interface DistanceGrid {
  readonly width: number;
  readonly height: number;
  readonly cell: number;
  /** ますの中心から土地の境までの距離（度）。土地の外は 0。 */
  readonly distance: ArrayLike<number>;
  /** 距離の最大値（度）。 */
  readonly max: number;
}

/** 土地を塗った格子。 */
export interface LandField extends DistanceGrid {
  readonly distance: Float32Array;
  readonly originX: number;
  readonly originY: number;
  /** 島の間の海を埋める前の土地。1 が土地。 */
  readonly land: Uint8Array;
  /** 土地が格子のマスより細く、マス間の距離があてにならない。置いた字は、境界線に対して確認し直す。 */
  readonly thin?: boolean;
}

/** 格子のます目の数の目安（正方形のときの 1 辺）。細長い土地では、同じくらいの数のまま長い辺を細かくする。 */
const GRID_CELLS = 64;
const LONG_SIDE_CELLS = 256;
/** 土地で最も太い所が、境界からこのマス数に満たない場合は、マスを細かくして塗り直す。 */
const MIN_THICKNESS_CELLS = 2;
/** 塗り直すときの、ます目の総数の上限。正方形なら 1 辺が約 256 ます。 */
const MAX_TOTAL_CELLS = 70000;

/** 格子の大きさと位置（度）。 */
type Grid = Pick<LandField, 'width' | 'height' | 'cell' | 'originX' | 'originY'>;

/** 隣り合う経度の輪を、偶奇の規則で塗る。 */
function rasterize(rings: readonly (readonly PlanePoint[])[], grid: Grid): Uint8Array {
  const { width, height, cell, originX, originY } = grid;
  const crossings: number[][] = Array.from({ length: height }, () => []);
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const p = ring[j]!;
      const q = ring[i]!;
      if (p.y === q.y) continue;
      const top = Math.min(p.y, q.y);
      const bottom = Math.max(p.y, q.y);
      for (let row = Math.max(0, Math.ceil((top - originY) / cell - 0.5)); row < height; row += 1) {
        const y = originY + (row + 0.5) * cell;
        if (y >= bottom) break;
        crossings[row]!.push(p.x + ((q.x - p.x) * (y - p.y)) / (q.y - p.y));
      }
    }
  }
  const land = new Uint8Array(width * height);
  for (const [row, xs] of crossings.entries()) {
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const from = Math.max(0, Math.ceil((xs[i]! - originX) / cell - 0.5));
      for (let x = from; x < width && originX + (x + 0.5) * cell < xs[i + 1]!; x += 1) land[row * width + x] = 1;
    }
  }
  return land;
}

/** 名前の格子に、穴の中心標本が一つでも入るか。土地を塗るときと同じ偶奇規則・端の規則を使う。 */
export function holeHasLandFieldCell(rings: readonly (readonly PlanePoint[])[], grid: Grid): boolean {
  return rasterize(rings, grid).some(value => value !== 0);
}

/** 通常の土地は従来の偶奇塗り。一周の片では外周の内側だけから、周を合わせた穴を引く。 */
function rasterizeParts(parts: readonly LandFieldPart[], grid: Grid): Uint8Array {
  const ordinary = parts.filter((part) => !part.holesMayOverhang).flatMap((part) => part.rings);
  const land = ordinary.length === 0 ? new Uint8Array(grid.width * grid.height) : rasterize(ordinary, grid);
  for (const part of parts) {
    if (!part.holesMayOverhang) continue;
    const [outer, ...holes] = part.rings;
    if (outer === undefined) continue;
    const inside = rasterize([outer], grid);
    const excluded = rasterize(holes, grid);
    for (let i = 0; i < land.length; i += 1) {
      if (inside[i] === 1 && excluded[i] === 0) land[i] = 1;
    }
  }
  return land;
}

/** 値が `target` のますまでの距離の 2 乗（ます単位）を、全部のますについて求める。 */
function squaredDistance(mask: Uint8Array, width: number, height: number, target: 0 | 1): Float64Array {
  const far = 1e12;
  const out = new Float64Array(width * height);
  for (let i = 0; i < out.length; i += 1) out[i] = mask[i] === target ? 0 : far;
  const size = Math.max(width, height);
  const source = new Float64Array(size);
  const result = new Float64Array(size);
  const apex = new Int32Array(size);
  const bound = new Float64Array(size + 1);
  // 1 列ごとに、放物線の下側の包みを取る。縦と横に 1 回ずつ通すと、平面の距離になる。
  const sweep = (n: number): void => {
    let k = 0;
    apex[0] = 0;
    bound[0] = -Infinity;
    bound[1] = Infinity;
    for (let q = 1; q < n; q += 1) {
      const meet = (): number => {
        const p = apex[k]!;
        return (source[q]! + q * q - source[p]! - p * p) / (2 * q - 2 * p);
      };
      let s = meet();
      while (s <= bound[k]!) {
        k -= 1;
        s = meet();
      }
      k += 1;
      apex[k] = q;
      bound[k] = s;
      bound[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q += 1) {
      while (bound[k + 1]! < q) k += 1;
      const p = apex[k]!;
      result[q] = (q - p) ** 2 + source[p]!;
    }
  };
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) source[y] = out[y * width + x]!;
    sweep(height);
    for (let y = 0; y < height; y += 1) out[y * width + x] = result[y]!;
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) source[x] = out[y * width + x]!;
    sweep(width);
    for (let x = 0; x < width; x += 1) out[y * width + x] = result[x]!;
  }
  return out;
}

/**
 * 輪（領土リングと穴リング）を格子に塗り、境界からの距離を求める。`gapDeg` より狭い海は埋めて、続いた土地として
 * 扱う。塗れる広さが無ければ null。マスの大きさを土地の広がりだけで決めると、極を囲む幅 360 度の帯のような
 * 細長い土地が、マスの間に落ちて消える。
 */
export function* buildLandField(parts: readonly LandFieldPart[], gapDeg = 0): Generator<void, LandField | null> {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  // はみ出した穴のコピーは、格子の範囲に含めない。
  for (const part of parts) {
    for (const p of part.rings[0] ?? []) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (!(spanX > 0) || !(spanY > 0) || !Number.isFinite(spanX) || !Number.isFinite(spanY)) return null;
  const cells = Math.min(LONG_SIDE_CELLS, GRID_CELLS * Math.sqrt(Math.max(spanX / spanY, spanY / spanX)));
  const gridOf = (cell: number): Grid => {
    const margin = 1 + Math.ceil(gapDeg / cell);
    return {
      width: Math.ceil(spanX / cell) + 2 * margin,
      height: Math.ceil(spanY / cell) + 2 * margin,
      cell,
      originX: minX - margin * cell,
      originY: minY - margin * cell,
    };
  };
  let grid = gridOf(Math.max(spanX, spanY) / cells);
  let field = paint(parts, grid, gapDeg);
  while (field.max < MIN_THICKNESS_CELLS * grid.cell) {
    grid = gridOf(grid.cell / 2);
    if (grid.width * grid.height > MAX_TOTAL_CELLS) break;
    yield;
    field = paint(parts, grid, gapDeg);
  }
  // 海を埋めた土地では、埋めた所にも境の線が残るので測り直せない。
  if (gapDeg === 0 && field.max < MIN_THICKNESS_CELLS * field.cell) field = measureThinLand(parts.flatMap((part) => part.rings), field);
  return field.max > 0 ? field : null;
}

/**
 * 境界線までの距離を、マス数ではなく座標で測り直す。マスより細い土地は、マスの中心を通る所だけが塗られ、境界まで半
 * マスあるように見える。そのまま使うと、字が国の外へ出る。
 */
function measureThinLand(rings: readonly (readonly PlanePoint[])[], field: LandField): LandField {
  const { width, height, cell, originX, originY } = field;
  const distance = Float32Array.from(field.distance);
  const reach = MIN_THICKNESS_CELLS + 1;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const p = ring[j]!;
      const dx = ring[i]!.x - p.x;
      const dy = ring[i]!.y - p.y;
      const squared = dx * dx + dy * dy;
      const steps = Math.max(1, Math.ceil(Math.sqrt(squared) / cell));
      for (let k = 0; k <= steps; k += 1) {
        const column = Math.floor((p.x + (dx * k) / steps - originX) / cell);
        const row = Math.floor((p.y + (dy * k) / steps - originY) / cell);
        for (let y = Math.max(0, row - reach); y <= Math.min(height - 1, row + reach); y += 1) {
          for (let x = Math.max(0, column - reach); x <= Math.min(width - 1, column + reach); x += 1) {
            const at = y * width + x;
            if (distance[at] === 0) continue;
            const fromX = originX + (x + 0.5) * cell - p.x;
            const fromY = originY + (y + 0.5) * cell - p.y;
            const along = squared === 0 ? 0 : Math.min(1, Math.max(0, (fromX * dx + fromY * dy) / squared));
            distance[at] = Math.min(distance[at]!, Math.hypot(fromX - along * dx, fromY - along * dy));
          }
        }
      }
    }
  }
  return { ...field, thin: true, distance, max: distance.reduce((max, d) => Math.max(max, d), 0) };
}

/** 決めた大きさのますで塗り、境からの距離を求める。 */
function paint(parts: readonly LandFieldPart[], grid: Grid, gapDeg: number): LandField {
  const { width, height, cell, originX, originY } = grid;
  const land = rasterizeParts(parts, grid);

  let filled = land;
  if (gapDeg > 0) {
    // 海へ広げてから同じ幅だけ縮めると、狭い海だけが埋まる。
    const reach = (gapDeg / 2 / cell) ** 2;
    const toLand = squaredDistance(land, width, height, 1);
    const wide = Uint8Array.from(toLand, (d) => (d <= reach ? 1 : 0));
    const toSea = squaredDistance(wide, width, height, 0);
    filled = Uint8Array.from(land, (v, i) => (v === 1 || toSea[i]! > reach ? 1 : 0));
  }
  const toEdge = squaredDistance(filled, width, height, 0);
  const distance = new Float32Array(width * height);
  let max = 0;
  for (let i = 0; i < distance.length; i += 1) {
    if (filled[i] === 0) continue;
    distance[i] = Math.max(0, Math.sqrt(toEdge[i]!) - 0.5) * cell;
    max = Math.max(max, distance[i]!);
  }
  return { width, height, cell, distance, max, originX, originY, land };
}

/** 境からの距離を、ますの間をなめらかに補って読む（度）。格子の外は 0。 */
export function distanceAt(field: LandField, x: number, y: number): number {
  const u = (x - field.originX) / field.cell - 0.5;
  const v = (y - field.originY) / field.cell - 0.5;
  const i = Math.floor(u);
  const j = Math.floor(v);
  if (i < 0 || j < 0 || i + 1 >= field.width || j + 1 >= field.height) return 0;
  const a = u - i;
  const b = v - j;
  const at = j * field.width + i;
  const d = field.distance;
  const upper = d[at]! * (1 - a) + d[at + 1]! * a;
  const lower = d[at + field.width]! * (1 - a) + d[at + field.width + 1]! * a;
  return upper * (1 - b) + lower * b;
}

/** 点が土地の上にあるか。埋めた海は土地に数えない。 */
export function isOnLand(field: LandField, x: number, y: number): boolean {
  const i = Math.floor((x - field.originX) / field.cell);
  const j = Math.floor((y - field.originY) / field.cell);
  return i >= 0 && j >= 0 && i < field.width && j < field.height && field.land[j * field.width + i] === 1;
}

/** 経路の探索の結果。`previous` をたどると出発点へ戻る。 */
interface Walk {
  readonly farthest: number;
  readonly previous: Int32Array;
}

/** `from` から土地の中を通って全部のますへ行く、いちばん安い道。`stepCost` は、ますへ入る費用の倍率。 */
function walkLand(field: LandField, from: number, verticalWeight: number, stepCost: Float64Array | null): Walk {
  const { width, height, distance } = field;
  const total = new Float64Array(width * height).fill(Infinity);
  const previous = new Int32Array(width * height).fill(-1);
  const heapKeys: number[] = [];
  const heapCells: number[] = [];
  const push = (key: number, value: number): void => {
    let i = heapKeys.length;
    heapKeys.push(key);
    heapCells.push(value);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heapKeys[parent]! <= key) break;
      heapKeys[i] = heapKeys[parent]!;
      heapCells[i] = heapCells[parent]!;
      i = parent;
    }
    heapKeys[i] = key;
    heapCells[i] = value;
  };
  const dropTop = (): void => {
    const key = heapKeys.pop()!;
    const value = heapCells.pop()!;
    const size = heapKeys.length;
    if (size === 0) return;
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= size) break;
      if (child + 1 < size && heapKeys[child + 1]! < heapKeys[child]!) child += 1;
      if (heapKeys[child]! >= key) break;
      heapKeys[i] = heapKeys[child]!;
      heapCells[i] = heapCells[child]!;
      i = child;
    }
    heapKeys[i] = key;
    heapCells[i] = value;
  };
  total[from] = 0;
  push(0, from);
  let farthest = from;
  while (heapKeys.length > 0) {
    const key = heapKeys[0]!;
    const at = heapCells[0]!;
    dropTop();
    if (key > total[at]!) continue;
    farthest = at;
    const x = at % width;
    const y = Math.floor(at / width);
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx;
        const ny = y + dy;
        if ((dx === 0 && dy === 0) || nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (distance[next]! <= 0) continue;
        const cost = key + Math.hypot(dx, dy * verticalWeight) * (stepCost === null ? 1 : stepCost[next]!);
        if (cost >= total[next]!) continue;
        total[next] = cost;
        previous[next] = at;
        push(cost, next);
      }
    }
  }
  return { farthest, previous };
}

/** 縦の道のりの重み。1 より小さい組は、横に長い道を選びやすくする。 */
const VERTICAL_WEIGHTS = [1, 0.55];
/** 境から遠い所を通る強さ。大きいほど、中心線が土地のまん中に寄る。 */
const CENTER_PULL = 1.2;
/** 端の折れ込みを切る割合の上限（片側）と、切るのをやめる幅。 */
const END_TRIM_RATIO = 0.12;
const END_TRIM_CLEARANCE = 0.45;
/** 曲線を当てはめるのに要る点の数。 */
const MIN_PATH_POINTS = 4;

/**
 * 土地の端から端まで通る中心線。枝は含まない。
 * 両端が違えば、遠さの測り方ごとに 1 本ずつ返す。1 本ごとに区切り（`yield`）を入れる。
 */
export function* findCenterPaths(field: LandField): Generator<void, readonly (readonly PlanePoint[])[]> {
  const { width, distance } = field;
  let seed = 0;
  for (let i = 1; i < distance.length; i += 1) if (distance[i]! > distance[seed]!) seed = i;
  const pull = Float64Array.from(distance, (d) => (d > 0 ? 0.15 + (field.max / d) ** CENTER_PULL : 0));
  const paths: PlanePoint[][] = [];
  const seen = new Set<string>();
  for (const weight of VERTICAL_WEIGHTS) {
    const from = walkLand(field, seed, weight, null).farthest;
    const to = walkLand(field, from, weight, null).farthest;
    yield;
    const ends = `${String(Math.min(from, to))}-${String(Math.max(from, to))}`;
    if (seen.has(ends)) continue;
    seen.add(ends);
    const { previous } = walkLand(field, from, 1, pull);
    const path: PlanePoint[] = [];
    for (let at = to; at >= 0; at = previous[at]!) {
      path.push({
        x: field.originX + ((at % width) + 0.5) * field.cell,
        y: field.originY + (Math.floor(at / width) + 0.5) * field.cell,
      });
    }
    if (path.length >= MIN_PATH_POINTS) paths.push(path);
    yield;
  }
  return paths;
}

/** 中心線の端は、いちばん遠い隅へ折れ込む。境に近い所を切り落とす。 */
export function trimEnds(field: LandField, path: readonly PlanePoint[]): readonly PlanePoint[] {
  const limit = Math.floor(path.length * END_TRIM_RATIO);
  const narrow = (p: PlanePoint): boolean => distanceAt(field, p.x, p.y) < END_TRIM_CLEARANCE * field.max;
  let from = 0;
  let to = path.length;
  while (from < limit && narrow(path[from]!)) from += 1;
  while (path.length - to < limit && narrow(path[to - 1]!)) to -= 1;
  return to - from >= MIN_PATH_POINTS ? path.slice(from, to) : path;
}

/** 長い辺が短い辺の何倍なら細長いとみなすか。 */
const SLENDER_RATIO = 1.8;
/** 中心線が、両端を結ぶ線から離れる割合。これ以上なら曲がった形とみなす。 */
const BENT_BOW = 0.2;
/** 曲がった形とみなすのに要る、中心線の長さ（土地のいちばん太い所に対する比）。 */
const BENT_LENGTH = 2.5;

/**
 * 細長い土地か、曲がった形の土地か。名前を曲げてよいのはこの 2 つに限る。
 * 丸い土地や四角い土地では、名前を曲げる理由が見た目から分からない。
 */
export function isSlenderOrBent(field: LandField, paths: readonly (readonly PlanePoint[])[]): boolean {
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumYY = 0;
  let sumXY = 0;
  for (let i = 0; i < field.distance.length; i += 1) {
    if (field.distance[i]! <= 0) continue;
    const x = i % field.width;
    const y = Math.floor(i / field.width);
    count += 1;
    sumX += x;
    sumY += y;
    sumXX += x * x;
    sumYY += y * y;
    sumXY += x * y;
  }
  const xx = sumXX / count - (sumX / count) ** 2;
  const yy = sumYY / count - (sumY / count) ** 2;
  const xy = sumXY / count - (sumX * sumY) / count ** 2;
  const spread = Math.hypot(xx - yy, 2 * xy);
  if (Math.sqrt((xx + yy + spread) / Math.max(1e-9, xx + yy - spread)) >= SLENDER_RATIO) return true;

  const path = paths[0];
  if (path === undefined) return false;
  const a = path[0]!;
  const b = path.at(-1)!;
  const chord = Math.hypot(b.x - a.x, b.y - a.y) || field.cell;
  let bow = 0;
  let length = 0;
  for (const [i, p] of path.entries()) {
    bow = Math.max(bow, Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / chord ** 2);
    if (i > 0) length += Math.hypot(p.x - path[i - 1]!.x, p.y - path[i - 1]!.y);
  }
  return bow >= BENT_BOW && length / (2 * field.max) >= BENT_LENGTH;
}
