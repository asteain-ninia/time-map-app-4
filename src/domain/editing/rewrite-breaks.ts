// 形を変えない頂点の書き換え（`shape-neutral-vertex.ts`）の後の検査: 書き換えの前後を比べて、書き換えた歴史の錨の効く
// 年の全部で、新しい重なり・新しい T 字ができていないかを見る（B368）。
//
// 判定は開くときのデータ整合性チェックと同じ（原則 10）。重なりは存在する地物の断面の末端の形
// （`detectTerminalOverlaps`）、T 字は継ぎ目の検出（`tJunctionSlices`）。
//
// **速さ**: 頂点を足す・消すのは頻繁な操作で、頂点の多い面情報（境に 4,000 角・歴史の錨 10 本）で全部の辺を調べると 1 回に
// 1 秒以上かかった。書き換えで変わるのは出入りした頂点とその両隣のあいだだけなので、次のように絞る。
// - 調べる履歴は、頂点表の外接矩形が書き換えた辺の近くにあるものと、集約地物を載せるもの（直轄領が存在するかを決める）。
// - T 字は、書き換えた辺の近くの頂点と辺だけで調べる（新しい T 字はそこにしかできない）。
// - 重なりは、先に書き換えた辺の近くの辺だけを見て「新しい重なりができない」と言い切れる年を除き（{@link cannotOverlapNewly}）、
//   言い切れない年だけ、末端の形どうしの集合演算をする。除く条件は、迷ったら集合演算へ回す側に倒す。

import type { AnchorSnapshot } from '../anchor';
import type { AnchorEntry } from '../anchor-series';
import type { WorldCoordinate } from '../coordinate';
import { FEATURE_KIND, type Feature } from '../feature';
import { anchorLonToRef, unwrapRing } from '../geo/seam';
import { continuousGridSubdivision, isStrictEdgeSubdivision } from '../geo/strict-edge-subdivision';
import { QUANTIZE_SCALE, toCell } from '../geometry/quantize';
import { existingSliceAt, sliceVertexStore, type Slice } from '../hierarchy/existence';
import { buildForest } from '../hierarchy/forest';
import { stringTupleKey, type FeatureId, type VertexId } from '../ids';
import { distinctAnchorTimes } from '../persistence/consistency';
import { tJunctionSlices, type SeamArea } from '../persistence/consistency-seams';
import type { FeatureHistory } from '../persistence/serialize';
import type { Ring } from '../ring';
import { detectTerminalOverlaps } from '../spatial/overlap';
import { createTerminalShapeCache, extractTerminalShapes } from '../spatial/terminals';
import type { Calendar } from '../time/calendar';
import { intervalsTest } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { getVertex, type VertexStore } from '../vertex';

/** 書き換えの後にできた、前には無い形。 */
export const REWRITE_BREAK = {
  None: 'none',
  Overlap: 'overlap',
  TJunction: 'tJunction',
} as const;
export type RewriteBreak = (typeof REWRITE_BREAK)[keyof typeof REWRITE_BREAK];

/**
 * 書き換えが有効な区間。`bent` は、頂点が辺の線から外れて形状がわずかに変わりうるかどうかを示す（重なりはこの
 * 区間だけ調べる）。
 */
export interface RewrittenSpan {
  readonly start: TimePoint;
  readonly end: TimePoint | null;
  readonly bent: boolean;
}

export interface RewriteScope {
  readonly spans: readonly RewrittenSpan[];
  /** 形の変わった地物。新しくできる重なりは、どれかがこの地物を含む組だけ。 */
  readonly changed: ReadonlySet<FeatureId>;
  /** 書き換えた辺と頂点の外接矩形。調べる所をこの近くに絞る。 */
  readonly region: Box | undefined;
}

/** 書き換えた辺の近くの履歴（前後で同じ並び）と、書き換えた錨の効く区間の中の、錨の切れ目の年。 */
interface NearRewrite {
  readonly nearBefore: readonly FeatureHistory[];
  readonly nearAfter: readonly FeatureHistory[];
  readonly times: readonly TimePoint[];
}

function nearRewrite(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  { spans, region }: Pick<RewriteScope, 'spans' | 'region'>,
  calendar: Calendar,
): NearRewrite {
  const within = intervalsTest(spans, calendar);
  // 書き換えた辺の近くの履歴だけ（並びは保つ。同じ id の頂点は後勝ちなので、並びを変えると答えが変わる）。
  const near = before.flatMap((history, h) =>
    nearRegion(history, region) || (after[h] !== history && nearRegion(after[h]!, region)) ? [h] : [],
  );
  const nearBefore = near.map((h) => before[h]!);
  const nearAfter = near.map((h) => after[h]!);
  return { nearBefore, nearAfter, times: distinctAnchorTimes(nearAfter, calendar).filter(within) };
}

/**
 * 書き換えた辺の近くで、前には無い T 字が後にあるか（{@link tJunctionSlices} を前後で比べる）。1〜2 点で世界を一周する輪の長い
 * 辺に前から乗っていた頂点は、その辺を割った後にだけ T 字として見つかるので、前の記録では長い辺も調べる。
 */
function hasNewTJunction({ nearBefore, nearAfter, times }: NearRewrite, region: Box | undefined, calendar: Calendar): boolean {
  const area = region && areaAround(region);
  const old = tJunctionSlices(nearBefore, times, calendar, area, true);
  for (const [spot, slices] of tJunctionSlices(nearAfter, times, calendar, area)) {
    const known = old.get(spot);
    for (const slice of slices) if (known?.has(slice) !== true) return true;
  }
  return false;
}

/**
 * 書き換えの前後で、書き換えた錨が有効な区間の中に、新しい重なりや T 字ができるか。できなければ `none`。`before` と
 * `after` は、履歴と歴史の錨の並びが同じ（錨の写しだけが違う）こと。純関数。
 */
export function newBreakWithin(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  { spans, changed, region }: RewriteScope,
  calendar: Calendar,
): RewriteBreak {
  if (spans.length === 0) return REWRITE_BREAK.None;
  const withinBent = intervalsTest(spans.filter((sp) => sp.bent), calendar);
  const rewrite = nearRewrite(before, after, { spans, region }, calendar);
  const { nearBefore, nearAfter, times } = rewrite;
  if (times.length === 0) return REWRITE_BREAK.None;

  // 1. 新しい重なり。
  const cache = createTerminalShapeCache();
  const pairsIn = (slice: Slice): Set<string> => {
    const terminals = extractTerminalShapes(buildForest(slice.features), sliceVertexStore(slice), cache);
    return new Set(
      detectTerminalOverlaps(terminals, { onlyInvolving: changed }).map((p) => stringTupleKey([String(p.a), String(p.b)].sort())),
    );
  };
  const bends = bendsBySnapshot(nearBefore, nearAfter);
  const edgesNear = createNearEdges(region);
  for (const t of times) {
    if (!withinBent(t)) continue;
    const slice = existingSliceAt(nearAfter, t, calendar);
    if (cannotOverlapNewly(slice, bends, edgesNear)) continue;
    const old = pairsIn(existingSliceAt(nearBefore, t, calendar));
    for (const pair of pairsIn(slice)) if (!old.has(pair)) return REWRITE_BREAK.Overlap;
  }

  // 2. 新しい T 字。
  return hasNewTJunction(rewrite, region, calendar) ? REWRITE_BREAK.TJunction : REWRITE_BREAK.None;
}

/**
 * 書き換えの前後で、書き換えた錨が有効な区間の中に、新しい T 字ができるか（重なりは確認しない。
 * {@link newBreakWithin} の 2 と同じ判定）。形状を変える書き換え（利用者が行った頂点の削除を、
 * より新しい年の歴史の錨へ引き継ぐ `vertex-delete-carry.ts`）で使用する。新しい重なりは確定処理の重なり検出が
 * 担当する。`before` と `after` の並びの決まりは {@link newBreakWithin} と同じ。純関数。
 */
export function newTJunctionWithin(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  scope: Pick<RewriteScope, 'spans' | 'region'>,
  calendar: Calendar,
): boolean {
  if (scope.spans.length === 0) return false;
  const rewrite = nearRewrite(before, after, scope, calendar);
  return rewrite.times.length > 0 && hasNewTJunction(rewrite, scope.region, calendar);
}

// --- 新しい重なりができないと言い切れる年を除く ---------------------------------------------------------

/**
 * 輪の一続きの曲がり。書き換えの前後で、両端 a・b のあいだだけが異なる。`points` は両端を含む頂点の座標（頂点数が
 * 多いほう）、`edges` は書き換え後に a と b のあいだを結ぶ辺。
 */
interface Bend {
  readonly points: readonly WorldCoordinate[];
  readonly edges: readonly (readonly [WorldCoordinate, WorldCoordinate])[];
}

/** 書き換えた写し → その中の曲がり。輪の違いが一続きでなければ `null`（言い切れない）。 */
type Bends = ReadonlyMap<VertexStore, readonly Bend[] | null>;

function bendsBySnapshot(before: readonly FeatureHistory[], after: readonly FeatureHistory[]): Bends {
  const out = new Map<VertexStore, readonly Bend[] | null>();
  after.forEach((history, h) => {
    if (history === before[h]) return;
    history.series.entries.forEach((entry: AnchorEntry, e) => {
      const was = before[h]!.series.entries[e]!.anchor.snapshot;
      const now = entry.anchor.snapshot;
      if (was !== now) out.set(now.vertices, bendsIn(was, now));
    });
  });
  return out;
}

function bendsIn(was: AnchorSnapshot, now: AnchorSnapshot): readonly Bend[] | null {
  const out: Bend[] = [];
  for (const f of now.features) {
    const old = was.features.find((x) => x.id === f.id);
    if (old === f) continue;
    if (f.kind !== FEATURE_KIND.Leaf || old?.kind !== FEATURE_KIND.Leaf || f.shape.rings.length !== old.shape.rings.length) {
      return null;
    }
    for (let i = 0; i < f.shape.rings.length; i += 1) {
      const before = old.shape.rings[i]!.vertexIds;
      const after = f.shape.rings[i]!.vertexIds;
      if (before === after) continue;
      const longer = after.length >= before.length ? { ids: after, store: now.vertices } : { ids: before, store: was.vertices };
      const run = insertedRun(longer.ids, after.length >= before.length ? before : after);
      if (run === undefined) return null;
      if (run.length === 0) continue;
      const points = run.map((id) => getVertex(longer.store, id)?.coordinate);
      if (!points.every((p) => p !== undefined)) return null;
      const path = after.length >= before.length ? points : [points[0]!, points[points.length - 1]!];
      out.push({ points, edges: path.slice(1).map((p, k) => [path[k]!, p] as const) });
    }
  }
  return out;
}

/**
 * 閉じた輪 `longer` から連続した頂点を抜くと `shorter` になるなら、その部分列を両隣の頂点と一緒に返す（同じ輪なら
 * 空）。そうでなければ undefined。
 */
export function insertedRun(longer: readonly VertexId[], shorter: readonly VertexId[]): readonly VertexId[] | undefined {
  const n = longer.length;
  const extra = n - shorter.length;
  let p = 0;
  while (p < shorter.length && longer[p] === shorter[p]) p += 1;
  if (extra === 0) return p === n ? [] : undefined;
  for (let i = p; i < shorter.length; i += 1) if (longer[i + extra] !== shorter[i]) return undefined;
  return [longer[(p - 1 + n) % n]!, ...longer.slice(p, p + extra), longer[(p + extra) % n]!];
}

/**
 * 面情報の輪が、書き換えの前後で変わらない形かどうか。輪ごとに、同じ頂点の並びか、辺の線にちょうど乗る連続した頂点が
 * 出入りしただけかを判定する。通常の書き換えでは既存頂点の体の移動は別に調べる。分割の隣では strictAddition で、
 * 既存頂点の座標も比較し、少なくとも 1 点の追加を求める。純粋関数。
 */
export function sameOutline(
  was: Feature, wasStore: VertexStore, now: Feature, nowStore: VertexStore,
  mode: 'rewrite' | 'strictAddition' = 'rewrite',
): boolean {
  if (was.kind !== FEATURE_KIND.Leaf || now.kind !== FEATURE_KIND.Leaf) return false;
  const [a, b] = [was.shape.rings, now.shape.rings];
  let inserted = false;
  const strict = mode === 'strictAddition';
  const unchanged = a.length === b.length && a.every((ring, i) => {
    const other = b[i]!;
    if (ring.id !== other.id || ring.kind !== other.kind || ring.parentRingId !== other.parentRingId || ring.circlingSide !== other.circlingSide) return false;
    const reverse = !strict && ring.vertexIds.length > other.vertexIds.length;
    const short = reverse ? other : ring;
    const long = reverse ? ring : other;
    if (!sameRingOutline(short, reverse ? nowStore : wasStore, long, reverse ? wasStore : nowStore, strict)) return false;
    inserted ||= long.vertexIds.length > short.vertexIds.length;
    return true;
  });
  return unchanged && (!strict || inserted);
}

/** 同じ並びの頂点を一度だけ走査する。通常の書き換えでは、長い輪だけを見て一続きの出入りを調べる。 */
function sameRingOutline(short: Ring, shortStore: VertexStore, long: Ring, longStore: VertexStore, strict: boolean): boolean {
  const a = short.vertexIds;
  const b = long.vertexIds;
  const extra = b.length - a.length;
  if (extra < 0) return false;
  const coordinates = (ids: readonly VertexId[], store: VertexStore) => ids.map((id) => getVertex(store, id)?.coordinate);
  const before = strict ? coordinates(a, shortStore) : [];
  const after = strict ? coordinates(b, longStore) : [];
  if (!before.every((p) => p !== undefined) || !after.every((p) => p !== undefined)) return false;
  // 輪の検査と同じく、全体を連続経度に置いてから格子を見る。辺だけを別の周に置かない。
  const oldFrame = unwrapRing(before);
  const newFrame = unwrapRing(after);
  let cursor = 0;
  let hadRun = false;
  const oldIds = strict && extra > 0 ? new Set(a) : undefined;
  const sameEdge = (j: number, from: number, to: number): boolean => {
    if (from === to) return true;
    const next = (j + 1) % a.length;
    if (!strict) {
      if (hadRun) return false;
      hadRun = true;
      const points = coordinates([a[j]!, ...b.slice(from, to), a[next]!], longStore);
      return points.every((p) => p !== undefined) && isStrictEdgeSubdivision(points[0]!, points.at(-1)!, points.slice(1, -1));
    }
    // 1〜2 点で一周する輪は辺の向きをここでは判定できない。細分だけを除き、既存の頂点と座標は通常どおり比べる。
    if (a.length < 3) return false;
    const start = oldFrame[j]!;
    // 世界を一周する輪は、最後の頂点から先頭へ戻る辺で周がひとつ進む。
    const first = oldFrame[next]!;
    const end = long.circlingSide !== undefined && next === 0
      ? { ...first, lon: anchorLonToRef(first.lon, start.lon) } : first;
    // 分割の輪の検査は U06 の格子で判定する。元の頂点をそのまま保つ細分では、格子外の古い座標での
    // 浮動小数点数の外積チェックを重ねて要求しない。
    return continuousGridSubdivision(start, end, newFrame.slice(from, to));
  };

  // 通常モードは閉じる辺の追加を先頭に置いてもよい。分割では始点を含め既存の並びを保つ。
  if (!strict && a[0] !== b[0] && extra > 0) {
    if (!sameEdge(a.length - 1, 0, extra)) return false;
    cursor = extra;
  }
  for (let j = 0; j < a.length; j += 1) {
    if (a[j] !== b[cursor]) return false;
    if (strict) {
      const p = before[j]!;
      const q = after[cursor]!;
      // 元の記録の体は動かさない。連続経度への展開も全頂点で同じ周を保つ。
      if (p.lon !== q.lon || p.lat !== q.lat || toCell(newFrame[cursor]!.lon) !== toCell(oldFrame[j]!.lon)) return false;
    }
    cursor += 1;
    const from = cursor;
    if (strict) {
      while (oldIds !== undefined && cursor < b.length && !oldIds.has(b[cursor]!)) cursor += 1;
    } else if (!hadRun && extra > 0 && (j === a.length - 1 || a[j + 1] !== b[cursor])) {
      cursor += extra;
    }
    if (!sameEdge(j, from, cursor)) return false;
  }
  return cursor === b.length;
}

/** 「近くに辺が無い」と読む幅（目盛り）。曲がりの高さに足す。 */
const CLEAR_QUANTA = 8;

/**
 * 書き換えの後の断面 `slice` で、曲がりのごく近くにあるのが次の辺だけなら、書き換えで新しい重なりの組はできない（真）。
 *
 * - 書き換えの後の曲がりの辺そのもの（同じ座標で引く辺）。この辺を引く面情報どうしは、書き換えの前に重なっていなければ
 *   辺を挟んで反対の側に居て、曲がりの両側を受け渡すだけなので、書き換えの後も重ならない。
 * - 曲がりの端 a・b から離れていく辺。曲がりの中へは入らない。
 *
 * ほかの辺が近くに無ければ、曲がりの中は、上の辺を引かない面情報が全部を覆うか全く覆わないかのどちらか。覆う面情報が
 * あれば、曲がりを受け取った面情報と新しく重なりうるので偽。**迷う形は全部偽**（呼び手が集合演算で確かめる）。
 */
function cannotOverlapNewly(slice: Slice, bends: Bends, edgesNear: NearEdges): boolean {
  let bend: LocalBend | undefined;
  for (const { vertices } of slice.entries) {
    const here = bends.get(vertices);
    if (here === undefined) continue;
    if (here === null) return false;
    for (const b of here) {
      bend ??= localBend(b);
      // 同じ年に違う曲がりがあれば、言い切らない。
      if (bend === undefined || !sameBend(bend, b)) return false;
    }
  }
  if (bend === undefined) return true;
  for (const { features, vertices } of slice.entries) {
    for (const f of features) {
      if (f.kind !== FEATURE_KIND.Leaf) continue;
      let onBend = false;
      for (const [p, q] of edgesNear(f, vertices)) {
        const kind = bend.classify(p, q);
        if (kind === 'close') return false;
        if (kind === 'bend') onBend = true;
      }
      if (!onBend && coversPoint(f, vertices, bend)) return false;
    }
  }
  return true;
}

interface LocalBend {
  /** 曲がりの後の辺・端から離れていく辺・遠い辺・それ以外の近い辺。 */
  readonly classify: (p: WorldCoordinate, q: WorldCoordinate) => 'bend' | 'leaving' | 'far' | 'close';
  readonly local: (c: WorldCoordinate) => readonly [number, number];
  readonly middle: readonly [number, number];
  readonly key: string;
}

const bendKey = (b: Bend, local: LocalBend['local']): string => {
  const points = b.points.map((p) => local(p).join(','));
  const way = points.join(' ') <= [...points].reverse().join(' ') ? points : [...points].reverse();
  return `${String(b.edges.length)}:${way.join(' ')}`;
};

const sameBend = (bend: LocalBend, b: Bend): boolean => bend.key === bendKey(b, bend.local);

/** 曲がりを、端 a を原点にした目盛りの座標で測る。測れない形（短すぎる・長すぎる辺）は undefined。 */
function localBend(b: Bend): LocalBend | undefined {
  const origin = b.points[0]!;
  const lon0 = toCell(origin.lon);
  const lat0 = toCell(origin.lat);
  const local = (c: WorldCoordinate): readonly [number, number] => [
    toCell(anchorLonToRef(c.lon, origin.lon)) - lon0,
    toCell(c.lat) - lat0,
  ];
  const points = b.points.map(local);
  const end = points[points.length - 1]!;
  const length = Math.hypot(end[0], end[1]);
  // 短い辺は幅に対して曲がりが大きく、経度で 90 度を超える辺は周の選び方が要る。どちらも集合演算で
  // 処理する。
  if (length < 1000 * CLEAR_QUANTA || Math.abs(end[0]) > 90 * QUANTIZE_SCALE) return undefined;
  const ux = end[0] / length;
  const uy = end[1] / length;
  const along = ([x, y]: readonly [number, number]): number => x * ux + y * uy;
  const across = ([x, y]: readonly [number, number]): number => Math.abs(x * uy - y * ux);
  let height = 0;
  let slopeA = 0;
  let slopeB = 0;
  for (const p of points.slice(1, -1)) {
    const s = along(p);
    if (s <= 0 || s >= length) return undefined;
    height = Math.max(height, across(p));
    slopeA = Math.max(slopeA, across(p) / s);
    slopeB = Math.max(slopeB, across(p) / (length - s));
  }
  const clear = height * 4 + CLEAR_QUANTA;
  const key = (p: readonly [number, number], q: readonly [number, number]): string =>
    p[0] < q[0] || (p[0] === q[0] && p[1] <= q[1]) ? `${p.join(',')} ${q.join(',')}` : `${q.join(',')} ${p.join(',')}`;
  const own = new Set(b.edges.map(([p, q]) => key(local(p), local(q))));
  const minX = Math.min(0, end[0]) - clear;
  const maxX = Math.max(0, end[0]) + clear;
  const minY = Math.min(0, end[1]) - clear;
  const maxY = Math.max(0, end[1]) + clear;

  const classify: LocalBend['classify'] = (pc, qc) => {
    const p = local(pc);
    // 辺は短い側を通る。q は p の周に寄せる。
    const turn = toCell(anchorLonToRef(qc.lon, pc.lon)) - toCell(pc.lon);
    const q: readonly [number, number] = [p[0] + turn, toCell(qc.lat) - lat0];
    if (own.has(key(p, q))) return 'bend';
    if (Math.max(p[0], q[0]) < minX || Math.min(p[0], q[0]) > maxX) {
      // 1 周ずれた所に居る辺は、p の周では遠く見えることがある。
      return Math.abs(p[0]) + Math.abs(turn) > 170 * QUANTIZE_SCALE ? 'close' : 'far';
    }
    if (Math.max(p[1], q[1]) < minY || Math.min(p[1], q[1]) > maxY) return 'far';
    if (p[0] === q[0] && p[1] === q[1]) return 'close';
    const leavesA = (c: readonly [number, number]): boolean => along(c) <= 0 || across(c) / along(c) > slopeA * 4 + 1e-6;
    const leavesB = (c: readonly [number, number]): boolean =>
      along(c) >= length || across(c) / (length - along(c)) > slopeB * 4 + 1e-6;
    const isA = (c: readonly [number, number]): boolean => c[0] === 0 && c[1] === 0;
    const isB = (c: readonly [number, number]): boolean => c[0] === end[0] && c[1] === end[1];
    if (isA(p) || isA(q)) return leavesA(isA(p) ? q : p) && !isB(p) && !isB(q) ? 'leaving' : 'close';
    if (isB(p) || isB(q)) return leavesB(isB(p) ? q : p) ? 'leaving' : 'close';
    return segmentDistance(p, q, [0, 0], end) > clear ? 'far' : 'close';
  };
  return {
    classify,
    local,
    middle: [end[0] / 2, end[1] / 2],
    get key() {
      return bendKey(b, local);
    },
  };
}

type Point = readonly [number, number];

/** 線分 pq と線分 rs の距離（交われば 0）。 */
function segmentDistance(p: Point, q: Point, r: Point, s: Point): number {
  const cross = (o: Point, a: Point, b: Point): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const d1 = cross(r, s, p);
  const d2 = cross(r, s, q);
  const d3 = cross(p, q, r);
  const d4 = cross(p, q, s);
  if (d1 * d2 <= 0 && d3 * d4 <= 0 && !(d1 === 0 && d2 === 0)) return 0;
  const toSegment = (c: Point, a: Point, b: Point): number => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const t = Math.min(1, Math.max(0, ((c[0] - a[0]) * dx + (c[1] - a[1]) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(c[0] - a[0] - t * dx, c[1] - a[1] - t * dy);
  };
  return Math.min(toSegment(p, r, s), toSegment(q, r, s), toSegment(r, p, q), toSegment(s, p, q));
}

/**
 * 面情報 `feature` が曲がりの所を覆うか（すべての輪を数える偶奇判定。曲がりの近くに、その面情報の辺が無いときだけ
 * 使う）。1 周して閉じない輪（極を囲む輪）や、体の無い頂点を参照する輪は、覆うとみなす。
 */
function coversPoint(feature: Feature, store: VertexStore, bend: LocalBend): boolean {
  if (feature.kind !== FEATURE_KIND.Leaf) return false;
  const turn = 360 * QUANTIZE_SCALE;
  const [mx, my] = bend.middle;
  let inside = false;
  for (const { vertexIds } of feature.shape.rings) {
    const first = getVertex(store, vertexIds[0]!)?.coordinate;
    if (first === undefined) return true;
    const start = bend.local(first);
    let prevLon = first.lon;
    let p: Point = start;
    let crossings = 0;
    for (let i = 1; i <= vertexIds.length; i += 1) {
      const c = getVertex(store, vertexIds[i % vertexIds.length]!)?.coordinate;
      if (c === undefined) return true;
      const step = toCell(anchorLonToRef(c.lon, prevLon)) - toCell(prevLon);
      prevLon = c.lon;
      const q: Point = [p[0] + step, bend.local(c)[1]];
      if (p[1] > my !== q[1] > my) {
        const x = p[0] + ((my - p[1]) / (q[1] - p[1])) * (q[0] - p[0]);
        for (const shift of [-turn, 0, turn]) if (x + shift > mx) crossings += 1;
      }
      p = q;
    }
    if (Math.abs(p[0] - start[0]) > turn / 2) return true;
    if (crossings % 2 === 1) inside = !inside;
  }
  return inside;
}

// --- 書き換えた辺の近く --------------------------------------------------------------------------------

/** 経度・緯度の外接矩形（経度は記録の値のまま）。 */
export interface Box {
  readonly minLon: number;
  readonly maxLon: number;
  readonly minLat: number;
  readonly maxLat: number;
}

/** 座標を足していって外接矩形を作る。 */
export class BoxBuilder {
  private minLon = Infinity;
  private maxLon = -Infinity;
  private minLat = Infinity;
  private maxLat = -Infinity;
  add(c: WorldCoordinate | undefined): void {
    if (c === undefined) return;
    if (c.lon < this.minLon) this.minLon = c.lon;
    if (c.lon > this.maxLon) this.maxLon = c.lon;
    if (c.lat < this.minLat) this.minLat = c.lat;
    if (c.lat > this.maxLat) this.maxLat = c.lat;
  }
  box(): Box | undefined {
    if (this.minLon > this.maxLon) return undefined;
    return { minLon: this.minLon, maxLon: this.maxLon, minLat: this.minLat, maxLat: this.maxLat };
  }
}

/** 近さの判定のゆとり（度）。丸めた頂点が辺から外れる幅（目盛り 1 つ未満）より十分大きい。 */
const NEAR_MARGIN = 1e-4;

/**
 * 経度で絞り込めない範囲か（半周を超えて広がる、または継ぎ目に触れる。180 と -180 の表記の地物が反対の端に
 * 位置する）。
 */
const wraps = (box: Box): boolean =>
  box.maxLon - box.minLon > 180 || box.minLon <= -180 + NEAR_MARGIN || box.maxLon >= 180 - NEAR_MARGIN;

/** 頂点表 → 外接矩形（頂点表は書き換えないので、同じ表は 1 度だけ歩く）。 */
const storeBoxes = new WeakMap<VertexStore, { readonly box: Box | undefined }>();

function boxOf(store: VertexStore): Box | undefined {
  let memo = storeBoxes.get(store);
  if (memo === undefined) {
    const b = new BoxBuilder();
    for (const v of store.byId.values()) b.add(v.coordinate);
    memo = { box: b.box() };
    storeBoxes.set(store, memo);
  }
  return memo.box;
}

const circlesWorld = (feature: Feature): boolean =>
  feature.kind === FEATURE_KIND.Leaf && feature.shape.rings.some((ring) => ring.circlingSide !== undefined);

/** 履歴のいずれかの錨が `region` の近くにあるか（{@link snapshotNearRegion}）。 */
export const nearRegion = (history: FeatureHistory, region: Box | undefined): boolean =>
  region === undefined || history.series.entries.some((entry) => snapshotNearRegion(entry.anchor.snapshot, region));

/**
 * 錨の写しの頂点表の外接矩形が `region` と重なるか、集約地物を含むか。経度が半周を超えて広がる矩形（継ぎ目をまたぐ
 * 辺・地物）と、継ぎ目に触れる範囲は、経度では絞らない（緯度だけで見る）。世界を一周する輪は、土地が頂点の範囲の外の極まで
 * 届くので、緯度でも絞らない。`region` が無ければすべて近いとみなす。
 */
export function snapshotNearRegion(snap: AnchorSnapshot, region: Box | undefined): boolean {
  if (region === undefined || snap.features.some((f) => f.kind === FEATURE_KIND.Aggregate)) return true;
  const box = boxOf(snap.vertices);
  const circles = snap.features.some(circlesWorld);
  if (box === undefined) return circles;
  if (!circles && (box.minLat > region.maxLat + NEAR_MARGIN || box.maxLat < region.minLat - NEAR_MARGIN)) return false;
  if (circles || wraps(region) || box.maxLon - box.minLon > 180) return true;
  return box.minLon <= region.maxLon + NEAR_MARGIN && box.maxLon >= region.minLon - NEAR_MARGIN;
}

/** 頂点・辺が、範囲 `box` の近く（ゆとり {@link NEAR_MARGIN}）に掛かるか。経度は 360 度ずらした表記も近いと読む。 */
function areaAround(box: Box): SeamArea {
  const minLat = box.minLat - NEAR_MARGIN;
  const maxLat = box.maxLat + NEAR_MARGIN;
  const anyLon = wraps(box);
  const minLon = box.minLon - NEAR_MARGIN;
  const maxLon = box.maxLon + NEAR_MARGIN;
  const lonHits = (lo: number, hi: number): boolean => {
    if (anyLon) return true;
    for (const shift of [0, -360, 360]) if (lo + shift <= maxLon && hi + shift >= minLon) return true;
    return false;
  };
  return {
    point: (c) => c.lat >= minLat && c.lat <= maxLat && lonHits(c.lon, c.lon),
    edge: (a, b) => {
      if ((a.lat < minLat && b.lat < minLat) || (a.lat > maxLat && b.lat > maxLat)) return false;
      const bLon = anchorLonToRef(b.lon, a.lon);
      return lonHits(Math.min(a.lon, bLon), Math.max(a.lon, bLon));
    },
  };
}

/** 面情報の、範囲の近くに掛かる辺。同じ地物は 1 度だけ歩く。 */
type NearEdges = (feature: Feature, store: VertexStore) => readonly (readonly [WorldCoordinate, WorldCoordinate])[];

function createNearEdges(region: Box | undefined): NearEdges {
  const area = region && areaAround(region);
  const memo = new WeakMap<VertexStore, Map<Feature, readonly (readonly [WorldCoordinate, WorldCoordinate])[]>>();
  return (feature, store) => {
    let here = memo.get(store);
    if (here === undefined) memo.set(store, (here = new Map()));
    const known = here.get(feature);
    if (known !== undefined) return known;
    const out: (readonly [WorldCoordinate, WorldCoordinate])[] = [];
    here.set(feature, out);
    if (feature.kind !== FEATURE_KIND.Leaf) return out;
    for (const { vertexIds } of feature.shape.rings) {
      let a = getVertex(store, vertexIds[vertexIds.length - 1]!)?.coordinate;
      for (const id of vertexIds) {
        const b = getVertex(store, id)?.coordinate;
        if (a !== undefined && b !== undefined && (area === undefined || area.edge(a, b))) out.push([a, b]);
        a = b;
      }
    }
    return out;
  };
}
