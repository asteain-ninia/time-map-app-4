// 形を変えない頂点の書き換え（`shape-neutral-vertex.ts`）の後に、新しい重なりや、辺の途中に乗る
// 頂点（T 字）ができていないかを調べる。書き換えた錨が効く全部の年を見る。判定は、
// 開くときのデータ整合性チェックと同じ（`detectTerminalOverlaps`・`tJunctionSlices`）。
//
// 頂点の多い面で全部の辺を調べると 1 秒以上かかるので、次のように絞る。
// - 履歴は、書き換えた辺の近くにあるものと、集約地物を載せるもの（直轄領が存在するかを
//   決める）だけ。
// - T 字は、書き換えた辺の近くの頂点と辺だけ。
// - 重なりは、近くの辺だけを見て「新しくできない」と言い切れる年を除き
//   （{@link cannotOverlapNewly}）、残りの年だけ集合演算をする。迷ったら集合演算へ回す。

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
 * 書き換えが効く区間。`bent` は、頂点が辺の線から外れて、形がわずかに変わりうるか。重なりは、
 * この区間だけ調べる。
 */
export interface RewrittenSpan {
  readonly start: TimePoint;
  readonly end: TimePoint | null;
  readonly bent: boolean;
}

export interface RewriteScope {
  readonly spans: readonly RewrittenSpan[];
  /** 形が変わった地物。新しくできる重なりは、この地物を含む組だけ。 */
  readonly changed: ReadonlySet<FeatureId>;
  /** 書き換えた辺と頂点の外接矩形。調べる所をこの近くに絞る。 */
  readonly region: Box | undefined;
}

/** 書き換えた辺の近くの履歴（前後で同じ並び）と、書き換えた区間内の歴史の錨の切れ目の年。 */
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
  // 並びは保つ。同じ番号の頂点は後のものが優先されるので、並びを変えると結果が変わる。
  const near = before.flatMap((history, h) =>
    nearRegion(history, region) || (after[h] !== history && nearRegion(after[h]!, region)) ? [h] : [],
  );
  const nearBefore = near.map((h) => before[h]!);
  const nearAfter = near.map((h) => after[h]!);
  return { nearBefore, nearAfter, times: distinctAnchorTimes(nearAfter, calendar).filter(within) };
}

/**
 * 書き換えた辺の近くで、書き換え前には無い T 字が書き換え後にあるか。1〜2 点で世界を一周する輪の
 * 長い辺に前から乗っていた頂点は、その辺を分割した後にだけ見つかるため、書き換え前の記録では長い
 * 辺も調べる。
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
 * 書き換えた錨が効く区間に、新しい重なりか T 字ができるか。できなければ `none`。`before` と
 * `after` は、履歴と錨の並びが同じこと。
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
    const now = pairsIn(slice);
    // 重なりが 1 つも無ければ、書き換え前の集合演算は要らない。
    if (now.size === 0) continue;
    const old = pairsIn(existingSliceAt(nearBefore, t, calendar));
    for (const pair of now) if (!old.has(pair)) return REWRITE_BREAK.Overlap;
  }

  // 2. 新しい T 字。
  return hasNewTJunction(rewrite, region, calendar) ? REWRITE_BREAK.TJunction : REWRITE_BREAK.None;
}

/**
 * {@link newBreakWithin} の、T 字だけを見る版。形を変える書き換え（頂点の削除の引き継ぎ
 * `vertex-delete-carry.ts`）が使う。新しい重なりは、確定の重なりの検出が見つける。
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

/**
 * 輪の一続きの曲がり。書き換えの前後で、両端 a・b の間だけが違う。`points` は両端を含む
 * 座標（頂点の多いほう）、`edges` は書き換えた後に a と b の間を結ぶ辺。
 */
interface Bend {
  readonly points: readonly WorldCoordinate[];
  readonly edges: readonly (readonly [WorldCoordinate, WorldCoordinate])[];
}

/** 書き換えた記録 → その中の曲がり。違いが一続きでなければ `null`（言い切れない）。 */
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
 * 閉じた輪 `longer` から続いた頂点を抜くと `shorter` になるなら、その部分を両隣の頂点と一緒に
 * 返す。同じ輪なら空、当てはまらなければ undefined。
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
 * 面の形が、書き換えの前後で変わらないか。輪ごとに、同じ並びか、辺の線にちょうど乗る続いた頂点が
 * 出入りしただけかを見る。`strictAddition` なら（分割の隣）、既存の頂点の座標も比べ、
 * 1 点以上増えていることも求める。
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

/** 並びを 1 度だけ走査する。普通の書き換えでは、長い輪だけを見て、一続きの出入りを調べる。 */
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
    // 1〜2 点で一周する輪の辺の向きは、ここでは決められない。細かく割っただけのものとは認めず、
    // 既存の頂点と座標は普通どおり比べる。
    if (a.length < 3) return false;
    const start = oldFrame[j]!;
    // 世界を一周する輪は、最後の頂点から先頭へ戻る辺で周がひとつ進む。
    const first = oldFrame[next]!;
    const end = long.circlingSide !== undefined && next === 0
      ? { ...first, lon: anchorLonToRef(first.lon, start.lon) } : first;
    // 分割の輪の検査は、目盛りの上で判定する。元の頂点をそのまま保つなら、目盛りから外れた古い
    // 座標での外積の検査は重ねない。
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
      // 元の記録の本体は変更しない。連続経度への展開も全頂点で同じ周を保つ。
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
 * 断面 `slice` で、曲がりのごく近くにあるのが次の辺だけなら、新しい重なりはできない（真）。
 *
 * - 書き換えた後の曲がりの辺そのもの。この辺を引く面どうしは、前に重なっていなければ辺を挟んで
 *   反対側に居て、境を受け渡すだけになる。
 * - 曲がりの端 a・b から離れていく辺。
 *
 * ほかの辺が近くに無ければ、上の辺を引かない面は、曲がりの中を全部覆うか、
 * 全く覆わないかのどちらか。覆う面があれば、新しく重なりうるので偽。迷う形は全部偽にして、
 * 集合演算で確かめる。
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

/** 曲がりを、端 a を原点にした目盛りの座標で測る。短すぎる・長すぎる辺は undefined。 */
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
  // 短い辺は幅に対して曲がりが大きく、経度で 90 度を超える辺は周の選び方が要る。どちらも集合演算に
  // 任せる。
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
 * 面が曲がりの所を覆うか（全部の輪を数える偶奇の判定。近くに面の辺が無いときだけ使う）。
 * 極を囲む輪や、頂点が見つからない輪は、覆うとみなす。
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

/** 近さの判定の許容幅（度）。丸めた頂点が辺から外れる幅（目盛り 1 つ未満）より十分大きい。 */
const NEAR_MARGIN = 1e-4;

/**
 * 経度で絞れない範囲か（半周を超えるか、日付変更線に触れる）。180 と -180 で書かれた地物は、
 * 反対の端にある。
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

/** 頂点の範囲 `box` が `region` と重なるか。経度で絞れない範囲は、緯度だけで見る。 */
function boxNearRegion(box: Box, region: Box): boolean {
  if (box.minLat > region.maxLat + NEAR_MARGIN || box.maxLat < region.minLat - NEAR_MARGIN) return false;
  if (wraps(region) || box.maxLon - box.minLon > 180) return true;
  return box.minLon <= region.maxLon + NEAR_MARGIN && box.maxLon >= region.minLon - NEAR_MARGIN;
}

/** 2 つの矩形を囲む矩形。 */
const boxAround = (a: Box, b: Box): Box => ({
  minLon: Math.min(a.minLon, b.minLon),
  maxLon: Math.max(a.maxLon, b.maxLon),
  minLat: Math.min(a.minLat, b.minLat),
  maxLat: Math.max(a.maxLat, b.maxLat),
});

/**
 * 履歴 → すべての歴史の錨の頂点を囲む外接矩形（頂点が無ければ undefined）。どの歴史の錨も
 * 離れていた履歴だけを記録する。近い履歴で、残りの歴史の錨の頂点まで読まないようにするためである。
 */
const historyBoxes = new WeakMap<FeatureHistory, { readonly box: Box | undefined }>();

/**
 * 履歴のいずれかの歴史の錨が `region` の近くにあるか（{@link snapshotNearRegion}）。履歴全体が
 * 離れていると分かっていれば、歴史の錨を 1 つずつ調べない。
 */
export function nearRegion(history: FeatureHistory, region: Box | undefined): boolean {
  if (region === undefined) return true;
  const known = historyBoxes.get(history);
  if (known !== undefined && (known.box === undefined || !boxNearRegion(known.box, region))) return false;
  const { entries } = history.series;
  if (entries.some((entry) => snapshotNearRegion(entry.anchor.snapshot, region))) return true;
  if (known === undefined) {
    const boxes = entries.flatMap(({ anchor }) => boxOf(anchor.snapshot.vertices) ?? []);
    historyBoxes.set(history, { box: boxes.length === 0 ? undefined : boxes.reduce(boxAround) });
  }
  return false;
}

/**
 * 頂点の範囲が `region` と重なるか、集約地物を含むか。経度で絞れない範囲（半周を
 * 超える・日付変更線に触れる）は、緯度だけで見る。世界を一周する輪は、土地が頂点の範囲の外の
 * 極まで届くので、緯度でも絞らない。`region` が無ければ、全部を近いとみなす。
 */
export function snapshotNearRegion(snap: AnchorSnapshot, region: Box | undefined): boolean {
  if (region === undefined || snap.features.some((f) => f.kind === FEATURE_KIND.Aggregate)) return true;
  if (snap.features.some(circlesWorld)) return true;
  const box = boxOf(snap.vertices);
  return box !== undefined && boxNearRegion(box, region);
}

/**
 * 頂点か辺が、範囲 `box`（ゆとり {@link NEAR_MARGIN}）に掛かるか。経度は 360 度ずらした表記も
 * 見る。
 */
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
