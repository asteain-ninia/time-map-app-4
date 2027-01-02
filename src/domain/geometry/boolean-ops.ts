// 面の和・差・共通部分。`polygon-clipping` を呼んでよいのはここだけで、lint が止める。ライブラリは
// 手を入れた写しを使う（理由は docs/技術方針.md §2.8）。
//
// どの計算も、入力を座標の格子に丸め、計算し、結果をまた丸めて検査する。検査に落ちたら、
// 例外ではなく拒否を返す。結果は面の全部を持ち、空も正しい結果とする。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import {
  checkMultiPolygonInvariants,
  type InvariantViolation,
} from './invariants';
import polygonClipping from './polygon-clipping/polygon-clipping.js';
import {
  locatePointInMultiPolygon,
  POINT_LOCATION,
  ringHasZeroLengthEdge,
  ringIsCollinear,
  SEGMENT_RELATION,
  segmentsIntersect,
} from './predicates';
import { QUANTIZE_SCALE, quantizeMultiPolygon, toCell } from './quantize';
import { restoreCutBoundary } from './restore-cut-boundary';
import { ringLiesWithinRing } from './ring-relation';
import { isSliverPolygon } from './sliver';
import {
  EMPTY_MULTI_POLYGON,
  type GeoMultiPolygon,
  type GeoRing,
} from './types';

export const BOOLEAN_OP = {
  Union: 'union',
  Difference: 'difference',
  Intersection: 'intersection',
} as const;

export type BooleanOp = (typeof BOOLEAN_OP)[keyof typeof BOOLEAN_OP];

export const BOOLEAN_OP_STATUS = {
  Ok: 'ok',
  Rejected: 'rejected',
} as const;

/** 計算の結果。面の全部（空のこともある）か、拒否。 */
export type BooleanOpResult =
  | { readonly status: typeof BOOLEAN_OP_STATUS.Ok; readonly result: GeoMultiPolygon }
  | {
      readonly status: typeof BOOLEAN_OP_STATUS.Rejected;
      readonly op: BooleanOp;
      readonly violations: readonly InvariantViolation[];
    };

/** 演算が成功した場合に真を返す。`result` フィールドへ型を絞り込むために使う。 */
export function isOk(
  r: BooleanOpResult,
): r is { status: typeof BOOLEAN_OP_STATUS.Ok; result: GeoMultiPolygon } {
  return r.status === BOOLEAN_OP_STATUS.Ok;
}

// --- ライブラリアダプター（ライブラリのタプル形式が現れる唯一の場所） -------

type LibPair = [number, number];
type LibRing = LibPair[];
type LibPolygon = LibRing[];
type LibMultiPolygon = LibPolygon[];

function multiPolygonToLib(mp: readonly WorldCoordinate[][][]): LibMultiPolygon {
  return mp.map((poly) => poly.map((ring) => ring.map((c) => [c.lon, c.lat] as LibPair)));
}

function libRingToRing(ring: LibRing): WorldCoordinate[] {
  const out: WorldCoordinate[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const pair = ring[i];
    if (pair === undefined) continue;
    const coord = createCoordinate(pair[0], pair[1]);
    // ライブラリは、先頭と同じ点を末尾にも付けて返すので、取り除く。
    const first = out[0];
    const isClosingDup =
      i === ring.length - 1 &&
      first !== undefined &&
      first.lon === coord.lon &&
      first.lat === coord.lat;
    if (isClosingDup) continue;
    out.push(coord);
  }
  return out;
}

function libMultiPolygonToGeo(mp: LibMultiPolygon): GeoMultiPolygon {
  // 片落としを禁止し、すべての片とすべてのリングを変換する。
  return mp.map((poly) => poly.map((ring) => libRingToRing(ring)));
}

interface LibBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/** 格子に丸めた入力とライブラリ形式のキャッシュ。不変な多角形を繰り返し渡すときの変換を省く。 */
interface PreparedLib {
  readonly qMp: GeoMultiPolygon;
  readonly libMp: LibMultiPolygon;
}
const preparedLibCache = new WeakMap<GeoMultiPolygon, PreparedLib>();
const libBoxCache = new WeakMap<LibMultiPolygon, LibBox | null>();

function prepareLib(mp: GeoMultiPolygon): PreparedLib {
  let cached = preparedLibCache.get(mp);
  if (cached === undefined) {
    const qMp = quantizeMultiPolygon(mp);
    const libMp = multiPolygonToLib(qMp).filter(
      (poly) => poly.length > 0 && poly[0]!.length > 0,
    );
    cached = { qMp, libMp };
    preparedLibCache.set(mp, cached);
  }
  return cached;
}

/** 外接矩形。頂点の無いリングがあれば undefined。 */
function boxOf(mp: LibMultiPolygon): LibBox | undefined {
  const cached = libBoxCache.get(mp);
  if (cached !== undefined) return cached === null ? undefined : cached;
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const poly of mp) {
    for (const ring of poly) {
      if (ring.length === 0) {
        libBoxCache.set(mp, null);
        return undefined;
      }
      for (const [x, y] of ring) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const box = { minX, minY, maxX, maxY };
  libBoxCache.set(mp, box);
  return box;
}

/**
 * 外接矩形が離れているか。頂点の多い面では、ライブラリに渡すより先に調べるほうが速い。頂点の無い
 * 輪があれば、ライブラリに拒否させるため偽を返す。
 */
function boxesApart(a: LibMultiPolygon, b: LibMultiPolygon): boolean {
  const [p, q] = [boxOf(a), boxOf(b)];
  if (p === undefined || q === undefined) return false;
  return p.maxX < q.minX || q.maxX < p.minX || p.maxY < q.minY || q.maxY < p.minY;
}

/**
 * ライブラリの計算が終わらず、打ち切った面の組。頂点が相手の辺にほぼ乗る形で起き、頂点が多いと
 * 1 回に 0.1 秒ほどかかる。同じ組は何度も計算するので、2 回目からはすぐ断る。
 *
 * 走査は和・差・共通部分のどれでも同じなので、計算の種類は区別しない。外接矩形が離れた組は、
 * 差だけが違う走査をするので覚えない。2 つを入れ替えた組は、別の組とする。
 */
const endlessPairs: (readonly [LibMultiPolygon, LibMultiPolygon])[] = [];
/** 保持する組の数。1 組の解決で、向きと原点を替えて試す組が収まる数にする。 */
const ENDLESS_PAIRS = 8;

const sameLib = (a: LibMultiPolygon, b: LibMultiPolygon): boolean =>
  a.length === b.length && a.every((poly, p) =>
    poly.length === b[p]!.length && poly.every((ring, r) => {
      const other = b[p]![r]!;
      return ring.length === other.length && ring.every(([x, y], i) => x === other[i]![0] && y === other[i]![1]);
    }));

function runKernel(op: BooleanOp, subjectLib: LibMultiPolygon, clipLib: LibMultiPolygon): LibMultiPolygon {
  if (endlessPairs.some(([a, b]) => sameLib(a, subjectLib) && sameLib(b, clipLib))) {
    throw new Error('polygon-clipping does not finish on this pair');
  }
  try {
    return callKernel(op, subjectLib, clipLib);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Infinite loop') && !boxesApart(subjectLib, clipLib)) {
      endlessPairs.unshift([subjectLib, clipLib]);
      endlessPairs.length = Math.min(endlessPairs.length, ENDLESS_PAIRS);
    }
    throw error;
  }
}

function callKernel(
  op: BooleanOp,
  subjectLib: LibMultiPolygon,
  clipLib: LibMultiPolygon,
): LibMultiPolygon {
  if (op === BOOLEAN_OP.Intersection) {
    if (boxesApart(subjectLib, clipLib)) return [];
  } else if (clipLib.length === 0) {
    // 空の面を渡しても結果は同じだが、ライブラリの中で例外が起きて遅い。
    return polygonClipping.union(subjectLib);
  }
  switch (op) {
    case BOOLEAN_OP.Union:
      return polygonClipping.union(subjectLib, clipLib);
    case BOOLEAN_OP.Difference:
      return polygonClipping.difference(subjectLib, clipLib);
    case BOOLEAN_OP.Intersection:
      return polygonClipping.intersection(subjectLib, clipLib);
    default: {
      const never: never = op;
      throw new Error(`Unknown boolean op: ${String(never)}`);
    }
  }
}

/** 1 つの計算を、入力の丸めから出力の検査まで行う。丸めずにライブラリを呼び出す経路は作らない。 */
function runBooleanOp(
  op: BooleanOp,
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  keepCutBoundary = false,
  clipBoundaryPoints?: readonly WorldCoordinate[],
  allowCollapsedTrimTriangle = false,
): BooleanOpResult {
  // 入力の丸めも try の中で行う。大きすぎる座標では `createCoordinate` が例外を投げるため、例外は
  // 拒否結果に変換する。
  return runKernelAndConvert(op, () => {
    // 1. 入力を丸める。
    const { qMp: qSubject, libMp: subjectLib } = prepareLib(subject);
    const { qMp: qClip, libMp: clipLib } = prepareLib(clip);

    if (subjectLib.length === 0) {
      // subject が空の場合、和は clip に等しく、差と共通部分は空になる。
      if (op === BOOLEAN_OP.Union) {
        // どちらも、つぶれた入力で例外を投げることがある。
        return libMultiPolygonToGeo(normalizeUnion(clipLib));
      }
      return EMPTY_MULTI_POLYGON;
    }

    // 2. 計算して、形を戻す。どちらも例外を投げることがある。
    const raw = libMultiPolygonToGeo(runKernel(op, subjectLib, clipLib));
    if (keepCutBoundary) return restoreCutBoundary(raw, qSubject, qClip);
    if (clipBoundaryPoints !== undefined && clipBoundaryPoints.length > 0) {
      // 引く側の頂点のうち、共有が許可されたものだけを戻す。360° ずらした写しとも、同じ点として
      // 照らし合わせる。
      const turn = 360 * QUANTIZE_SCALE;
      const key = (p: WorldCoordinate): string =>
        `${String(((toCell(p.lon) % turn) + turn) % turn)},${String(toCell(p.lat))}`;
      const allowed = new Set(clipBoundaryPoints.map(key));
      return restoreCutBoundary(raw, qClip, qSubject, (p) => allowed.has(key(p)));
    }
    return raw;
  }, allowCollapsedTrimTriangle);
}

/**
 * ライブラリを呼び、結果を直し、検査する。つぶれた形では、ライブラリも `createCoordinate` も
 * 例外を投げることがあるので、拒否に変える。
 */
function runKernelAndConvert(
  op: BooleanOp,
  produce: () => GeoMultiPolygon,
  allowCollapsedTrimTriangle = false,
): BooleanOpResult {
  let geo: GeoMultiPolygon;
  try {
    geo = produce();
  } catch {
    // 空の成功にしてはいけない。
    return {
      status: BOOLEAN_OP_STATUS.Rejected,
      op,
      violations: [],
    };
  }
  return finalizeOk(op, geo, allowCollapsedTrimTriangle);
}

/** `clip` だけを整える。同じものを 2 回渡すと遅いだけなので、1 つだけ渡す。 */
function normalizeUnion(clip: LibMultiPolygon): LibMultiPolygon {
  if (clip.length === 0) return [];
  return polygonClipping.union(clip);
}

/**
 * 格子の上で一直線の輪を取り除く。面積が無いので、土地は変わらない。
 *
 * 拒否にはしない。1 つ出ただけで、正しい結果まで使えなくなる。下位領域を合わせられずに関係の無い
 * 操作が止まったり、重なりを見落としたりする。
 *
 * ほかの傷を隠さないよう、次のものは残して検査に断らせる。
 * - 頂点が 3 つ未満の輪と、長さ 0 の辺のある輪。
 * - つぶれた外周の中に、面積のある穴があるもの。
 * - 外周の外にある、つぶれた穴（ringLiesWithinRing で見分ける）。
 */
function dropCollinearRings(mp: GeoMultiPolygon): GeoMultiPolygon {
  const out: GeoMultiPolygon[number][] = [];
  for (const poly of mp) {
    const outer = poly[0];
    if (outer === undefined) {
      out.push(poly); // MissingOuterRing は不変条件検査で報告させる。
      continue;
    }
    if (isDroppableCollinearRing(outer)) {
      if (poly.slice(1).every(isDroppableCollinearRing)) continue; // 面積のない片を除去する。
      out.push(poly);
      continue;
    }
    out.push(
      poly.filter(
        (ring, index) =>
          index === 0 || !isDroppableCollinearRing(ring) || !ringLiesWithinRing(outer, ring),
      ),
    );
  }
  return out;
}

/** 取り除いてよい輪か。一直線で、ほかの傷が無いもの。 */
function isDroppableCollinearRing(ring: GeoRing): boolean {
  return ring.length >= 3 && !ringHasZeroLengthEdge(ring) && ringIsCollinear(ring);
}

/**
 * 幅が 1 目盛り以下の、折り返しの先を取り除く。削る面の辺が相手の辺にほぼ重なると、
 * 辺に沿って出て戻る、細い折り返しが残ることがある。検査には掛からないが、後でそこを分断線が
 * 横切ると、輪が自分と交わる。頂点を引いてできた折り返しは、ここを通らない。
 *
 * 頂点 v（両隣は p と q）を取り除くのは、次の全部に当てはまるとき。
 * - p と q が v の同じ側にある。まっすぐ通る頂点は残る。
 * - 2 辺がほぼ同じ向き（角の sin が 0.01 以下）。幅だけで決めると、v のすぐそばの本物の角まで
 *   消える。
 * - 短い辺が、長い辺から 1 目盛り以内にある。
 * - 輪の頂点が 4 つ以上ある。3 つの輪から消すと、全部が拒否になる。
 *
 * 取り除くと形が崩れることもあるので、次のどれかに外れたら残す。残さないと、
 * 輪の向きが変わったり、別の面と新しく重なったりして、重なりの解決が終わらなくなる。
 * - （ア）土地の増減の向きが合う。和なら増え、差と共通部分なら減る。輪の向きも変わらない。
 * - （イ）v・p・q の三角形の中と辺の上に、同じ輪のほかの頂点が無い。
 * - （ウ）新しくできる辺が、ほかの辺と交わらず、重ならない。
 * - （エ）残る輪の平均の幅（面積 × 2 ÷ いちばん長い辺）が、1 目盛りより広い。
 *
 * 取り除いた結果が検査に落ちたら、取り除く前の形を使う（finalizeOk）。
 *
 * 取り除いたら、両隣と、見送った候補だけをもう一度調べる。毎回先頭から探すと、折り返しの数だけ
 * 遅くなる。
 */
function dropSubGridFoldBacks(op: BooleanOp, mp: GeoMultiPolygon): GeoMultiPolygon {
  return mp.map((poly) =>
    poly.map((ring, index) => dropFoldBacksFromRing(op, ring, index === 0)),
  );
}

interface FoldNode {
  readonly coord: WorldCoordinate;
  /** 座標の格子上の整数座標。 */
  readonly x: number;
  readonly y: number;
  prev: number;
  next: number;
  alive: boolean;
}

function dropFoldBacksFromRing(op: BooleanOp, ring: GeoRing, isOuter: boolean): GeoRing {
  if (ring.length <= 3) return ring;
  const nodes: FoldNode[] = ring.map((coord, i) => ({
    coord,
    x: toCell(coord.lon),
    y: toCell(coord.lat),
    prev: (i + ring.length - 1) % ring.length,
    next: (i + 1) % ring.length,
    alive: true,
  }));
  // 符号付きの面積の 2 倍。取り除くたびに、三角形の分だけ変える。
  let area2 = 0n;
  for (const node of nodes) {
    const next = nodes[node.next]!;
    area2 += BigInt(node.x) * BigInt(next.y) - BigInt(next.x) * BigInt(node.y);
  }
  let count = nodes.length;
  const queue: number[] = nodes.map((_, i) => i);
  const queued = new Set(queue);
  // 見送った候補と、その三角形の外接矩形。変わった辺が矩形に掛かるものだけを、もう一度調べる。
  // 全部だと、大きい輪で遅い。
  const withheld = new Map<number, { minX: number; maxX: number; minY: number; maxY: number }>();
  let dropsSinceWithheldRetry = 0;
  const enqueue = (i: number): void => {
    if (nodes[i]!.alive && !queued.has(i)) {
      queue.push(i);
      queued.add(i);
    }
  };
  while (queue.length > 0) {
    const i = queue.pop()!;
    queued.delete(i);
    const v = nodes[i]!;
    if (!v.alive || count <= 3) continue;
    const p = nodes[v.prev]!;
    const q = nodes[v.next]!;
    if (!isSubGridFoldTip(p, v, q)) continue;
    // 同じ経路を往復する形（両隣が同じ座標）では、重複する頂点もあわせて除去する。
    const dropDuplicate = p.x === q.x && p.y === q.y;
    const dropCount = dropDuplicate ? 2 : 1;
    if (count - dropCount < 3 || !foldTipDropIsSafe(op, isOuter, nodes, v, p, q, area2)) {
      withheld.set(i, {
        minX: Math.min(p.x, v.x, q.x),
        maxX: Math.max(p.x, v.x, q.x),
        minY: Math.min(p.y, v.y, q.y),
        maxY: Math.max(p.y, v.y, q.y),
      });
      continue;
    }
    // 頂点を取り除く。面積の 2 倍は cross(p−v, q−v) だけ変わる。
    area2 +=
      BigInt(p.x - v.x) * BigInt(q.y - v.y) - BigInt(p.y - v.y) * BigInt(q.x - v.x);
    v.alive = false;
    count -= 1;
    if (dropDuplicate) {
      q.alive = false;
      count -= 1;
      p.next = q.next;
      nodes[q.next]!.prev = v.prev;
    } else {
      p.next = v.next;
      q.prev = v.prev;
    }
    withheld.delete(i);
    enqueue(v.prev);
    enqueue(dropDuplicate ? q.next : v.next);
    // 変わった辺が三角形の外接矩形に掛かる候補だけを戻す。輪の全体で決まる（エ）は、
    // 64 回取り除くごとに全部を調べ直す。
    dropsSinceWithheldRetry += 1;
    const end = nodes[dropDuplicate ? q.next : v.next]!;
    const changed = {
      minX: Math.min(p.x, end.x, v.x),
      maxX: Math.max(p.x, end.x, v.x),
      minY: Math.min(p.y, end.y, v.y),
      maxY: Math.max(p.y, end.y, v.y),
    };
    for (const [w, ear] of withheld) {
      if (
        dropsSinceWithheldRetry >= 64 ||
        (ear.minX <= changed.maxX && changed.minX <= ear.maxX &&
          ear.minY <= changed.maxY && changed.minY <= ear.maxY)
      ) {
        enqueue(w);
        withheld.delete(w);
      }
    }
    if (dropsSinceWithheldRetry >= 64) dropsSinceWithheldRetry = 0;
  }
  if (count === nodes.length) return ring;
  return nodes.filter((node) => node.alive).map((node) => node.coord);
}

/** 上記の（ア）〜（エ）を判定する。除去してよい場合にのみ真を返す。 */
function foldTipDropIsSafe(
  op: BooleanOp,
  isOuter: boolean,
  nodes: readonly FoldNode[],
  v: FoldNode,
  p: FoldNode,
  q: FoldNode,
  area2: bigint,
): boolean {
  const dropDuplicate = p.x === q.x && p.y === q.y;
  const end = dropDuplicate ? nodes[q.next]! : q;
  // 新しくできる辺の長さが 0 になる場合は除去しない。
  if (p.x === end.x && p.y === end.y) return false;
  // （ア）。面積が変わらないもの（一直線の折り返しなど）は、（ウ）だけを調べる。取り除かないと、
  // 辺が重なったまま残り、全部が拒否になる。
  const delta =
    BigInt(p.x - v.x) * BigInt(q.y - v.y) - BigInt(p.y - v.y) * BigInt(q.x - v.x);
  if (area2 === 0n) return false;
  if (delta !== 0n) {
    const after = area2 + delta;
    if (after === 0n || (after > 0n) !== (area2 > 0n)) return false;
    const landSign =
      (isOuter ? 1 : -1) * (area2 > 0n ? 1 : -1) * (delta > 0n ? 1 : -1);
    if (landSign !== (op === BOOLEAN_OP.Union ? 1 : -1)) return false;
    // （エ）除去後のリングの平均幅が格子間隔以下なら除去しない。
    let longest = 0;
    for (const node of nodes) {
      if (!node.alive || node === v || (dropDuplicate && node === q)) continue;
      const next = node === p ? end : nodes[node.next]!;
      longest = Math.max(longest, Math.hypot(next.x - node.x, next.y - node.y));
    }
    if (Math.abs(Number(after)) <= longest) return false;
    // （イ）先端と両隣が作る三角形の内部および辺上に、同じリングの他の頂点がないこと。
    const minX = Math.min(p.x, v.x, q.x);
    const maxX = Math.max(p.x, v.x, q.x);
    const minY = Math.min(p.y, v.y, q.y);
    const maxY = Math.max(p.y, v.y, q.y);
    const orient = (a: FoldNode, b: FoldNode, r: FoldNode): bigint =>
      BigInt(b.x - a.x) * BigInt(r.y - a.y) - BigInt(b.y - a.y) * BigInt(r.x - a.x);
    for (const node of nodes) {
      if (!node.alive || node === v || node === p || node === q) continue;
      if (node.x < minX || node.x > maxX || node.y < minY || node.y > maxY) continue;
      const o1 = orient(p, v, node);
      const o2 = orient(v, q, node);
      const o3 = orient(q, p, node);
      if ((o1 >= 0n && o2 >= 0n && o3 >= 0n) || (o1 <= 0n && o2 <= 0n && o3 <= 0n)) {
        return false;
      }
    }
  }
  // （ウ）新しくできる辺が、隣り合わない辺と交差しない、かつ重ならないこと。
  for (const node of nodes) {
    if (!node.alive || node === v || (dropDuplicate && node === q)) continue;
    const next = nodes[node.next]!;
    if (!next.alive || node === p || next === p || node === end || next === end) continue;
    // 外接矩形で先に候補を絞る。
    if (
      Math.max(Math.min(p.x, end.x), Math.min(node.x, next.x)) >
        Math.min(Math.max(p.x, end.x), Math.max(node.x, next.x)) ||
      Math.max(Math.min(p.y, end.y), Math.min(node.y, next.y)) >
        Math.min(Math.max(p.y, end.y), Math.max(node.y, next.y))
    ) {
      continue;
    }
    const relation = segmentsIntersect(p.coord, end.coord, node.coord, next.coord).relation;
    if (relation === SEGMENT_RELATION.Proper || relation === SEGMENT_RELATION.Collinear) {
      return false;
    }
  }
  return true;
}

function isSubGridFoldTip(p: FoldNode, v: FoldNode, q: FoldNode): boolean {
  // 外積が倍精度に収まらないことがあるので、際どいときだけ BigInt で計算する。
  const px = p.x - v.x;
  const py = p.y - v.y;
  const qx = q.x - v.x;
  const qy = q.y - v.y;
  if (px * qx + py * qy <= 0) return false; // 両隣が反対側にあるため通過点である。
  // 角ではなく、折り返しか。際どいときに間違えても、1 目盛り以下の違いにしかならないので、
  // 浮動小数で足りる。
  const sinAngle =
    Math.abs(px * qy - py * qx) / (Math.hypot(px, py) * Math.hypot(qx, qy));
  if (!(sinAngle <= 0.01)) return false;
  // 短い辺が、長い辺から 1 目盛り以内にあるか。どちらが短くてもよいように、両方を試す。
  return (
    endWithinOneCellOfEdge(px, py, qx, qy) || endWithinOneCellOfEdge(qx, qy, px, py)
  );
}

/** 辺 (ex, ey) の端が、辺 (ax, ay) の範囲の中で、1 目盛り以内にあるか。 */
function endWithinOneCellOfEdge(ax: number, ay: number, ex: number, ey: number): boolean {
  const along = ax * ex + ay * ey; // 辺への端点の射影 × |edge|。
  const edgeLenSq = ax * ax + ay * ay;
  if (along <= 0 || along > edgeLenSq) return false;
  const cross = ax * ey - ay * ex; // 垂線の長さ × |edge|（格子単位）。
  // |cross| <= |edge| なら、距離は 1 目盛り以下。際どいときだけ BigInt で計算する。
  const ratio = Math.abs(cross) / Math.sqrt(edgeLenSq);
  if (ratio < 0.5) return true;
  if (ratio > 2) return false;
  const bCross = BigInt(ax) * BigInt(ey) - BigInt(ay) * BigInt(ex);
  return bCross * bCross <= BigInt(ax) * BigInt(ax) + BigInt(ay) * BigInt(ay);
}

/**
 * 結果を格子に丸め、細い折り返しと一直線の輪を取り除き、検査する。
 *
 * 丸めないと、斜めの辺の交点が格子から外れ、共有頂点が合わなくなったり、計算の順で結果が
 * 変わったりする。丸めて頂点が 3 つ未満になった輪は、黙って消さずに拒否する。例外は
 * `allowCollapsedTrimTriangle` のときだけ。
 */
function finalizeOk(op: BooleanOp, raw: GeoMultiPolygon, allowCollapsedTrimTriangle = false): BooleanOpResult {
  const quantized = quantizeMultiPolygon(raw);
  const result: GeoMultiPolygon = dropCollinearRings(dropSubGridFoldBacks(op, quantized));
  const violations = checkMultiPolygonInvariants(result);
  if (violations.length > 0) {
    // 取り除く前の形が検査を通るなら、そちらを使う。
    const before = dropCollinearRings(quantized);
    if (checkMultiPolygonInvariants(before).length === 0) {
      return { status: BOOLEAN_OP_STATUS.Ok, result: before };
    }
    // 重なりを削る計算だけの例外。もとが 3 頂点で、丸めて 2 頂点になった独立した面を、1 つだけ取り
    // 除いてよい。
    if (allowCollapsedTrimTriangle && op === BOOLEAN_OP.Difference) {
      const candidate = removeOneCollapsedTrimTriangle(raw, quantized);
      if (candidate !== undefined) return { status: BOOLEAN_OP_STATUS.Ok, result: candidate };
    }
    return { status: BOOLEAN_OP_STATUS.Rejected, op, violations };
  }
  return { status: BOOLEAN_OP_STATUS.Ok, result };
}

/**
 * 3 頂点のうち 2 つが同じ点に丸められた面を探す。安全は、残りの形の検査と、呼び出し側の面積の
 * 検算で守る。
 */
function removeOneCollapsedTrimTriangle(
  raw: GeoMultiPolygon,
  quantized: GeoMultiPolygon,
): GeoMultiPolygon | undefined {
  const collapsed = quantized.map((poly, index) => ({ poly, index })).filter(({ poly, index }) =>
    poly.length === 1 && poly[0]!.length === 2 &&
    raw[index]?.length === 1 && raw[index]![0]!.length === 3,
  );
  if (collapsed.length !== 1 || quantized.length < 2) return undefined;
  const { index } = collapsed[0]!;
  const r = raw[index]![0]!;
  const pair = r.flatMap((p, i) => r.slice(i + 1).map(q => [p,q] as const)).find(([p,q]) =>
    toCell(p.lon) === toCell(q.lon) && toCell(p.lat) === toCell(q.lat),
  );
  if (pair === undefined) return undefined;
  const [a,b] = pair;
  const c = r.find(p => p !== a && p !== b)!;
  const short = Math.hypot(b.lon-a.lon,b.lat-a.lat);
  const long = Math.hypot(c.lon-a.lon,c.lat-a.lat);
  const area2 = Math.abs((b.lon-a.lon)*(c.lat-a.lat)-(b.lat-a.lat)*(c.lon-a.lon));
  if (!(short > 0 && short <= Math.SQRT2 / QUANTIZE_SCALE && area2 > 0 &&
    area2 <= Math.SQRT2 / QUANTIZE_SCALE * long)) return undefined;
  const remaining = dropCollinearRings(dropSubGridFoldBacks(
    BOOLEAN_OP.Difference, quantized.filter((_, i) => i !== index),
  ));
  return remaining.length > 0 && checkMultiPolygonInvariants(remaining).length === 0
    ? remaining : undefined;
}

/** 和集合（A ∪ B）を求める。すべての片を返す。 */
export function union(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Union, a, b);
}

/** 差集合（A \ B）を求める。複数片に分かれることがあり、すべての片を返す。 */
export function difference(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Difference, a, b);
}

/** 面積の検算をする、重なりを削る計算だけが使う。通常の difference が拒否された後に呼ぶ。 */
export function differenceWithCollapsedTrimTriangle(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Difference, a, b, false, undefined, true);
}

/** 削減で生じる境界に、引く側の元の一直線上の頂点を、未丸めの交点をもとに照合して戻す。 */
export function differenceWithClipBoundary(
  a: GeoMultiPolygon,
  b: GeoMultiPolygon,
  allowed: readonly WorldCoordinate[],
): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Difference, a, b, false, allowed);
}

/** 共通部分（A ∩ B）を求める。互いに離れた複数片になることがあり、すべての片を返す。 */
export function intersection(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Intersection, a, b);
}

/**
 * {@link settle} が組み直す回数の上限。ほとんどは 3 回以内で終わる。共通部分では、
 * 半分まで終わらなければ細い面を（{@link dropThinPieces}）、4 分の 3 まで終わらなければいちばん
 * 小さい面を（{@link dropSmallestPiece}）取り除く。
 */
const SETTLE_LIMIT = 16;

/**
 * 共通部分。{@link intersection} が断る形でも答えを出す。重なりを調べるときのように、
 * 「無い」と間違えてはいけない所で使う。
 *
 * `intersection` が断るのは、交点を格子に丸めた後の形が検査に落ちるため。次のように直す。
 * - 細い面が 2 頂点につぶれる → 取り除く。
 * - 尖った先で、丸めた辺が交わる → 辺を近くの頂点に通し（{@link bendThroughNearVertices}）、
 *   もう一度計算する。
 * - ライブラリが例外を投げる → 重なる所の近くを原点にして、格子の整数で計算する。だめなら原点を
 *   変える。
 *
 * 分割と穴あけでは、これだけを使わない。交点に新しい頂点ができ、もう片方の面と合わなくなる。
 * 内側と外側を一緒に組み直す {@link settledCut} を使う。
 */
export function settledIntersection(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  const direct = intersection(a, b);
  return isOk(direct) ? direct : settle(BOOLEAN_OP.Intersection, a, b);
}

/**
 * 差（A − B）を、格子の整数で計算し直す。{@link difference} が拒否した場合や、面積が合わない場合に
 * 使う。ライブラリが「何も引かない」結果を返すこともあるので、呼び出し側は面積を必ず確かめる。
 */
export function settledDifference(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return settle(BOOLEAN_OP.Difference, a, b);
}

/**
 * 和（A ∪ B）。{@link union} が断る形でも答えを出す。下位領域を合わせる計算だけが使う。
 *
 * 片方の角がもう片方の斜めの辺に触れると、計算の誤差で、2 つの面が角でつながった
 * 1 つの輪になり、断られる。格子の整数で計算し直すと、別々の面になる。
 *
 * 入力がもともと壊れているときと、面積が「2 つの和 − 共通部分」に合わないときは、断る。
 */
export function settledUnion(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  const direct = union(a, b);
  if (isOk(direct)) return direct;
  let operands: readonly GeoMultiPolygon[];
  try {
    operands = [a, b].map(quantizeMultiPolygon);
  } catch {
    return direct; // 非数の座標またはオーバーフロー。
  }
  if (operands.some((mp) => checkMultiPolygonInvariants(mp).length > 0)) return direct;
  // ここでは度のままの計算は試さない。`union` が拒否した形では、同じ例外になりやすい。
  const common = settle(BOOLEAN_OP.Intersection, a, b);
  if (!isOk(common)) return direct;
  const parts = operands.flat();
  const before = landAndPerimeter(parts);
  const expected = before.land - landAndPerimeter(common.result).land;
  // 頂点を 1 格子動かしても、面積の変化は「周の長さ × 格子間隔」を超えない。
  const accepts = (result: GeoMultiPolygon): boolean =>
    Math.abs(expected - landAndPerimeter(result).land) <= before.perimeter / QUANTIZE_SCALE && coversVertices(result, parts);
  // とても細い針は、辺を近くの頂点に寄せるとつぶれる。つぶれたら、寄せずに組み直す。
  for (const rejoin of [bendThroughNearVertices, (rounded: LibMultiPolygon) => rounded]) {
    const settled = settle(BOOLEAN_OP.Union, a, b, { accepts, rejoin });
    if (isOk(settled)) return settled;
  }
  return direct;
}

/**
 * `area` が、`parts` の頂点を全部含むか（2 目盛りまでの外れは許す）。和と共通部分が同じ
 * 面をそろって見落とすと、面積の比較では気付けない。
 */
function coversVertices(area: GeoMultiPolygon, parts: GeoMultiPolygon): boolean {
  const key = (p: WorldCoordinate): string => `${String(toCell(p.lon))},${String(toCell(p.lat))}`;
  const kept = new Set(area.flat(2).map(key));
  const nearBoundary = (p: WorldCoordinate): boolean =>
    area.some((poly) => poly.some((ring) => ring.some((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      const [dx, dy, x, y] = [b.lon - a.lon, b.lat - a.lat, p.lon - a.lon, p.lat - a.lat];
      const at = Math.min(1, Math.max(0, (x * dx + y * dy) / (dx * dx + dy * dy)));
      return Math.hypot(x - at * dx, y - at * dy) <= 2 / QUANTIZE_SCALE;
    })));
  return parts.flat(2).every((p) =>
    kept.has(key(p)) || locatePointInMultiPolygon(p, area) !== POINT_LOCATION.Outside || nearBoundary(p));
}

/** 土地の面積（度の 2 乗）と、輪の長さの合計（度）。面どうしの重なりは、重ねて数える。 */
function landAndPerimeter(mp: GeoMultiPolygon): { readonly land: number; readonly perimeter: number } {
  let land = 0;
  let perimeter = 0;
  for (const poly of mp) {
    poly.forEach((ring, index) => {
      land += (Math.abs(planarRingSignedAreaX2(ring)) / 2) * (index === 0 ? 1 : -1);
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length]!;
        perimeter += Math.hypot(q.lon - p.lon, q.lat - p.lat);
      });
    });
  }
  return { land, perimeter };
}

/** {@link settle} の組み直し方。 */
interface Rebuild {
  /**
   * 検査を通った形を使ってよいか。1 点だけでつながった針は、折り返しとして消えても検査を通るが、
   * 土地が減る。拒否すれば、消す前の形から組み直す。
   */
  readonly accepts: (result: GeoMultiPolygon) => boolean;
  /** 丸めた形状を計算ライブラリへ通す前に、辺を直す。 */
  readonly rejoin: (rounded: LibMultiPolygon) => LibMultiPolygon;
}

/**
 * {@link settledIntersection}・{@link settledDifference}・{@link settledUnion} の本体。
 * 格子の整数で計算し、検査を通るまで組み直す。
 *
 * 同じ形でも、原点の置き方で例外になることがある。例外なら {@link settleOrigins} の次の
 * 原点でやり直す。組み直しの上限に達したときは、原点を変えずに断る。
 */
function settle(
  op: BooleanOp,
  a: GeoMultiPolygon,
  b: GeoMultiPolygon,
  rebuild: Rebuild = { accepts: () => true, rejoin: bendThroughNearVertices },
): BooleanOpResult {
  const rejected: BooleanOpResult = { status: BOOLEAN_OP_STATUS.Rejected, op, violations: [] };
  let subject: GeoMultiPolygon;
  let clip: GeoMultiPolygon;
  try {
    subject = quantizeMultiPolygon(a).filter((poly) => (poly[0]?.length ?? 0) > 0);
    clip = quantizeMultiPolygon(b).filter((poly) => (poly[0]?.length ?? 0) > 0);
  } catch {
    return rejected; // 非数の座標またはオーバーフロー。
  }
  for (const origin of settleOrigins(subject, clip)) {
    try {
      return settleAround(op, subject, clip, origin, rebuild);
    } catch {
      // 計算ライブラリの例外が出たため、次の原点でやり直す。
    }
  }
  return rejected;
}

/** {@link settle} の 1 回分。`origin` を原点にする。例外はそのまま投げる。 */
function settleAround(
  op: BooleanOp,
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  origin: Cell,
  { accepts, rejoin }: Rebuild,
): BooleanOpResult {
  let violations: readonly InvariantViolation[] = [];
  let raw = runKernel(op, toCells(subject, origin), toCells(clip, origin));
  for (let i = 0; i < SETTLE_LIMIT; i += 1) {
    const rounded = dropCollinearRings(dropCollapsedRings(quantizeMultiPolygon(fromCells(raw, origin))));
    // 折り返しを取り除くと、検査に落ちることがある。取り除く前の形も検査し、次もそちらから
    // 組み直す。
    const trimmed = dropCollinearRings(dropSubGridFoldBacks(op, rounded));
    for (const result of [trimmed, rounded]) {
      violations = checkMultiPolygonInvariants(result);
      if (violations.length === 0 && accepts(result)) return { status: BOOLEAN_OP_STATUS.Ok, result };
    }
    // 組み直しの元になる形状が検査を通っても退けられたなら、組み直しても土地は戻らない。
    if (violations.length === 0) break;
    raw = normalizeUnion(rejoin(toCells(rounded, origin)));
    if (op === BOOLEAN_OP.Intersection && i >= SETTLE_LIMIT / 2) raw = dropThinPieces(raw);
    if (op === BOOLEAN_OP.Intersection && i >= (SETTLE_LIMIT * 3) / 4) raw = dropSmallestPiece(raw);
  }
  return { status: BOOLEAN_OP_STATUS.Rejected, op, violations };
}

/** 座標の格子上の整数点。 */
interface Cell {
  readonly x: number;
  readonly y: number;
}

/** {@link settle} が順に試す原点。重なる所の中央・引く側の最初の角・引かれる側の最初の角。 */
function settleOrigins(subject: GeoMultiPolygon, clip: GeoMultiPolygon): Cell[] {
  const corners = [clip, subject].flatMap((mp) => {
    const corner = mp[0]?.[0]?.[0];
    return corner === undefined ? [] : [{ x: toCell(corner.lon), y: toCell(corner.lat) }];
  });
  return [centerOfSharedBox(subject, clip), ...corners];
}

/** 2 つの形状の外接矩形が重なる範囲の中央（座標の格子上の整数）。 */
function centerOfSharedBox(a: GeoMultiPolygon, b: GeoMultiPolygon): Cell {
  const boxes = [a, b].map((mp) => {
    const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const poly of mp) {
      for (const c of poly[0] ?? []) {
        const x = toCell(c.lon);
        const y = toCell(c.lat);
        box.minX = Math.min(box.minX, x);
        box.minY = Math.min(box.minY, y);
        box.maxX = Math.max(box.maxX, x);
        box.maxY = Math.max(box.maxY, y);
      }
    }
    return box;
  });
  const [p, q] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
  return {
    x: Math.round((Math.max(p.minX, q.minX) + Math.min(p.maxX, q.maxX)) / 2),
    y: Math.round((Math.max(p.minY, q.minY) + Math.min(p.maxY, q.maxY)) / 2),
  };
}

/** 度単位の座標を、`origin` からの座標の格子の整数値へ変換する。 */
function toCells(mp: GeoMultiPolygon, origin: Cell): LibMultiPolygon {
  return mp.map((poly) =>
    poly.map((ring) => ring.map((c) => [toCell(c.lon) - origin.x, toCell(c.lat) - origin.y] as LibPair)),
  );
}

/** {@link toCells} の逆。格子の間の点は、ここで丸める。 */
function fromCells(mp: LibMultiPolygon, origin: Cell): GeoMultiPolygon {
  return libMultiPolygonToGeo(
    mp.map((poly) =>
      poly.map((ring) =>
        ring.map(([x, y]) => [
          (Math.round(x) + origin.x) / QUANTIZE_SCALE,
          (Math.round(y) + origin.y) / QUANTIZE_SCALE,
        ] as LibPair),
      ),
    ),
  );
}

/**
 * 辺が、ほかの頂点のすぐそば（半目盛り以内）を通るなら、その頂点を通るように折る。
 * 折らずに組み直すと、ほぼ平行な 2 辺の交点が毎回 1 目盛りずつ動き、終わらないことがある。
 */
function bendThroughNearVertices(mp: LibMultiPolygon): LibMultiPolygon {
  const vertices = mp.flat(2).sort((p, q) => p[0] - q[0]);
  const firstFrom = (x: number): number => {
    let lo = 0;
    let hi = vertices.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (vertices[mid]![0] < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return mp.map((poly) =>
    poly.map((ring) =>
      ring.flatMap((a, i) => {
        const b = ring[(i + 1) % ring.length]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const main = Math.abs(dx) >= Math.abs(dy) ? 0 : 1; // 変化量の大きい軸。ずれはもう一方の軸で測る。
        const run = main === 0 ? dx : dy;
        const slope = (main === 0 ? dy : dx) / run;
        const maxX = Math.max(a[0], b[0]);
        const through = new Map<number, LibPair>();
        for (let k = firstFrom(Math.min(a[0], b[0])); k < vertices.length && vertices[k]![0] <= maxX; k += 1) {
          const v = vertices[k]!;
          const along = v[main] - a[main];
          if (along / run <= 0 || along / run >= 1) continue;
          if (Math.abs(a[1 - main]! + slope * along - v[1 - main]!) <= 0.5) through.set(along, v);
        }
        return [a, ...[...through].sort(([p], [q]) => (p - q) * Math.sign(run)).map(([, v]) => v)];
      }),
    ),
  );
}

/**
 * 1 目盛りより細いとみなす幅の上限（目盛り。測り方は {@link isSliverPolygon}）。帯なら幅 0.5、
 * 細長い三角形なら高さ 1 まで。これより細い土地は、引いても丸めで元に戻る。
 */
const BELOW_GRID_WIDTH = 0.5;

/**
 * 丸めた後の形に使う上限。丸めると少し太くなることがあるので、{@link BELOW_GRID_WIDTH} より
 * 広くする。1 にすると、広い所を見落とす。
 */
const BELOW_GRID_WIDTH_ROUNDED = 0.75;

/**
 * 全体が細い面を取り除く（{@link BELOW_GRID_WIDTH_ROUNDED}）。細い面どうしが交わったまま組み
 * 直しが終わらず、大きい面まで返せなくなるのを防ぐ。
 *
 * 組み直しで終わる形には使わない。面積の検算が変わるため。差にも使わない。残るはずの土地が
 * 消えても、面積の検算では気付けない。
 */
function dropThinPieces(mp: LibMultiPolygon): LibMultiPolygon {
  return mp.filter((poly) => !isSliverPolygon(poly, BELOW_GRID_WIDTH_ROUNDED));
}

/**
 * いちばん小さい面を取り除く。それでも組み直しが終わらないときに使う。断ると、大きい重なりまで
 * 「無い」とされる。消した分は、次に調べたときに見つかる。
 */
function dropSmallestPiece(mp: LibMultiPolygon): LibMultiPolygon {
  if (mp.length < 2) return mp;
  const areas = mp.map((poly) => Math.abs(planarRingSignedAreaX2(poly[0]!.map(([lon, lat]) => ({ lon, lat })))));
  const smallest = areas.indexOf(Math.min(...areas));
  return mp.filter((_, i) => i !== smallest);
}

/**
 * 共通部分 `overlap` が、1 目盛りより細い面だけでできているか。細い重なりは、どちらの面から
 * 引いても丸めで残るので、解決が終わらない。
 *
 * 丸める前と後の両方で、全部の面が細いときだけ真にする。丸めた後だけを見ると、少し太い面まで細く
 * 見える。丸める前を計算できなければ偽。
 */
export function overlapIsBelowGrid(a: GeoMultiPolygon, b: GeoMultiPolygon, overlap: GeoMultiPolygon): boolean {
  if (!toCells(overlap, { x: 0, y: 0 }).every((poly) => isSliverPolygon(poly, BELOW_GRID_WIDTH_ROUNDED))) return false;
  let subject: GeoMultiPolygon;
  let clip: GeoMultiPolygon;
  try {
    subject = quantizeMultiPolygon(a).filter((poly) => (poly[0]?.length ?? 0) > 0);
    clip = quantizeMultiPolygon(b).filter((poly) => (poly[0]?.length ?? 0) > 0);
  } catch {
    return false;
  }
  for (const origin of settleOrigins(subject, clip)) {
    try {
      const raw = runKernel(BOOLEAN_OP.Intersection, toCells(subject, origin), toCells(clip, origin));
      return raw.every((poly) => isSliverPolygon(poly, BELOW_GRID_WIDTH));
    } catch {
      // 計算ライブラリの例外。次の原点で計算する。
    }
  }
  return false;
}

/** 丸めで頂点が 3 つ未満になった輪を取り除く。外周がつぶれたら、面ごと取り除く。 */
function dropCollapsedRings(mp: GeoMultiPolygon): GeoMultiPolygon {
  return mp
    .filter((poly) => (poly[0]?.length ?? 0) >= 3)
    .map((poly) => poly.filter((ring) => ring.length >= 3));
}

/** 閉じた分断線で使う 2 片を返す。境界の元の頂点を戻してから、通常の量子化と検査を通す。 */
export function cutWithBoundary(
  subject: GeoMultiPolygon, clip: GeoMultiPolygon,
): readonly [BooleanOpResult, BooleanOpResult] {
  return [
    runBooleanOp(BOOLEAN_OP.Intersection, subject, clip, true),
    runBooleanOp(BOOLEAN_OP.Difference, subject, clip, true),
  ];
}

/**
 * 面を閉じた形の内側と外側（この順）に、格子の整数で分ける。共通部分を度のまま、差を格子の整数で
 * 求めると、ほぼ平行な辺の交点が 1〜2 目盛り食い違い、2 つの片で同じ切り口が別の座標になる。
 */
export function settledCut(
  subject: GeoMultiPolygon, clip: GeoMultiPolygon,
): readonly [BooleanOpResult, BooleanOpResult] {
  return [settle(BOOLEAN_OP.Intersection, subject, clip), settle(BOOLEAN_OP.Difference, subject, clip)];
}

/**
 * 差と共通部分を 1 回の走査で求める。結果は `difference` と `intersection` を別々に呼んだときと同じ。
 */
export function differenceAndIntersection(
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
): readonly [BooleanOpResult, BooleanOpResult] {
  const rejected = (op: BooleanOp): BooleanOpResult => ({
    status: BOOLEAN_OP_STATUS.Rejected,
    op,
    violations: [],
  });
  let subjectLib: LibMultiPolygon;
  let clipLib: LibMultiPolygon;
  try {
    subjectLib = prepareLib(subject).libMp;
    clipLib = prepareLib(clip).libMp;
  } catch {
    return [rejected(BOOLEAN_OP.Difference), rejected(BOOLEAN_OP.Intersection)];
  }
  if (subjectLib.length === 0) {
    return [
      finalizeOk(BOOLEAN_OP.Difference, EMPTY_MULTI_POLYGON, false),
      finalizeOk(BOOLEAN_OP.Intersection, EMPTY_MULTI_POLYGON, false),
    ];
  }
  if (clipLib.length === 0) {
    return [
      runKernelAndConvert(BOOLEAN_OP.Difference, () => libMultiPolygonToGeo(polygonClipping.union(subjectLib))),
      finalizeOk(BOOLEAN_OP.Intersection, EMPTY_MULTI_POLYGON, false),
    ];
  }
  if (endlessPairs.some(([a, b]) => sameLib(a, subjectLib) && sameLib(b, clipLib))) {
    return [rejected(BOOLEAN_OP.Difference), rejected(BOOLEAN_OP.Intersection)];
  }
  let raw: ReturnType<typeof polygonClipping.differenceAndIntersection>;
  try {
    raw = polygonClipping.differenceAndIntersection(subjectLib, clipLib);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Infinite loop') && !boxesApart(subjectLib, clipLib)) {
      endlessPairs.unshift([subjectLib, clipLib]);
      endlessPairs.length = Math.min(endlessPairs.length, ENDLESS_PAIRS);
    }
    return [rejected(BOOLEAN_OP.Difference), rejected(BOOLEAN_OP.Intersection)];
  }
  const diffRes = raw.diff.ok
    ? runKernelAndConvert(BOOLEAN_OP.Difference, () => libMultiPolygonToGeo(raw.diff.geom))
    : rejected(BOOLEAN_OP.Difference);
  const interRes = raw.inter.ok
    ? runKernelAndConvert(BOOLEAN_OP.Intersection, () => libMultiPolygonToGeo(raw.inter.geom))
    : rejected(BOOLEAN_OP.Intersection);
  return [diffRes, interRes];
}

/** 穴の無い輪 1 つを、面の形にする。 */
export function multiPolygonFromRing(ring: GeoRing): GeoMultiPolygon {
  return [[ring]];
}

