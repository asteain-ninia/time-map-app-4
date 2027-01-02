// 隣り合う面情報どうし（線情報どうし）が、境を共有頂点で持っていない所を見つける。
//
// 共有頂点とは、2 つの地物が同じ頂点 id を使うことである（技術方針 §6.14）。次の 2 つの形は、
// 見た目では境を共有しているが id が別なので、片方の境を動かすと裂ける。編集では作られにくいが、
// 外で作ったファイルや手で直したファイル、一部の確定には残る。
//
// 1. **座標が同じで id が違う頂点**（{@link UNSHARED_SEAM_DETAIL.SameCoordinate}）: 2 つの地物が
//    同じ座標に頂点を持つのに、そこで同じ id を使っていない。座標は `vertexCoordKey` で比べ、経度の
//    +180 度と −180 度は同じとみなす。面情報どうしと線情報どうしだけを調べる。
// 2. **T 字の継ぎ目**（{@link UNSHARED_SEAM_DETAIL.TJunction}）: 面情報の頂点が、別の面情報の辺の
//    途中に乗っているのに、相手にはそこに頂点が無い。`knife/split-geometry.ts` の `liesMidEdge` で
//    判定する。線情報は交わってよいので調べない。
//
// 極の線（緯度 ±90 度に沿う辺）は国境ではないので、その途中の点は 1 で、その辺は 2 で数えない
// （`world-ring/pole-corner.ts`）。
//
// 全部の年を調べる。結果は 2 つの歴史の錨の組だけで決まるので、同じ年に効いている組を 1 度ずつ
// 調べればよい。直轄領が存在しない年と、上位領域と一緒に終わったままの年は除く。記録の書き換えを
// 調べる {@link tJunctionSlices} は、存在するかどうかを見ずに、記録のまま調べる。
//
// 地物の組と形ごとに 1 件を返す。`atTime` は、最初に見つかった年。知らせるだけで、
// 直し方は出さない。
//
// 時間がかかるので、区切りながら進める版（{@link detectUnsharedSeamSteps}）がある。

import type { AnchorEntry } from '../anchor-series';
import { resolveAt } from '../anchor-series';
import { finishProcessSteps } from '../finish-steps';
import type { WorldCoordinate } from '../coordinate';
import { FEATURE_KIND, isDirectDomainLeaf, visibleFeatureName, type Feature } from '../feature';
import { anchorLonToRef, normalizeCoordinate } from '../geo/seam';
import { dissolvedIntervalsOf, endedWithParentIntervals, existenceIndexOf, firstOwnerHistories, hasEndWithChildren } from '../hierarchy/existence';
import { intervalsTest } from '../time/normalized';
import type { FeatureId, VertexId } from '../ids';
import { idToString, stringTupleKey } from '../ids';
import { liesMidEdge } from '../knife/split-geometry';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import type { VertexStore } from '../vertex';
import { vertexCoordKey } from '../vertex-weld';
import { isPole, isPoleLineEdge, isPoleLineFill } from '../world-ring/pole-corner';
import { shortRingOutline } from '../editing/edge-way';
import type { FeatureHistory } from './serialize';

/** 継ぎ目の形。文は `ui/file-ops/repair-flow.ts` が、この値で引く。 */
export const UNSHARED_SEAM_DETAIL = {
  SameCoordinate: 'same-coordinate-different-vertex',
  TJunction: 't-junction',
} as const;

export type UnsharedSeamDetail = (typeof UNSHARED_SEAM_DETAIL)[keyof typeof UNSHARED_SEAM_DETAIL];

/** 見つけた継ぎ目 1 件。 */
export interface UnsharedSeamFinding {
  readonly detail: UnsharedSeamDetail;
  /** 組の 2 つの地物（id の順）。 */
  readonly featureIds: readonly [FeatureId, FeatureId];
  /** 最初に見つかった年のその 2 つの地物の名前。 */
  readonly featureNames: readonly [string, string];
  /** 最初に見つかった年。 */
  readonly atTime: TimePoint;
}

/** 処理を区切って進める型。区切りごとに値は返さない（どこで止めても、続きの結果は変わらない）。 */
type Steps<T> = Generator<void, T, void>;

/** 1 区切りで進める量。頂点・辺・座標・年の 1 件を 1 と数える。 */
const WORK_PER_STEP = 1024;

/** 進めた仕事を数えて、区切る所を言う。 */
class Pace {
  private left = WORK_PER_STEP;

  /** 仕事を `n` 件進めた。区切る所なら真。 */
  spend(n = 1): boolean {
    this.left -= n;
    if (this.left > 0) return false;
    this.left = WORK_PER_STEP;
    return true;
  }
}

/** 歴史の錨 1 つに載っている、頂点を引く面情報・線情報 1 つ。 */
interface Item {
  readonly feature: Feature;
  readonly group: 'area' | 'line';
  readonly store: VertexStore;
  /** この錨が効いている時刻の番号（`times` の添字。昇順）。 */
  readonly slices: readonly number[];
  /** 引いている頂点（初めて使うときに輪を歩いて作る）。 */
  readonly cited: () => Cited;
  /** {@link cited} の表を、区切りながら先に作る。 */
  readonly prepareCited: () => Steps<Cited>;
}

interface Cited {
  /** 使っている頂点の id → 座標のキー（見つからない頂点は入れない）。 */
  readonly keyOf: ReadonlyMap<VertexId, string>;
  /** 引いている頂点 id（体の無い頂点も入れる）。 */
  readonly ids: ReadonlySet<VertexId>;
  /** 使っている頂点の座標のキー。 */
  readonly keys: ReadonlySet<string>;
  /** 引いている頂点のうち、極の線の途中の点。 */
  readonly fills: ReadonlySet<VertexId>;
}

function* citedBy(feature: Feature, store: VertexStore, pace: Pace): Steps<Cited> {
  const ids = new Set<VertexId>();
  const keyOf = new Map<VertexId, string>();
  const fills = new Set<VertexId>();
  const at = (id: VertexId): WorldCoordinate | undefined => store.byId.get(id)?.coordinate;
  for (const list of vertexLists(feature)) {
    for (const [i, id] of list.entries()) {
      if (pace.spend()) yield;
      if (ids.has(id)) continue;
      ids.add(id);
      const v = store.byId.get(id);
      // 体の無い頂点は「存在しない頂点参照」の担当。
      if (v === undefined) continue;
      keyOf.set(id, vertexCoordKey(v.coordinate));
      if (feature.kind !== FEATURE_KIND.Leaf || !isPole(v.coordinate)) continue;
      const [before, after] = [at(list.at(i - 1)!), at(list[(i + 1) % list.length]!)];
      if (before !== undefined && after !== undefined && isPoleLineFill(before, v.coordinate, after)) fills.add(id);
    }
  }
  return { keyOf, ids, keys: new Set(keyOf.values()), fills };
}

/** 調べる所を絞る範囲。 */
export interface SeamArea {
  readonly point: (c: WorldCoordinate) => boolean;
  readonly edge: (a: WorldCoordinate, b: WorldCoordinate) => boolean;
}

/** 2 つの錨が同じ年に効いているなら、その最初の時刻の番号。無ければ -1。 */
function firstCommonSlice(a: readonly number[], b: readonly number[]): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const x = a[i]!;
    const y = b[j]!;
    if (x === y) return x;
    if (x < y) i += 1;
    else j += 1;
  }
  return -1;
}

/** 地物が参照する頂点の並び（面情報は輪ごと、線情報は 1 本）。それ以外の地物は空。 */
function vertexLists(feature: Feature): readonly (readonly VertexId[])[] {
  if (feature.kind === FEATURE_KIND.Leaf) return feature.shape.rings.map((r) => r.vertexIds);
  if (feature.kind === FEATURE_KIND.Line) return [feature.vertexIds];
  return [];
}

/**
 * 輪（線）ごとの頂点の座標。見つからない頂点は undefined。`shortRings` なら、1〜2 点で世界を
 * 一周する輪の、半周以上の辺を分ける点も入れる。
 */
function outlinesOf({ feature, store }: Item, shortRings: boolean): readonly { points: readonly (WorldCoordinate | undefined)[]; divided: boolean }[] {
  const whole = (ids: readonly VertexId[]) => ({ points: ids.map((id) => store.byId.get(id)?.coordinate), divided: false });
  if (!shortRings || feature.kind !== FEATURE_KIND.Leaf) return vertexLists(feature).map(whole);
  return feature.shape.rings.map((ring) => {
    const points = shortRingOutline(ring, store);
    return points === undefined ? whole(ring.vertexIds) : { points, divided: true };
  });
}

/** 歴史の錨ごとに、その錨が有効な時刻の番号を集める（読み込みの検査と同じ求め方）。 */
function* slicesByEntry(
  histories: readonly FeatureHistory[],
  times: readonly TimePoint[],
  calendar: Calendar,
  pace: Pace,
): Steps<Map<AnchorEntry, number[]>> {
  const out = new Map<AnchorEntry, number[]>();
  for (const h of histories) {
    for (let t = 0; t < times.length; t += 1) {
      if (pace.spend()) yield;
      const r = resolveAt(h.series, times[t]!, calendar);
      if (r.kind !== 'present') continue;
      let list = out.get(r.entry);
      if (list === undefined) out.set(r.entry, (list = []));
      list.push(t);
    }
  }
  return out;
}

interface ParentSlices {
  readonly recorded: Set<number>;
  readonly aggregate: Set<number>;
}

/**
 * 直轄領の上位領域に、記録のある年と、集約地物としての記録がある年。始まりの並びがそろっていない
 * 記録でも地図と同じ解釈になるよう、`resolveAt` の結果を使う。
 */
function* collectParentSlices(
  slices: ReadonlyMap<AnchorEntry, readonly number[]>,
  parents: Map<FeatureId, ParentSlices>,
  pace: Pace,
): Steps<void> {
  for (const [entry, at] of slices) {
    for (const feature of entry.anchor.snapshot.features) {
      if (pace.spend()) yield;
      const presence = parents.get(feature.id);
      if (presence === undefined) continue;
      for (const slice of at) {
        if (pace.spend()) yield;
        presence.recorded.add(slice);
        if (feature.kind === FEATURE_KIND.Aggregate) presence.aggregate.add(slice);
      }
    }
  }
}

function* collectItems(
  histories: readonly FeatureHistory[],
  times: readonly TimePoint[],
  calendar: Calendar,
  pace: Pace,
  onlyExisting = false,
): Steps<Item[]> {
  const source = onlyExisting ? firstOwnerHistories(histories) : histories;
  const slices = yield* slicesByEntry(source, times, calendar, pace);
  const items: Item[] = [];
  const marked = onlyExisting && hasEndWithChildren(source) ? existenceIndexOf(source, calendar) : undefined;
  // 普通の末端地物と線情報は、上位領域と一緒に終わっていなければ、記録のある年に存在する。
  // 直轄領も、下位領域ごと終わる印も無ければ、区間の索引を作らない。
  const parents = new Map<FeatureId, ParentSlices>();
  for (const h of source) {
    for (const entry of h.series.entries) {
      const at = slices.get(entry);
      if (at === undefined) continue;
      const store = entry.anchor.snapshot.vertices;
      for (const feature of entry.anchor.snapshot.features) {
        if (pace.spend()) yield;
        if (feature.kind !== FEATURE_KIND.Leaf && feature.kind !== FEATURE_KIND.Line) continue;
        let standing = at;
        if (marked !== undefined) {
          const ended = intervalsTest(endedWithParentIntervals(marked, feature.id), calendar);
          standing = at.filter((slice) => !ended(times[slice]!));
          if (standing.length === 0) continue;
        }
        const parent = feature.parentId;
        if (onlyExisting && isDirectDomainLeaf(feature) && parent !== undefined && parent !== feature.id && !parents.has(parent)) {
          parents.set(parent, { recorded: new Set(), aggregate: new Set() });
        }
        let memo: Cited | undefined;
        items.push({
          feature,
          group: feature.kind === FEATURE_KIND.Leaf ? 'area' : 'line',
          store,
          slices: standing,
          cited: () => (memo ??= finishProcessSteps(citedBy(feature, store, pace))),
          prepareCited: function* () {
            return (memo ??= yield* citedBy(feature, store, pace));
          },
        });
      }
    }
  }
  if (parents.size === 0) return items;
  yield* collectParentSlices(slices, parents, pace);
  const dissolved = new Map<FeatureId, (time: TimePoint) => boolean>();
  let index: ReturnType<typeof existenceIndexOf> | undefined;
  const existing: Item[] = [];
  for (const item of items) {
    if (pace.spend()) yield;
    const parentId = item.feature.parentId;
    if (!isDirectDomainLeaf(item.feature) || parentId === undefined || parentId === item.feature.id) {
      existing.push(item);
      continue;
    }
    const { recorded, aggregate } = parents.get(parentId)!;
    const kept: number[] = [];
    for (const slice of item.slices) {
      if (pace.spend()) yield;
      if (aggregate.has(slice)) {
        kept.push(slice);
      } else if (!recorded.has(slice)) {
        // 上位領域が解散した期間は通常の最上位として存在する。地図と同じ区間で読む。
        let test = dissolved.get(parentId);
        if (test === undefined) {
          index ??= existenceIndexOf(source, calendar);
          test = intervalsTest(dissolvedIntervalsOf(index, parentId), calendar);
          dissolved.set(parentId, test);
        }
        if (test(times[slice]!)) kept.push(slice);
      }
    }
    if (kept.length > 0) existing.push(kept.length === item.slices.length ? item : { ...item, slices: kept });
  }
  return existing;
}

/** 見つけた組を、地物の組と形ごとに最初の年の 1 件へまとめる。 */
class FindingSink {
  private readonly byKey = new Map<string, { slice: number; finding: UnsharedSeamFinding }>();

  constructor(private readonly times: readonly TimePoint[]) {}

  add(detail: UnsharedSeamDetail, x: Item, y: Item, slice: number): void {
    const [a, b] = idToString(x.feature.id) <= idToString(y.feature.id) ? [x, y] : [y, x];
    const key = stringTupleKey([detail, idToString(a.feature.id), idToString(b.feature.id)]);
    const known = this.byKey.get(key);
    if (known !== undefined && known.slice <= slice) return;
    this.byKey.set(key, {
      slice,
      finding: {
        detail,
        featureIds: [a.feature.id, b.feature.id],
        featureNames: [visibleFeatureName(a.feature) ?? '', visibleFeatureName(b.feature) ?? ''],
        atTime: this.times[slice]!,
      },
    });
  }

  /** 年の順、同じ年は形（座標が同じ → T 字）と地物 id の順。 */
  result(): UnsharedSeamFinding[] {
    const order: UnsharedSeamDetail[] = [UNSHARED_SEAM_DETAIL.SameCoordinate, UNSHARED_SEAM_DETAIL.TJunction];
    return [...this.byKey.values()]
      .sort(
        (p, q) =>
          p.slice - q.slice ||
          order.indexOf(p.finding.detail) - order.indexOf(q.finding.detail) ||
          idToString(p.finding.featureIds[0]).localeCompare(idToString(q.finding.featureIds[0])) ||
          idToString(p.finding.featureIds[1]).localeCompare(idToString(q.finding.featureIds[1])),
      )
      .map((e) => e.finding);
  }
}

function* detectSameCoordinate(items: readonly Item[], sink: FindingSink, pace: Pace): Steps<void> {
  // ほとんどの座標は、頂点が 1 つか、どの頂点も同じ id である。違う id がある座標だけ、
  // 地物ごとの表を作る。
  interface Reference { readonly item: Item; readonly id: VertexId }
  interface CoordinateRefs {
    readonly first: Reference;
    more?: Reference[];
    hasDifferentId: boolean;
  }
  const byGroup = new Map<Item['group'], Map<string, CoordinateRefs>>();
  for (const item of items) {
    let byKey = byGroup.get(item.group);
    if (byKey === undefined) byGroup.set(item.group, (byKey = new Map()));
    const cited = yield* item.prepareCited();
    for (const [id, key] of cited.keyOf) {
      if (pace.spend()) yield;
      if (cited.fills.has(id)) continue;
      const here = byKey.get(key);
      if (here === undefined) {
        byKey.set(key, { first: { item, id }, hasDifferentId: false });
      } else {
        (here.more ??= []).push({ item, id });
        if (id !== here.first.id) here.hasDifferentId = true;
      }
    }
  }
  for (const byKey of byGroup.values()) for (const here of byKey.values()) {
    if (pace.spend()) yield;
    if (!here.hasDifferentId) continue;
    const owners = new Map<Item, Set<VertexId>>();
    for (const { item, id } of [here.first, ...(here.more ?? [])]) {
      let ids = owners.get(item);
      if (ids === undefined) owners.set(item, (ids = new Set()));
      ids.add(id);
    }
    if (owners.size < 2) continue;
    const list = [...owners];
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        if (pace.spend()) yield;
        const [x, xIds] = list[i]!;
        const [y, yIds] = list[j]!;
        if (x.feature.id === y.feature.id) continue;
        if ([...xIds].some((id) => yIds.has(id))) continue;
        const slice = firstCommonSlice(x.slices, y.slices);
        if (slice >= 0) sink.add(UNSHARED_SEAM_DETAIL.SameCoordinate, x, y, slice);
      }
    }
  }
}

/** 辺を入れる升目の幅（度）。 */
const CELL_DEG = 0.5;
const CELLS_AROUND = Math.round(360 / CELL_DEG);
/** 辺を升目に入れるとき、外接矩形を広げる幅。`liesMidEdge` が許す 2 目盛りより広く取る。 */
const CELL_MARGIN_DEG = 1e-6;
/** 長い辺や、緯度が世界の範囲を外れた古い記録でも、辺の外接矩形の大きさ分の升目を作らないようにする。 */
const MAX_EDGE_CELLS = 4096;

interface Edge {
  /** 升目の辺を元の順で読めるようにする番号（広い辺を別に置くときに使う）。 */
  readonly order: number;
  /** この辺を使う面情報の記録（どれも同じ地物）。`near` を渡したときだけ、2 つ以上になる。 */
  readonly items: Item[];
  readonly a: WorldCoordinate;
  readonly b: WorldCoordinate;
  /** 端が、輪には無い、辺を分ける点でありうるか（{@link outlinesOf} の `shortRings`）。 */
  readonly divided: boolean;
  /**
   * 外接矩形。経度は a の周で、CELL_MARGIN_DEG だけ広げてある。`liesMidEdge` の前に、
   * これで絞る。
   */
  readonly lonMin: number;
  readonly lonMax: number;
  readonly latMin: number;
  readonly latMax: number;
}

/** 升目の番号。経度は 1 周で折り返す。 */
function cellOf(cx: number, cy: number): number {
  return (cy + CELLS_AROUND) * CELLS_AROUND + (((cx % CELLS_AROUND) + CELLS_AROUND) % CELLS_AROUND);
}

/**
 * `item` の頂点（座標のキー `key`）が、`others`（どれも同じ地物）の辺の途中に乗る。同じ年に
 * 有効かは、まだ判定していない。
 */
type OnTJunction = (item: Item, key: string, others: readonly Item[]) => void;

/** 座標に振る番号の上限（2 つの番号を 1 つの数にまとめるため）。 */
const MAX_SPOTS = 2 ** 26;

/** 同じ座標には同じ番号を返す関数（文字列のキーを頂点の数だけ作らずに済む）。 */
function numberSpots(): (c: WorldCoordinate) => number {
  const byLon = new Map<number, Map<number, number>>();
  let count = 0;
  return ({ lon, lat }) => {
    let byLat = byLon.get(lon);
    if (byLat === undefined) byLon.set(lon, (byLat = new Map()));
    let spot = byLat.get(lat);
    if (spot === undefined) byLat.set(lat, (spot = count++));
    return spot;
  };
}

/**
 * `near` に入る頂点を、地物・座標・id ごとに 1 つにまとめる。`slices` は、その頂点を持つ
 * 歴史の錨のすべての年。
 */
function* heldSpots(
  areas: readonly Item[], near: SeamArea, spotOf: (c: WorldCoordinate) => number, pace: Pace,
): Steps<Iterable<{ readonly item: Item; readonly ids: readonly VertexId[] }>> {
  const byFeature = new Map<FeatureId, Map<VertexId, Map<number, { item: Item & { slices: number[] }; ids: VertexId[] } | undefined>>>();
  const held: { item: Item; ids: VertexId[] }[] = [];
  for (const item of areas) {
    let byId = byFeature.get(item.feature.id);
    if (byId === undefined) byFeature.set(item.feature.id, (byId = new Map()));
    for (const id of new Set(vertexLists(item.feature).flat())) {
      if (pace.spend()) yield;
      const at = item.store.byId.get(id)?.coordinate;
      if (at === undefined) continue;
      let bySpot = byId.get(id);
      if (bySpot === undefined) byId.set(id, (bySpot = new Map()));
      const spot = spotOf(at);
      const known = bySpot.get(spot);
      if (known !== undefined) {
        for (const slice of item.slices) known.item.slices.push(slice);
      } else if (!bySpot.has(spot)) {
        const first = near.point(at) ? { item: { ...item, slices: [...item.slices] }, ids: [id] } : undefined;
        bySpot.set(spot, first);
        if (first !== undefined) held.push(first);
      }
    }
  }
  return held;
}

/**
 * T 字の継ぎ目を探す。`near` を渡すと、その範囲に入る頂点と辺だけを調べる。そのときは、
 * 同じ地物の歴史の錨が同じ座標に持つ辺と頂点を 1 つずつにまとめて、同じ比較を繰り返さない。
 * `found` に渡す `item` の年は、その頂点を持つ歴史の錨の全部の年になる。
 *
 * 見つかる組は同じだが、`found` を呼ぶ順は変わる。順で結果が変わる
 * {@link detectUnsharedSeams} は、`near` を渡さない。
 */
function* detectTJunctions(items: readonly Item[], found: OnTJunction, pace: Pace, near?: SeamArea, shortRings = false): Steps<void> {
  const areas = items.filter((i) => i.group === 'area');
  // 升目 → 面情報ごとの辺。面情報ごとに分けておくのは、自分の辺をまとめて飛ばすためである。
  // 歴史の錨の多い面情報は、同じ升に自分の辺を歴史の錨の数だけ持つので、1 本ずつ飛ばすと時間が
  // 歴史の錨の数の 2 乗になる。
  const grid = new Map<number, Map<FeatureId, Edge[]>>();
  const wide: { owner: FeatureId; edge: Edge; x0: number; x1: number; y0: number; y1: number }[] = [];
  let order = 0;
  // 輪の辺と、割った辺は分ける。同じ座標でも、端に乗る頂点を途中と数えるかが違う。
  const sameEdges = { whole: new Map<FeatureId, Map<number, Edge | undefined>>(), divided: new Map<FeatureId, Map<number, Edge | undefined>>() };
  const spotOf = near === undefined ? undefined : numberSpots();
  for (const item of areas) {
    for (const { points, divided } of outlinesOf(item, shortRings)) {
      const n = points.length;
      for (let k = 0; k < n; k += 1) {
        if (pace.spend()) yield;
        const a = points[k];
        const b = points[(k + 1) % n];
        if (a === undefined || b === undefined || isPoleLineEdge(a, b)) continue;
        let same: Map<number, Edge | undefined> | undefined;
        let position = 0;
        if (near !== undefined) {
          const kind = divided ? sameEdges.divided : sameEdges.whole;
          same = kind.get(item.feature.id);
          if (same === undefined) kind.set(item.feature.id, (same = new Map()));
          position = spotOf!(a) * MAX_SPOTS + spotOf!(b);
          const known = same.get(position);
          known?.items.push(item);
          if (known !== undefined || same.has(position)) continue;
          if (!near.edge(a, b)) {
            same.set(position, undefined);
            continue;
          }
        }
        // 辺は短いほうを通る。経度は a の周にそろえる。
        const bLon = anchorLonToRef(b.lon, a.lon);
        const edge: Edge = {
          order: order++,
          items: [item],
          a,
          b,
          divided,
          lonMin: Math.min(a.lon, bLon) - CELL_MARGIN_DEG,
          lonMax: Math.max(a.lon, bLon) + CELL_MARGIN_DEG,
          latMin: Math.min(a.lat, b.lat) - CELL_MARGIN_DEG,
          latMax: Math.max(a.lat, b.lat) + CELL_MARGIN_DEG,
        };
        same?.set(position, edge);
        const x0 = Math.floor(edge.lonMin / CELL_DEG);
        const x1 = Math.floor(edge.lonMax / CELL_DEG);
        const y0 = Math.floor(edge.latMin / CELL_DEG);
        const y1 = Math.floor(edge.latMax / CELL_DEG);
        const cappedX1 = Math.min(x1, x0 + CELLS_AROUND - 1);
        if ((cappedX1 - x0 + 1) * (y1 - y0 + 1) > MAX_EDGE_CELLS) {
          // 広い辺は升目に入れず、範囲だけを記録する。頂点の升目を調べるときに、候補に加える。
          wide.push({ owner: item.feature.id, edge, x0, x1: cappedX1, y0, y1 });
          continue;
        }
        for (let cx = x0; cx <= x1 && cx < x0 + CELLS_AROUND; cx += 1) {
          for (let cy = y0; cy <= y1; cy += 1) {
            if (pace.spend()) yield;
            const cell = cellOf(cx, cy);
            let bucket = grid.get(cell);
            if (bucket === undefined) grid.set(cell, (bucket = new Map()));
            const own = bucket.get(item.feature.id);
            if (own === undefined) bucket.set(item.feature.id, [edge]);
            else own.push(edge);
          }
        }
      }
    }
  }
  // 広い辺と升目の辺を、元の地物・辺の順に戻す。順が変わると、報告する地物の組と最初の年が変わる。
  const wideBuckets = wide.length === 0 ? undefined : new Map<number, ReadonlyMap<FeatureId, Edge[]> | undefined>();
  const bucketAt = (cx: number, cy: number): ReadonlyMap<FeatureId, Edge[]> | undefined => {
    const cell = cellOf(cx, cy);
    const ordinary = grid.get(cell);
    if (wideBuckets === undefined) return ordinary;
    if (wideBuckets.has(cell)) return wideBuckets.get(cell);
    let combined: Map<FeatureId, Edge[]> | undefined;
    for (const w of wide) {
      if (cy < w.y0 || cy > w.y1 ||
          Math.ceil((w.x0 - cx) / CELLS_AROUND) > Math.floor((w.x1 - cx) / CELLS_AROUND)) continue;
      combined ??= new Map([...(ordinary ?? [])].map(([owner, edges]) => [owner, [...edges]]));
      const edges = combined.get(w.owner);
      if (edges === undefined) combined.set(w.owner, [w.edge]);
      else edges.push(w.edge);
    }
    if (combined === undefined) {
      wideBuckets.set(cell, ordinary);
      return ordinary;
    }
    for (const edges of combined.values()) edges.sort((a, b) => a.order - b.order);
    const sorted = new Map([...combined].sort((a, b) => a[1][0]!.order - b[1][0]!.order));
    wideBuckets.set(cell, sorted);
    return sorted;
  };
  for (const { item, ids } of near === undefined
    ? areas.map((item) => ({ item, ids: item.cited().ids }))
    : yield* heldSpots(areas, near, spotOf!, pace)) {
    for (const id of ids) {
      if (pace.spend()) yield;
      const v = item.store.byId.get(id);
      if (v === undefined) continue;
      const p = normalizeCoordinate(v.coordinate);
      const bucket = bucketAt(Math.floor(p.lon / CELL_DEG), Math.floor(p.lat / CELL_DEG));
      if (bucket === undefined) continue;
      let key: string | undefined;
      for (const [owner, edges] of bucket) {
        if (owner === item.feature.id) continue;
        // 全部を調べるときは、同じ歴史の錨の辺が続いて並ぶ。相手がその点を使っているかは
        // 辺によらないので、同じ歴史の錨なら 1 度だけ調べる。
        let previousOther: Item | undefined;
        let eligible = false;
        for (const edge of edges) {
          if (pace.spend()) yield;
          if (near === undefined) {
            const other = edge.items[0]!;
            if (other !== previousOther) {
              previousOther = other;
              const cited = other.cited();
              eligible = !cited.ids.has(id) && !cited.keys.has(key ??= vertexCoordKey(p));
            }
            if (!eligible) continue;
          }
          if (p.lat < edge.latMin || p.lat > edge.latMax) continue;
          const lon = anchorLonToRef(p.lon, edge.a.lon);
          if (lon < edge.lonMin || lon > edge.lonMax) continue;
          if (near !== undefined) {
            const at = v.coordinate;
            const onEnd = (edge.a.lon === at.lon && edge.a.lat === at.lat) || (edge.b.lon === at.lon && edge.b.lat === at.lat);
            // 割る点と同じ位置の頂点も、輪の辺の途中に乗る。
            if (onEnd ? !edge.divided : !liesMidEdge(p, edge.a, edge.b)) continue;
          } else if (!liesMidEdge(p, edge.a, edge.b)) {
            continue;
          }
          key ??= vertexCoordKey(p);
          const at = key;
          found(item, at, near === undefined ? edge.items : edge.items.filter((other) => {
            const { ids: cited, keys } = other.cited();
            return !cited.has(id) && !keys.has(at);
          }));
        }
      }
    }
  }
}

/**
 * 境の継ぎ目を、地物の組と形ごとに 1 件ずつ返す。`times` は、調べる年の区切り
 * （`distinctAnchorTimes`）。
 */
export function detectUnsharedSeams(
  histories: readonly FeatureHistory[],
  times: readonly TimePoint[],
  calendar: Calendar,
): UnsharedSeamFinding[] {
  return finishProcessSteps(detectUnsharedSeamSteps(histories, times, calendar));
}

/**
 * {@link detectUnsharedSeams} を、区切りながら進める版。1 回に進める量は
 * {@link WORK_PER_STEP} までだが、広い辺がかかる升 1 つ分の並べ直しと、最後の並べ替えは、
 * 1 度に行う。途中で編集されても、最初に渡した記録を最後まで調べる。
 */
export function* detectUnsharedSeamSteps(
  histories: readonly FeatureHistory[],
  times: readonly TimePoint[],
  calendar: Calendar,
): Steps<UnsharedSeamFinding[]> {
  if (times.length === 0) return [];
  const pace = new Pace();
  const items = yield* collectItems(histories, times, calendar, pace, true);
  const sink = new FindingSink(times);
  yield* detectSameCoordinate(items, sink, pace);
  yield* detectTJunctions(items, (item, _key, others) => {
    for (const other of others) {
      const slice = firstCommonSlice(item.slices, other.slices);
      if (slice >= 0) sink.add(UNSHARED_SEAM_DETAIL.TJunction, item, other, slice);
    }
  }, pace);
  yield;
  return sink.result();
}

/**
 * T 字の継ぎ目を、`times` の年ごと・頂点の位置ごとに分けて返す（位置と地物の組 →
 * `times` の番号）。記録を書き換える前後を比べ、新しくできた T 字を見つけるために使う。
 * 前後で同じ `times` を渡す。
 *
 * {@link detectUnsharedSeams} は地物の組ごとに 1 件へまとめるので、前から T 字のある組では、
 * 増えた分が分からない。位置は座標で区別するので、id を付け替えただけでは新しい T 字と数えない。
 *
 * `near` を渡すと、その範囲だけを調べる。`shortRings` なら、1〜2 点で世界を一周する輪の、
 * 半周以上の辺に乗る頂点も返す。
 */
export function tJunctionSlices(
  histories: readonly FeatureHistory[],
  times: readonly TimePoint[],
  calendar: Calendar,
  near?: SeamArea,
  shortRings = false,
): ReadonlyMap<string, ReadonlySet<number>> {
  const out = new Map<string, Set<number>>();
  if (times.length === 0) return out;
  // 有効期間の長い歴史の錨 1 つに対して、有効期間の短い歴史の錨が多数対応することがあるため、
  // 短いほうの年だけを走査する。
  const sliceSets = new Map<Item['slices'], ReadonlySet<number>>();
  const setOf = (slices: Item['slices']): ReadonlySet<number> => {
    let known = sliceSets.get(slices);
    if (known === undefined) sliceSets.set(slices, (known = new Set(slices)));
    return known;
  };
  const pace = new Pace();
  const items = finishProcessSteps(collectItems(histories, times, calendar, pace));
  finishProcessSteps(detectTJunctions(items, (item, key, others) => {
    if (others.length === 0) return;
    const spot = JSON.stringify([key, item.feature.id, others[0]!.feature.id]);
    const here = out.get(spot) ?? new Set<number>();
    for (const other of others) {
      const [few, many] = item.slices.length <= other.slices.length ? [item.slices, other.slices] : [other.slices, item.slices];
      const during = setOf(many);
      for (const slice of few) if (during.has(slice)) here.add(slice);
    }
    if (here.size > 0) out.set(spot, here);
  }, pace, near, shortRings));
  return out;
}
