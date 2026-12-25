// U06 boolean-op wrappers — THE single window to `polygon-clipping` (spec §目的 /
// 注意点「ラッパが唯一の窓口」). Upper units MUST call union / difference /
// intersection here and never import `polygon-clipping` directly; this is the
// only module in the codebase that imports it, and the layer-direction lint plus
// upper-unit tests keep it that way.
//
// Every op runs the mandatory defense pipeline (R2), with no bypass path:
//   1. quantize all inputs onto the shared integer grid (./quantize),
//   2. call the library kernel,
//   3. re-check the result against domain invariants (./invariants),
//   4. on violation, return a discriminated *rejection* instead of the result.
//
// 教訓5.1 (集合演算は複数片を返す前提): the result is always a GeoMultiPolygon
// holding every piece the kernel returned — we never take only the first
// polygon/ring. An empty result (e.g. a difference that vanishes, or a
// non-overlapping intersection) is a successful empty multi-polygon, NOT a
// rejection (教訓5.18).

// `polygon-clipping`'s ESM build has ONLY a default export — an object carrying
// `.union` / `.difference` / `.intersection` / `.xor` — and ships NO named
// exports. Pulling the kernels in by name (`import { union } ...`) or reaching
// for them on a namespace import (`import * as pc` then `pc.union`) builds to a
// runtime `undefined` and triggers Rollup/Vite "X is not exported" warnings; the
// default import is the only shape that resolves at runtime. Under our
// esModuleInterop config TypeScript already types this synthesized default as the
// module namespace ({ union, difference, intersection, xor } with the correct
// signatures), so no extra typing or cast is needed.
import polygonClipping from 'polygon-clipping';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import {
  checkMultiPolygonInvariants,
  type InvariantViolation,
} from './invariants';
import {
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

/**
 * Discriminated result of a boolean op (spec §実装方針「判別共用体」). Either the
 * full multi-polygon result (`ok`, possibly empty) or a `rejected` carrying the
 * invariant violations the defense layer found. No exceptions for the禁止条件
 * path — the caller handles rejection by type (FR-32 / FR-25 / 教訓5.26).
 */
export type BooleanOpResult =
  | { readonly status: typeof BOOLEAN_OP_STATUS.Ok; readonly result: GeoMultiPolygon }
  | {
      readonly status: typeof BOOLEAN_OP_STATUS.Rejected;
      readonly op: BooleanOp;
      readonly violations: readonly InvariantViolation[];
    };

/** True iff the op succeeded (narrow on this for the `result` field). */
export function isOk(
  r: BooleanOpResult,
): r is { status: typeof BOOLEAN_OP_STATUS.Ok; result: GeoMultiPolygon } {
  return r.status === BOOLEAN_OP_STATUS.Ok;
}

// --- library adapter (the ONLY place library tuple shapes appear) -----------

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
    // Drop polygon-clipping's repeated closing vertex (it returns first===last).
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
  // Every piece and every ring is converted — 片落とし禁止 (教訓5.1).
  return mp.map((poly) => poly.map((ring) => libRingToRing(ring)));
}

// --- the pipeline -----------------------------------------------------------

function runKernel(
  op: BooleanOp,
  subjectLib: LibMultiPolygon,
  clipLib: LibMultiPolygon,
): LibMultiPolygon {
  switch (op) {
    case BOOLEAN_OP.Union:
      return polygonClipping.union(subjectLib, clipLib);
    case BOOLEAN_OP.Difference:
      return polygonClipping.difference(subjectLib, clipLib);
    case BOOLEAN_OP.Intersection:
      return polygonClipping.intersection(subjectLib, clipLib);
    default: {
      // Exhaustiveness without importing assertNever's throw path into the happy
      // route; an unknown op is a programming error.
      const never: never = op;
      throw new Error(`Unknown boolean op: ${String(never)}`);
    }
  }
}

/**
 * Run one boolean op through the full defense pipeline. Internal; the three
 * named exports below are the public window. Quantization is unconditional —
 * there is no path to the kernel that skips it (acceptance criterion 2:
 * 量子化を迂回する経路が存在しない).
 */
function runBooleanOp(
  op: BooleanOp,
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  keepCutBoundary = false,
  clipBoundaryPoints?: readonly WorldCoordinate[],
  allowCollapsedTrimTriangle = false,
): BooleanOpResult {
  // The WHOLE pipeline — input quantization, kernel call, AND output conversion —
  // runs inside one R2 try/catch. INPUT quantization is not safe to run outside it:
  // `quantizeCoordinate` re-mints each coordinate through `createCoordinate`, whose
  // finite + magnitude guards THROW on a pathological scalar (e.g. a corrupted
  // load carrying lon = 1e302, which the persistence schema's `.finite()` admits).
  // If that throw escaped here it would break the R2 "never throw, always a
  // discriminated rejection" contract — so it must be caught and mapped to a
  // rejection like every other degeneracy (病的入力の落とし穴 / 教訓5.26).
  return runKernelAndConvert(op, () => {
    // 1. Quantize (front half of R2 defense). Acceptance criterion 2: there is no
    // path to the kernel that skips quantization.
    const qSubject = quantizeMultiPolygon(subject);
    const qClip = quantizeMultiPolygon(clip);

    // The kernel rejects polygons with empty ring lists; an empty subject means an
    // empty result for every op except where the kernel would throw, so short-out.
    const subjectLib = multiPolygonToLib(qSubject).filter(
      (poly) => poly.length > 0 && poly[0]!.length > 0,
    );
    const clipLib = multiPolygonToLib(qClip).filter(
      (poly) => poly.length > 0 && poly[0]!.length > 0,
    );

    if (subjectLib.length === 0) {
      // Union with empty subject == clip; difference/intersection == empty.
      if (op === BOOLEAN_OP.Union) {
        // The kernel normalize call (normalizeUnion) and the lib->geo conversion
        // can both throw on degenerate clip input — the kernel itself can throw on
        // some degenerate ring lists, and conversion throws (RangeError) if the
        // kernel emits a non-finite vertex (createCoordinate's finite guard).
        return libMultiPolygonToGeo(normalizeUnion(clipLib));
      }
      return EMPTY_MULTI_POLYGON;
    }

    // 2. Kernel + 3/4 conversion: the kernel can throw on degenerate input, and
    // the lib->geo conversion can throw (RangeError) if the kernel emits a
    // non-finite vertex.
    const raw = libMultiPolygonToGeo(runKernel(op, subjectLib, clipLib));
    if (keepCutBoundary) return restoreCutBoundary(raw, qSubject, qClip);
    if (clipBoundaryPoints !== undefined && clipBoundaryPoints.length > 0) {
      // 引く側の境の元頂点のうち、呼び手が共有してよいと認めたものだけを戻す。
      // 連続の経度の枠へ載せた写しも、格子上で 360 度を法とする同じ鍵で読む。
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
 * Run a kernel-call-plus-conversion thunk inside the R2 try/catch and finalize.
 *
 * The entire critical section — calling the `polygon-clipping` kernel AND
 * converting its tuple output back to domain `GeoMultiPolygon` — runs inside one
 * try/catch. The kernel can throw on degenerate input (e.g. an outer ring with
 * an empty hole list), and the conversion can throw a `RangeError` from
 * `createCoordinate`'s finite guard when the kernel emits a NaN/±Infinity vertex
 * on degenerate geometry. Either throw is mapped to a discriminated rejection so
 * the defense layer never propagates an exception to the caller.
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
    // A kernel throw, or a non-finite vertex tripping createCoordinate's finite
    // guard, is treated as a rejection — never a silent empty success or an
    // escaping exception. The defense layer must surface it (R2).
    return {
      status: BOOLEAN_OP_STATUS.Rejected,
      op,
      violations: [],
    };
  }
  return finalizeOk(op, geo, allowCollapsedTrimTriangle);
}

/**
 * Normalize a single (clip) multi-polygon through the kernel for the empty-subject
 * union branch. A single-argument `union(clip)` is the kernel's idempotent
 * normalize path; passing the same polygon twice (`union(clip, clip)`) only
 * inflates the sweep-line event count and memory for no behavioural gain, so we
 * call it with one argument (Codex perf指摘). An empty clip needs no kernel call.
 */
function normalizeUnion(clip: LibMultiPolygon): LibMultiPolygon {
  if (clip.length === 0) return [];
  return polygonClipping.union(clip);
}

/**
 * Drop rings that are collinear on the quantization grid from a kernel result
 * (B409). Such a ring bounds no area — the kernel emits one when e.g. an input
 * already carries an area-less piece, or re-quantization collapses a sliver
 * thinner than the grid onto one line — and keeping it would let an area-less
 * piece or hole reach a committed shape.
 *
 * Dropping, not rejecting, is the point: this exit also serves intermediate
 * arithmetic, area bookkeeping checks, overlap detection, and assembling an
 * upper region's shape from its children. Rejecting the whole op over one
 * area-less ring refused operations whose real result was clean (a parent
 * shape that could not be assembled blocked an unrelated affiliation change;
 * an intersection read as "no overlap" hid a real overlap). A collinear ring
 * is not land, so dropping it changes no area and leaves every one of those
 * answers as it was, while no committed answer keeps an area-less piece/hole.
 *
 * The drop is narrow so it cannot hide a different defect:
 *   - a ring with fewer than 3 vertices, or with a zero-length edge, is kept
 *     for the invariant check to name (TooFewVertices / ZeroLengthEdge);
 *   - a piece whose outer ring is collinear is dropped whole only when every
 *     hole is likewise area-less — an area-bearing hole inside a collapsed
 *     outer is a broken piece, kept so the check rejects it;
 *   - a collinear hole is dropped only when it lies within its outer ring
 *     (ringLiesWithinRing) — a stray hole outside the outer is kept so the
 *     check rejects it instead of the drop hiding it.
 */
function dropCollinearRings(mp: GeoMultiPolygon): GeoMultiPolygon {
  const out: GeoMultiPolygon[number][] = [];
  for (const poly of mp) {
    const outer = poly[0];
    if (outer === undefined) {
      out.push(poly); // MissingOuterRing is the check's to name.
      continue;
    }
    if (isDroppableCollinearRing(outer)) {
      if (poly.slice(1).every(isDroppableCollinearRing)) continue; // area-less piece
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

/** A ring the exit may drop: collinear on the grid, with no other defect to name. */
function isDroppableCollinearRing(ring: GeoRing): boolean {
  return ring.length >= 3 && !ringHasZeroLengthEdge(ring) && ringIsCollinear(ring);
}

/**
 * 目盛り以下の折り返し（とげ）の先端を、全部の輪から落とす（B408）。
 * 削る面の辺が優先した面の辺にほぼ重なると、カーネルの結果はその辺に沿って
 * 出て、目盛りの半分ほどの幅で戻ってくる。面積の名に値しないとげで、
 * 不変条件の検査（隣り合う辺は、ちょうど一直線で重なるときだけ数える）にも
 * 確定の関門にも見えず、後でとげを横切る切り口が本物の自己交差になる。
 * 出口で先端を落とすと面積は最大で（重なる長さ × 1 目盛り ÷ 2）だけ変わり、
 * 呼び手の面積の検算が既に許している丸めの範囲に収まる。集合演算を通る
 * 削りの道（競合解決・合体・開始年の変更）を全部覆う。集合演算を通らない
 * 折り返し（頂点のドラッグ）は覆わない。
 *
 * 両隣 p・q を持つ頂点 v が落とせる先端なのは、両隣が v の同じ側にあり
 * （dot(p−v, q−v) > 0。一直線を通過するだけの頂点は dot < 0 で残るので、
 * cutWithBoundary が戻した境の頂点は残る）、2 辺がほぼ同じ向きに走り
 * （v における角の sin が 0.01 以下。折り返しは自分の線に沿って戻るが、
 * 共有頂点の目盛り 1 つ内側に打った点のような本物の角ははるかに鋭く曲がる
 * ので残さなければならない。下の幅の判定だけでは見分けられない。v から
 * 目盛り 1 つ以内の点は、v を通るどの直線からも目盛り以内にあるため）、
 * 短い辺が長い辺の直線から 1 目盛り以内にあり、その遠い端が長い辺の範囲へ
 * 射影されるとき。重なりが 100 目盛りほどのとげはこの bound より曲がって
 * 残ることがあるが、本物の角を落とす危険に比べれば、面積も後の切り口の
 * 危険も無視できる短さである。頂点 3 個の輪は触らない。先端を落とすと
 * 2 頂点になって、目盛り以下の欠片のために演算全体を断ることになるため
 * （上の「落として、断らない」決まりに反する）。
 *
 * ただし、落とすことで境が目盛り以下ずれて、細長い輪では輪の向きが反転し
 * たり、解決の相手でない面との重なりを新しく作ったりして、競合解決が
 * 終わらなくなる形があった（先読み審査の範囲4・止める指摘2、材料C・E）。
 * そのため、次の条件を全部満たすときだけ落とす。
 * （ア）土地の増減の向きが演算に合うこと。和では土地が増える向き、差と
 *   交わりでは土地が減る向き。落とした後の輪の向き（符号付き面積の符号）が
 *   変わる・0 になる場合も落とさない。
 * （イ）先端と両隣の三角形の中と辺の上に、同じ輪のほかの頂点が無いこと。
 * （ウ）新しくできる辺が、隣り合わない辺と交わらない・重ならないこと
 *   （落とした後の輪が検査を通ることの局所判定）。
 * （エ）落とした後の輪の平均幅（面積×2 ÷ 最長辺）が目盛りより大きいこと。
 *   片全体が目盛り以下の幅の輪では、先端だけを削らない。
 * 条件を満たさない先端はとげのまま残す。出口の検査に落ちたら、とげ落とし
 * 前の結果で検査し直して通ればそちらを返す（finalizeOk）ので、とげ落としが
 * 通っていた演算を断りに変えることはない。
 *
 * 探し方は候補の待ち行列にする（同・軽い指摘3）。先端を落としたら両隣と、
 * 条件で見送った候補だけを待ち行列へ戻す。1 つ落とすたびに頭から探し直すと
 * とげの数に比例して遅くなるため。
 */
function dropSubGridFoldBacks(op: BooleanOp, mp: GeoMultiPolygon): GeoMultiPolygon {
  return mp.map((poly) =>
    poly.map((ring, index) => dropFoldBacksFromRing(op, ring, index === 0)),
  );
}

interface FoldNode {
  readonly coord: WorldCoordinate;
  /** 目盛りの整数座標。 */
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
  // 符号付き面積×2（目盛り²）。落とすたびに耳の分だけ更新する。
  let area2 = 0n;
  for (const node of nodes) {
    const next = nodes[node.next]!;
    area2 += BigInt(node.x) * BigInt(next.y) - BigInt(next.x) * BigInt(node.y);
  }
  let count = nodes.length;
  const queue: number[] = nodes.map((_, i) => i);
  const queued = new Set(queue);
  // 見送った候補と、その耳の外接矩形。落としで変わった辺が耳に掛かる候補だけ
  // 待ち行列へ戻す（全部戻すと、見送りと落としが多い輪で費用が跳ねる）。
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
    // 行きて帰る形（両隣が同じ座標）では、重複も一緒に落とす。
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
    // 落とす。符号付き面積×2 の変化は cross(p−v, q−v)（重複を落とす分は 0）。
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
    // 見送った候補は、変わった辺（p と新しい隣の間）が耳に掛かるときだけ戻す。
    // 平均幅（エ）のように輪全体で決まる条件の変化は、落としが 64 回たまる
    // ごとに全部戻して拾う。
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

/** 上の（ア）〜（エ）。落としてよいときだけ真。 */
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
  // 新しくできる辺が長さ 0 になる形は落とさない。
  if (p.x === end.x && p.y === end.y) return false;
  // （ア）土地の増減の向きと、輪の向きが変わらないこと。面積の変化が 0 の形
  // （行きて帰る形・一直線の折り返し）は土地が変わらず、耳も潰れているので、
  // （ア）（イ）（エ）は見ず、下の（ウ）だけを見る。落とさないと隣り合う辺が
  // 一直線に重なったまま残り、出口の検査で演算全体が断られる。
  const delta =
    BigInt(p.x - v.x) * BigInt(q.y - v.y) - BigInt(p.y - v.y) * BigInt(q.x - v.x);
  if (area2 === 0n) return false;
  if (delta !== 0n) {
    const after = area2 + delta;
    if (after === 0n || (after > 0n) !== (area2 > 0n)) return false;
    const landSign =
      (isOuter ? 1 : -1) * (area2 > 0n ? 1 : -1) * (delta > 0n ? 1 : -1);
    if (landSign !== (op === BOOLEAN_OP.Union ? 1 : -1)) return false;
    // （エ）落とした後の輪の平均幅が目盛り以下なら落とさない。
    let longest = 0;
    for (const node of nodes) {
      if (!node.alive || node === v || (dropDuplicate && node === q)) continue;
      const next = node === p ? end : nodes[node.next]!;
      longest = Math.max(longest, Math.hypot(next.x - node.x, next.y - node.y));
    }
    if (Math.abs(Number(after)) <= longest) return false;
    // （イ）耳の三角形の中と辺の上に、同じ輪のほかの頂点が無いこと。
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
  // （ウ）新しくできる辺が、隣り合わない辺と交わらない・重ならないこと。
  for (const node of nodes) {
    if (!node.alive || node === v || (dropDuplicate && node === q)) continue;
    const next = nodes[node.next]!;
    if (!next.alive || node === p || next === p || node === end || next === end) continue;
    // 外接矩形で先にふるう。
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
  // Grid-cell integers; differences reach ~7.2e9 cells, so cross products
  // overflow double precision — decide the borderline with BigInt, and let
  // a float pre-check skip the clear cases.
  const px = p.x - v.x;
  const py = p.y - v.y;
  const qx = q.x - v.x;
  const qy = q.y - v.y;
  if (px * qx + py * qy <= 0) return false; // neighbours on opposite sides: a pass-through
  // Nearly the same direction, not a corner (see above). Floats are fine:
  // only the ratio matters, and a borderline call either way drops or
  // keeps a sub-grid sliver.
  const sinAngle =
    Math.abs(px * qy - py * qx) / (Math.hypot(px, py) * Math.hypot(qx, qy));
  if (!(sinAngle <= 0.01)) return false;
  // The shorter edge's far end within 1 cell of the longer edge's line,
  // projecting onto that edge. Try both orientations; exactly one of the
  // projections can fall inside unless the edges are near-equal.
  return (
    endWithinOneCellOfEdge(px, py, qx, qy) || endWithinOneCellOfEdge(qx, qy, px, py)
  );
}

/** Is the end of edge (ex,ey) within 1 cell of edge (ax,ay)'s line, over its span? */
function endWithinOneCellOfEdge(ax: number, ay: number, ex: number, ey: number): boolean {
  const along = ax * ex + ay * ey; // projection of the end onto the edge, × |edge|
  const edgeLenSq = ax * ax + ay * ay;
  if (along <= 0 || along > edgeLenSq) return false;
  const cross = ax * ey - ay * ex; // perpendicular distance × |edge|, in cells
  // |cross| <= |edge|  ⇔  distance <= 1 cell. Floats are exact enough away
  // from the boundary; near it, redo in BigInt.
  const ratio = Math.abs(cross) / Math.sqrt(edgeLenSq);
  if (ratio < 0.5) return true;
  if (ratio > 2) return false;
  const bCross = BigInt(ax) * BigInt(ey) - BigInt(ay) * BigInt(ex);
  return bCross * bCross <= BigInt(ax) * BigInt(ax) + BigInt(ay) * BigInt(ay);
}

/**
 * 3 + 4: re-quantize the kernel output back onto the shared grid, drop
 * area-less collinear rings, then re-check invariants; ok or rejected.
 *
 * Re-quantization (Codex指摘) closes the single-truth-source hole: the kernel can
 * return non-grid coordinates (e.g. an oblique intersection point at
 * 0.8888888…), so without re-snapping the stored geometry would drift off the
 * grid and a later op (even `union(result, EMPTY)`) would change shared-vertex
 * identity and the result by op-history order. Snapping the output makes the
 * pipeline idempotent on the grid. A ring that collapses below 3 vertices after
 * re-snapping is a genuine degeneracy and is surfaced by the invariant check as a
 * rejection (TooFewVertices), not silently dropped.
 */
function finalizeOk(op: BooleanOp, raw: GeoMultiPolygon, allowCollapsedTrimTriangle = false): BooleanOpResult {
  const quantized = quantizeMultiPolygon(raw);
  const result: GeoMultiPolygon = dropCollinearRings(dropSubGridFoldBacks(op, quantized));
  const violations = checkMultiPolygonInvariants(result);
  if (violations.length > 0) {
    // とげ落としが、通っていた演算を断りに変えないための安全網
    // （先読み審査の範囲4・止める指摘2）。落とす前の結果が検査を通るならそちらを返す。
    const before = dropCollinearRings(quantized);
    if (checkMultiPolygonInvariants(before).length === 0) {
      return { status: BOOLEAN_OP_STATUS.Ok, result: before };
    }
    // B463: 差分と面積を照合する削りの入口だけの限定した救済。
    // 元は3点で、丸められた2点が一致して2点になった独立片だけを候補とする。
    // 既存の格子上の実在する三角形・穴・自己交差・複数片の重なり・全片消失は救済しない。
    if (allowCollapsedTrimTriangle && op === BOOLEAN_OP.Difference) {
      const candidate = removeOneCollapsedTrimTriangle(raw, quantized);
      if (candidate !== undefined) return { status: BOOLEAN_OP_STATUS.Ok, result: candidate };
    }
    return { status: BOOLEAN_OP_STATUS.Rejected, op, violations };
  }
  return { status: BOOLEAN_OP_STATUS.Ok, result };
}

/** 生の3点のうち2点が同じ格子点に丸まった独立片だけを落とす候補にする（B463）。
 * 短い辺と倍面積の2条件は、2点が同じ格子点に丸まるなら面積の式から自動で成り立ち、
 * 何も絞っていない。実際に効いているのは、丸めた後の点の数（2点になった独立片が
 * ちょうど1つ）、残りの形の検査、呼び手の差分全体の面積の検算の3つである。 */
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

// --- public window ----------------------------------------------------------

/** Boolean union (A ∪ B). Returns all pieces (教訓5.1). */
export function union(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Union, a, b);
}

/** Boolean difference (A \ B). May split into multiple pieces — all are returned. */
export function difference(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Difference, a, b);
}

/** 面積の検算を必ずする削り専用。通常の difference が退化で断った後だけ呼ぶ。 */
export function differenceWithCollapsedTrimTriangle(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Difference, a, b, false, undefined, true);
}

/** 削りで生まれる境に、引く面の元の一直線上の頂点を未丸めの交点から照合して戻す（B311）。 */
export function differenceWithClipBoundary(
  a: GeoMultiPolygon,
  b: GeoMultiPolygon,
  allowed: readonly WorldCoordinate[],
): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Difference, a, b, false, allowed);
}


/** Boolean intersection (A ∩ B). May yield multiple disjoint pieces — all returned. */
export function intersection(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Intersection, a, b);
}

/**
 * {@link settle} の組み直しの上限。乱数ではほぼ全部が 3 回以内に収まる。共通部分が半分まで組み直しても収まらないとき
 * だけ、全部の所が目盛りより細い片を落とす（{@link dropThinPieces}）。4 分の 3 まで組み直しても収まらなければ、
 * いちばん小さい片も落とす（{@link dropSmallestPiece}）。
 */
const SETTLE_LIMIT = 16;

/**
 * 共通部分（A ∩ B）を、{@link intersection} が断る形でも求める。重なりの検出のように「共通の土地があるか・どこか」を
 * 答えなければならない呼び手が使う（B457）。`intersection` が答えた形では、その答えをそのまま返す。
 *
 * `intersection` が断るのは、共通の土地が無いからではなく、交点を目盛りへ丸めた後の形が検査に落ちるため:
 *   - 大きな共通部分の横に出た目盛り以下の細片が、丸めで 2 点に潰れる（面積が無いので捨てる）。
 *   - 細く尖った先で、丸めた辺どうしが交わる（丸めた形をもう一度カーネルに通して、交わらない輪に組み直す。
 *     その前に辺を近くの頂点へ通す。{@link bendThroughNearVertices}）。
 *   - カーネルが、桁の大きい度の座標でほぼ同じ所を通る辺を追えずに例外を投げる（重なる範囲の近くを原点にした
 *     目盛りの整数で計算する。差と積の丸めが小さくなり、同じ形が解ける。それでも投げたら原点を替える）。
 * `intersection` より境が動くのは、組み直すときに半目盛り以内の頂点へ辺を寄せる分と、いつまでも収まらない形で片を
 * 落とす分だけ。落とすのは、全部の所が目盛りより細い片と、それでも収まらないときの小さい片で、大きな
 * 共通の土地が残っているのに無いとは答えない。
 *
 * 組み直しは丸めた辺の交点に新しい頂点を作る。面を作る演算（分割・穴あけ）が使うと、対になる差分の側に無い頂点が
 * できるので、`intersection` の出口には入れない。
 */
export function settledIntersection(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  const direct = intersection(a, b);
  return isOk(direct) ? direct : settle(BOOLEAN_OP.Intersection, a, b);
}

/**
 * 差（A − B）を、目盛りの整数で計算し直す。{@link difference} が断るか、答えが面積の検算に合わないときに、重なりを
 * 削る演算だけが使う（{@link settledIntersection} が見つけた重なりは、同じ丸めで差も失敗することが多い。カーネルは
 * 断らずに「何も引かない」答えを返すこともある。B457）。呼び手は答えの面積を必ず検算する。
 */
export function settledDifference(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return settle(BOOLEAN_OP.Difference, a, b);
}

/**
 * {@link settledIntersection}・{@link settledDifference} の本体。目盛りの整数で計算し、丸めた形が検査を通るまで組み直す。
 *
 * カーネルは、原点の置き方で通る辺の追い方が変わり、同じ形でも例外を投げたり投げなかったりする。投げたら、原点を
 * {@link settleOrigins} の次の候補に替えて初めからやり直す（B457 の乱数で、重なる範囲の真ん中では投げ、面の角では
 * 解ける針の形があった）。組み直しの上限まで収まらなかったときは、原点を替えずに断る。
 */
function settle(
  op: typeof BOOLEAN_OP.Intersection | typeof BOOLEAN_OP.Difference,
  a: GeoMultiPolygon,
  b: GeoMultiPolygon,
): BooleanOpResult {
  const rejected: BooleanOpResult = { status: BOOLEAN_OP_STATUS.Rejected, op, violations: [] };
  let subject: GeoMultiPolygon;
  let clip: GeoMultiPolygon;
  try {
    subject = quantizeMultiPolygon(a).filter((poly) => (poly[0]?.length ?? 0) > 0);
    clip = quantizeMultiPolygon(b).filter((poly) => (poly[0]?.length ?? 0) > 0);
  } catch {
    return rejected; // 数でない座標・桁あふれ。
  }
  for (const origin of settleOrigins(subject, clip)) {
    try {
      return settleAround(op, subject, clip, origin);
    } catch {
      // カーネルの例外。次の原点でやり直す。
    }
  }
  return rejected;
}

/** {@link settle} の 1 回分。`origin` を原点にした目盛りの整数で計算する。カーネルの例外はそのまま投げる。 */
function settleAround(
  op: typeof BOOLEAN_OP.Intersection | typeof BOOLEAN_OP.Difference,
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  origin: Cell,
): BooleanOpResult {
  let violations: readonly InvariantViolation[] = [];
  let raw = runKernel(op, toCells(subject, origin), toCells(clip, origin));
  for (let i = 0; i < SETTLE_LIMIT; i += 1) {
    const rounded = dropCollinearRings(dropCollapsedRings(quantizeMultiPolygon(fromCells(raw, origin))));
    // とげ落としは、通る形を通らない形へ変えることがある（finalizeOk と同じ）。落とす前の形も見て、続きもそこから組む。
    const trimmed = dropCollinearRings(dropSubGridFoldBacks(op, rounded));
    for (const result of [trimmed, rounded]) {
      violations = checkMultiPolygonInvariants(result);
      if (violations.length === 0) return { status: BOOLEAN_OP_STATUS.Ok, result };
    }
    raw = normalizeUnion(bendThroughNearVertices(toCells(rounded, origin)));
    if (op === BOOLEAN_OP.Intersection && i >= SETTLE_LIMIT / 2) raw = dropThinPieces(raw);
    if (op === BOOLEAN_OP.Intersection && i >= (SETTLE_LIMIT * 3) / 4) raw = dropSmallestPiece(raw);
  }
  return { status: BOOLEAN_OP_STATUS.Rejected, op, violations };
}

/** 目盛りの整数の点。 */
interface Cell {
  readonly x: number;
  readonly y: number;
}

/**
 * {@link settle} が順に試す原点。重なる範囲の真ん中（差と積の丸めがいちばん小さい）、引く側の最初の角、引かれる側の
 * 最初の角。
 */
function settleOrigins(subject: GeoMultiPolygon, clip: GeoMultiPolygon): Cell[] {
  const corners = [clip, subject].flatMap((mp) => {
    const corner = mp[0]?.[0]?.[0];
    return corner === undefined ? [] : [{ x: toCell(corner.lon), y: toCell(corner.lat) }];
  });
  return [centerOfSharedBox(subject, clip), ...corners];
}

/** 2 つの形の外接矩形が重なる範囲の真ん中（目盛りの整数）。 */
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

/** 度の座標を、`origin` からの目盛りの数へ直す。 */
function toCells(mp: GeoMultiPolygon, origin: Cell): LibMultiPolygon {
  return mp.map((poly) =>
    poly.map((ring) => ring.map((c) => [toCell(c.lon) - origin.x, toCell(c.lat) - origin.y] as LibPair)),
  );
}

/** {@link toCells} の逆。目盛りの間の交点は、ここで目盛りへ丸める。 */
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
 * 辺が、自分の端でない頂点の目盛り（半目盛り以内）を通るなら、その頂点を通るように折る。丸めで交わった辺を組み直す
 * 前に通す。通さずに組み直すと、ほぼ平行な 2 辺の交点が毎回 1 目盛り隣へ丸まって、交わりが辺に沿って 1 目盛りずつ
 * 進み、いつまでも終わらない形がある（{@link dropThinPieces} でも終わるが、進んだ跡の頂点が残り、削りがそれを
 * 境に持ち込んで重なりの解決が収まらなくなる例があった）。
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
        const main = Math.abs(dx) >= Math.abs(dy) ? 0 : 1; // 長く進む軸。ずれは、もう一方の軸で測る。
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
 * 座標の目盛りより細い片の幅の上限（目盛り。{@link isSliverPolygon} の測り方）。帯なら幅 0.5 目盛り、細長い三角なら
 * 高さ 1 目盛りまで。座標は目盛りより細かく表せないので、この細さの土地は、削っても丸めで元の形へ戻る。
 */
const BELOW_GRID_WIDTH = 0.5;

/**
 * 頂点を目盛りへ丸めた形で見るときの上限。丸めで頂点が動くので、丸める前は {@link BELOW_GRID_WIDTH} に収まる片が、
 * 途中の頂点の所で少し太くなる。丸めた形を切った台形は高さが 1 目盛り以上あるので、この上限なら、頂点が密に
 * 並んでいても、横に 3 目盛りより広い所を必ず見つける（1 にすると見落とす）。
 */
const BELOW_GRID_WIDTH_ROUNDED = 0.75;

/**
 * 全部の所が目盛りより細い片（{@link BELOW_GRID_WIDTH_ROUNDED}）を落とす。カーネルが、ほぼ平行な細片どうしを交わったまま返し
 * 続けて組み直しが止まる形で、残りの大きな土地まで答えられなくなるのを防ぐ（B457 の乱数で 60 万組に 1 件）。
 * 組み直しで収まる形には使わない（面積の検算に渡す答えを変えない）。差にも使わない（落ちるのが、削った後に
 * 残る土地になる。面積の検算は細い片が消えたことに気づかない）。
 */
function dropThinPieces(mp: LibMultiPolygon): LibMultiPolygon {
  return mp.filter((poly) => !isSliverPolygon(poly, BELOW_GRID_WIDTH_ROUNDED));
}

/**
 * 片が 2 つ以上あるとき、いちばん小さい片を落とす。小さな土地の付いた細片が、大きな片と交わったまま組み直しが止まる
 * 形で使う。断ると、重なりの検出が大きな重なりまで「無い」と読む。落とした土地は、大きな片を削った後の検出で見つかる。
 */
function dropSmallestPiece(mp: LibMultiPolygon): LibMultiPolygon {
  if (mp.length < 2) return mp;
  const areas = mp.map((poly) => Math.abs(planarRingSignedAreaX2(poly[0]!.map(([lon, lat]) => ({ lon, lat })))));
  const smallest = areas.indexOf(Math.min(...areas));
  return mp.filter((_, i) => i !== smallest);
}

/**
 * 共通部分 `overlap`（A ∩ B を目盛りへ丸めた答え）が、座標の目盛りより細い片だけか（B457 の残り）。重なりの検出が、
 * 見つけた重なりに印を付けるのに使う。目盛りより細い共通部分は、どちらの面を削っても丸めで残り、重なりの解決が
 * 終わらない。
 *
 * 丸めた答えと、丸める前のカーネルの答えの両方で、どの片も全部の所が目盛りより細いときだけ真
 * （{@link isSliverPolygon}）。長い細片の端に付いた小さな土地も、重なりとして数える。丸めた答えだけで決めると、
 * 丸める前は高さ 2 目盛りほどある細片を、丸めで細く見えるだけで「目盛りより細い」と読む。丸める前の答えを
 * 計算できなければ偽（重なりとして数える）。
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
      // カーネルの例外。次の原点で計算する。
    }
  }
  return false;
}

/** 丸めで 3 点に満たなくなった輪（面積が無い）を落とす。外周が潰れた片は片ごと落とす。 */
function dropCollapsedRings(mp: GeoMultiPolygon): GeoMultiPolygon {
  return mp
    .filter((poly) => (poly[0]?.length ?? 0) >= 3)
    .map((poly) => poly.filter((ring) => ring.length >= 3));
}

/** 閉じた刃で使う 2 片。境界の元頂点を戻してから通常の量子化・検査を通す。 */
export function cutWithBoundary(
  subject: GeoMultiPolygon, clip: GeoMultiPolygon,
): readonly [BooleanOpResult, BooleanOpResult] {
  return [
    runBooleanOp(BOOLEAN_OP.Intersection, subject, clip, true),
    runBooleanOp(BOOLEAN_OP.Difference, subject, clip, true),
  ];
}

/**
 * Convenience constructor: wrap a single outer ring (no holes) into a
 * multi-polygon, so callers can build op inputs from raw rings through the
 * factory rather than hand-nesting arrays (lesson 5.39).
 */
export function multiPolygonFromRing(ring: GeoRing): GeoMultiPolygon {
  return [[ring]];
}

/** Convenience: wrap an outer ring plus hole rings into a single-piece multi-polygon. */
export function multiPolygonFromPolygon(outer: GeoRing, ...holes: GeoRing[]): GeoMultiPolygon {
  return [[outer, ...holes]];
}
