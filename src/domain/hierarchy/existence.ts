// その年に存在する地物を、記録から読み取る。上位領域が下位領域を失って存在しなくなることは、
// 記録せず、そのつど読み取る。
//
// **記録の断面**は、その年に効いている歴史の錨にある地物の列である。**存在する地物**は、
// そこから次の決まりで読み取る。
//
// 1. 点情報・線情報・末端地物（直轄領を除く）は、記録があれば存在する。
// 2. 集約地物は、下位領域のうち数えられるものが 1 つでもあれば存在する。
//    末端地物の下位領域（直轄領も）は記録があれば数え、集約地物の下位領域は存在すれば数える。
// 3. 直轄領は、上位領域の記録で決まる。上位領域が存在するかではなく、記録の有無と種類だけを
//    見るので、2 と循環しない。
//    (a) その年に集約地物の記録がある: 直轄領として存在する。
//    (b) その年に末端地物の記録がある: 存在しない。
//    (c) その年に記録が無く、直前の記録が集約地物で終わっている（**解散**の年）: 直轄領の印と所属を
//    外した、最上位の地物として存在する。記録は書き換えないので、上位領域の終わりを外せば直轄領に
//    戻る。直前の記録が末端地物でも、その終わりの年ちょうどから直轄領の記録が始まるなら、
//    同じに読む（下位領域ができた年ちょうどに上位領域を終わらせた形）。
//    (d) それ以外（上位領域がまだ始まっていない年など）: 存在しない。
// 4. 所属が輪になった記録では、輪の中の集約地物どうしは互いを支えない。輪の外に数えられる下位領域が
//    無ければ存在しない。
// 5. 載っている地物が全部存在しない歴史の錨は、頂点も使わない。存在しない直轄領の古い頂点が、
//    共有する頂点の座標を上書きしないようにするため。
// 6. 下位領域ごと終わる印（`anchor-series.ts` の `AnchorEnd`）のある終わりの年 e からは、
//    その地物を指していた記録のうち、e より古い年に始まる歴史の錨のものは存在しない。
//    さらに下の下位領域も、同じ e で同じに読む。戻るのは、上位領域か自分に、e 以後に始まる歴史の
//    錨がある年からである。自分だけが先に戻れば、上位領域が居ない間は 3 の (c) と同じに読む。
//    1〜5 は、ここで存在しないと決まった記録を除いてから読む。一緒に終わっている間に自分の記録も
//    終わるなら、次に自分の記録が始まる年まで終わったままとする。
//
// 画面に出す年の状態と、年ごとの検査は {@link existingSlice} を使う。記録を書く側は
// {@link recordedSliceAt} を使い、読み取った結果を記録に書き戻さない。ただし、下位領域が居るか、
// その年に居るかを **数える** ときは、書く側も存在する地物で数える。記録で数えると、存在しない国を
// 下位領域に数えて、画面から作った編集案と食い違う。
//
// 区間で答える関数（{@link existenceIntervals} など）も同じ決まりで、どの年で見ても断面と同じ
// 答えになる。

import { effectiveEnd, endsWithChildren, endTime, resolveAt, withEntryEnd, type AnchorEntry } from '../anchor-series';
import {
  changedHistories,
  endsBefore,
  insideAny,
  intersectIntervals,
  mergeIntervals,
  overlapsAny,
  subtractIntervals,
  type TimeInterval,
} from '../affiliation/series-intervals';
import { FEATURE_KIND, isDirectDomainLeaf, referencedVertexIds, withVanishedParentDetached, type Feature } from '../feature';
import type { FeatureId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, isWithin, normalize } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, forEachHeldVertex, hasVertex, sameVertexBody, type Vertex, type VertexStore } from '../vertex';

/** 断面の 1 件: その年に効いている歴史の錨 1 つ。 */
export interface SliceEntry {
  /** 系列の持ち主。 */
  readonly ownerId: FeatureId;
  /** 錨に載っている地物のうち、断面に出すもの（記録の断面では全部）。 */
  readonly features: readonly Feature[];
  /** 錨の頂点の表。 */
  readonly vertices: VertexStore;
}

/** その年に、上位領域 `parentId` が解散しているか（決まり 3 の (c)）。 */
export type IsDissolved = (parentId: FeatureId) => boolean;

/** その年に、地物が上位領域と一緒に終わったままか（決まり 6）。 */
export type IsEndedWithParent = (id: FeatureId) => boolean;

/** 年の断面。`features` は `entries` の地物を順に並べたもの。同じ id の重複は除かない。 */
export interface Slice {
  readonly entries: readonly SliceEntry[];
  readonly features: readonly Feature[];
  readonly isDissolved: IsDissolved;
  /** 下位領域ごと終わる印がどの記録にも無ければ null。 */
  readonly isEndedWithParent: IsEndedWithParent | null;
}

/**
 * `at` の年の {@link IsDissolved}。その年の記録だけでは、上位領域が終わったのか、
 * まだ始まっていないのかが分からないので、記録の区間の索引から引く。索引は、要るときに初めて
 * 作る。
 */
export function isDissolvedAt(histories: readonly FeatureHistory[], at: TimePoint, calendar: Calendar): IsDissolved {
  return (parentId) =>
    dissolvedIntervalsOf(existenceIndexOf(histories, calendar), parentId).some((iv) => isWithin(at, iv.start, iv.end, calendar));
}

/** `at` の年の {@link IsEndedWithParent}。印がどの記録にも無ければ null で、索引も作らない。 */
export function isEndedWithParentAt(
  histories: readonly FeatureHistory[], at: TimePoint, calendar: Calendar,
): IsEndedWithParent | null {
  if (!hasEndWithChildren(histories)) return null;
  return (id) => insideAny(at, endedWithParentIntervals(existenceIndexOf(histories, calendar), id), calendar);
}

/** 印を全部外した記録の覚え（記録の配列ごと）。 */
const withoutEndMarks = new WeakMap<readonly FeatureHistory[], readonly FeatureHistory[]>();

/**
 * 地物 `id` が、どこかの年に存在するか。下位領域ごと終わる印だけのためにどの年にも存在しない
 * 地物は、存在すると判定する。印を外せば戻るので、データの誤りとは扱わない。
 */
export function existsInSomeYear(histories: readonly FeatureHistory[], id: FeatureId, calendar: Calendar): boolean {
  if (existenceIntervals(existenceIndexOf(histories, calendar), id).length > 0) return true;
  const plain = withoutEndingChildren(histories);
  return plain !== histories && existenceIntervals(existenceIndexOf(plain, calendar), id).length > 0;
}

/** 下位領域ごと終わる印を全部外した記録。印が無ければ `histories` をそのまま返す。 */
export function withoutEndingChildren(histories: readonly FeatureHistory[]): readonly FeatureHistory[] {
  if (!hasEndWithChildren(histories)) return histories;
  let plain = withoutEndMarks.get(histories);
  if (plain === undefined) {
    plain = histories.map((h) => markedHistories.get(h) !== true ? h : {
      ...h,
      series: { entries: h.series.entries.map((e) => (e.end === null ? e : withEntryEnd(e, endTime(e.end)))) },
    });
    withoutEndMarks.set(histories, plain);
  }
  return plain;
}

/** 系列ごとの、下位領域ごと終わる印があるかの覚え。 */
const markedHistories = new WeakMap<FeatureHistory, boolean>();

const markedAnywhere = new WeakMap<readonly FeatureHistory[], boolean>();

/**
 * どこかの記録に、下位領域ごと終わる印があるか。地物ごとに呼ばれるので、同じ配列は
 * 1 度だけ調べる。
 */
export function hasEndWithChildren(histories: readonly FeatureHistory[]): boolean {
  const known = markedAnywhere.get(histories);
  if (known !== undefined) return known;
  let found = false;
  for (const h of histories) {
    let marked = markedHistories.get(h);
    if (marked === undefined) {
      marked = h.series.entries.some((entry) => endsWithChildren(entry.end));
      markedHistories.set(h, marked);
    }
    found ||= marked;
  }
  markedAnywhere.set(histories, found);
  return found;
}

/** 同じ地物の履歴が重複するときは、読み込みの修復と同じく先の履歴を使う。 */
export function firstOwnerHistories(histories: readonly FeatureHistory[]): readonly FeatureHistory[] {
  const seen = new Set<FeatureId>();
  const first = histories.filter((h) => {
    if (seen.has(h.featureId)) return false;
    seen.add(h.featureId);
    return true;
  });
  return first.length === histories.length ? histories : first;
}

/** その年の記録の断面。 */
export function recordedSliceAt(histories: readonly FeatureHistory[], at: TimePoint, calendar: Calendar): Slice {
  const entries: SliceEntry[] = [];
  const features: Feature[] = [];
  for (const h of histories) {
    const r = resolveAt(h.series, at, calendar);
    if (r.kind !== 'present') continue;
    const snap = r.entry.anchor.snapshot;
    entries.push({ ownerId: h.featureId, features: snap.features, vertices: snap.vertices });
    for (const f of snap.features) features.push(f);
  }
  return {
    entries,
    features,
    isDissolved: isDissolvedAt(histories, at, calendar),
    isEndedWithParent: isEndedWithParentAt(histories, at, calendar),
  };
}

/** その年に存在する地物と、その歴史の錨の頂点（上の決まり 1〜6）。 */
export function existingSliceAt(histories: readonly FeatureHistory[], at: TimePoint, calendar: Calendar): Slice {
  return existingSlice(recordedSliceAt(firstOwnerHistories(histories), at, calendar));
}

/** 記録から、存在する地物だけを残す。すべて存在するなら `recorded` をそのまま返す。 */
export function existingSlice(recorded: Slice): Slice {
  const read = existenceReader(recorded.features, recorded.isDissolved, recorded.isEndedWithParent);
  if (read === null) return recorded;
  const entries: SliceEntry[] = [];
  const all: Feature[] = [];
  let changed = false;
  for (const e of recorded.entries) {
    const features = readAll(e.features, read);
    all.push(...features);
    if (features === e.features) {
      entries.push(e);
      continue;
    }
    changed = true;
    // 載っている地物が全部存在しない錨は、頂点も出さない（決まり 5）。
    if (features.length > 0) entries.push({ ownerId: e.ownerId, features, vertices: e.vertices });
  }
  return changed ? { ...recorded, entries, features: all } : recorded;
}

/**
 * その時点の頂点の表。同じ id の頂点は、並びの後ろの歴史の錨のものを使う。`only` を渡すと、
 * その地物が使う頂点だけを入れる。
 */
export function sliceVertexStore(slice: Slice, only?: Iterable<Feature>): VertexStore {
  const all: Vertex[] = [];
  if (only === undefined) {
    for (const e of slice.entries) for (const v of e.vertices.byId.values()) all.push(v);
    return createVertexStore(all);
  }
  const wanted = new Map<VertexId, true>();
  for (const f of only) for (const id of referencedVertexIds(f)) wanted.set(id, true);
  if (wanted.size > 0) for (const e of slice.entries) forEachHeldVertex(e.vertices, wanted, (_, v) => all.push(v));
  return createVertexStore(all);
}

/** 使い回す索引が、現在の頂点数の何倍まで古い頂点を保持してよいか。超えたら作り直す。 */
const VERTEX_INDEX_KEEP = 2;

/**
 * 断面から頂点を id で引く。答えは {@link sliceVertexStore} と同じになる。
 *
 * 確定の途中では、歴史の錨が 1 つ替わるたびに新しい断面ができる。そのたびに全部の頂点の表を
 * 作ると重いので、「どの表がこの id を持つか」の索引を断面をまたいで使い回し、初めて見る表だけを
 * 足す。いまの断面に無い表は読み飛ばすので、古い座標は返らない。
 */
export function createSliceVertexReader(): {
  readonly read: (slice: Slice, ids: Iterable<VertexId>) => VertexStore;
  readonly clear: () => void;
} {
  const holders = new Map<VertexId, VertexStore[]>();
  const known = new Set<VertexStore>();
  let held = 0;
  const clear = (): void => {
    holders.clear();
    known.clear();
    held = 0;
  };
  const learn = (store: VertexStore): void => {
    known.add(store);
    held += store.byId.size;
    for (const v of store.byId.values()) {
      const stores = holders.get(v.id);
      if (stores === undefined) holders.set(v.id, [store]);
      else stores.push(store);
    }
  };
  return {
    clear,
    read(slice, ids) {
      const order = new Map<VertexStore, number>();
      let size = 0;
      slice.entries.forEach((e, i) => {
        order.set(e.vertices, i);
        size += e.vertices.byId.size;
        if (!known.has(e.vertices)) learn(e.vertices);
      });
      if (held > VERTEX_INDEX_KEEP * size) {
        clear();
        for (const store of order.keys()) learn(store);
      }
      const found: Vertex[] = [];
      for (const id of new Set(ids)) {
        let last = -1;
        let body: Vertex | undefined;
        for (const store of holders.get(id) ?? []) {
          const at = order.get(store) ?? -1;
          if (at > last) [last, body] = [at, store.byId.get(id)];
        }
        if (body !== undefined) found.push(body);
      }
      return createVertexStore(found);
    },
  };
}

/**
 * 断面 `to` の地物のうち、使う頂点の座標が断面 `from` と違うかもしれないもの。違わないものが
 * 入ることはあるが、違うものは漏らさない。歴史の錨の並びが 2 つの断面で違い、決められなければ
 * undefined を返す（呼び出し側は、全部が違うとみなす）。
 *
 * 並びが同じなら、どの歴史の錨でも座標が同じ頂点は、引いた結果も同じになる。残りの頂点を
 * 使いうるのは、その頂点を持つ歴史の錨の地物と、自分の歴史の錨に無い頂点を使う地物だけである。
 */
export function featuresWithOtherVertices(from: Slice, to: Slice): ReadonlySet<Feature> | undefined {
  const order = new Map<FeatureId, number>();
  from.entries.forEach((e, i) => order.set(e.ownerId, i));
  if (order.size !== from.entries.length) return undefined;

  const other = new Map<VertexId, true>();
  const collect = (store: VertexStore, against: VertexStore | undefined): void => {
    for (const v of store.byId.values()) if (!sameVertexBody(against?.byId.get(v.id), v)) other.set(v.id, true);
  };
  let last = -1;
  const seen = new Set<FeatureId>();
  for (const e of to.entries) {
    if (seen.has(e.ownerId)) return undefined;
    seen.add(e.ownerId);
    const i = order.get(e.ownerId);
    if (i === undefined) {
      collect(e.vertices, undefined);
      continue;
    }
    if (i < last) return undefined;
    last = i;
    const was = from.entries[i]!.vertices;
    if (was === e.vertices) continue;
    collect(e.vertices, was);
    collect(was, e.vertices);
  }
  for (const e of from.entries) if (!seen.has(e.ownerId)) collect(e.vertices, undefined);

  const out = new Set<Feature>();
  if (other.size === 0) return out;
  for (const e of to.entries) {
    let holds = false;
    forEachHeldVertex(e.vertices, other, () => {
      holds = true;
    });
    for (const f of e.features) if (holds || !holdsOwnVertices(e.vertices, f)) out.add(f);
  }
  return out;
}

/** 使う頂点を全部自分の歴史の錨に持つと、確かめた地物。 */
const selfHeld = new WeakMap<VertexStore, WeakSet<Feature>>();

function holdsOwnVertices(store: VertexStore, feature: Feature): boolean {
  let known = selfHeld.get(store);
  if (known?.has(feature) === true) return true;
  if (!referencedVertexIds(feature).every((id) => hasVertex(store, id))) return false;
  if (known === undefined) selfHeld.set(store, (known = new WeakSet()));
  known.add(feature);
  return true;
}

/** 所属の指す地物（自分自身を指す記録は所属なしと読む）。 */
function parentOf(f: Feature): FeatureId | undefined {
  return f.parentId === f.id ? undefined : f.parentId;
}

/** 解散の年の直轄領の写し。毎回作ると、同じ地物を「変わった」とみなす所がある。 */
const releasedCopies = new WeakMap<Feature, Feature>();

function releasedCopy(feature: Feature): Feature {
  let copy = releasedCopies.get(feature);
  if (copy === undefined) releasedCopies.set(feature, (copy = withVanishedParentDetached(feature)));
  return copy;
}

/** 記録 1 件を、その年に存在する地物として読む（存在しなければ undefined）。 */
type ReadExisting = (recorded: Feature) => Feature | undefined;

/** `features` を `read` で読む。どれも変わらなければ同じ配列を返す。 */
function readAll(features: readonly Feature[], read: ReadExisting): readonly Feature[] {
  const out: Feature[] = [];
  let same = true;
  for (const f of features) {
    const now = read(f);
    if (now !== f) same = false;
    if (now !== undefined) out.push(now);
  }
  return same ? features : out;
}

/**
 * その時点の記録にある地物 `recorded` のうち、その年に存在するもの。並びは保つ。解散の年の
 * 直轄領は、印と所属を外した写しにする。全部が存在するなら、同じ配列を返す。決まり 6 で存在しない
 * 記録は、先に除いてから渡す。
 */
export function existingFeatures(recorded: readonly Feature[], isDissolved: IsDissolved): readonly Feature[] {
  const read = existenceReader(recorded, isDissolved, null);
  return read === null ? recorded : readAll(recorded, read);
}

/**
 * 記録の断面 `recorded` の地物を 1 件ずつ読む {@link ReadExisting}。全部が存在すると分かれば
 * null。
 */
function existenceReader(
  recorded: readonly Feature[],
  isDissolved: IsDissolved,
  isEndedWithParent: IsEndedWithParent | null,
): ReadExisting | null {
  if (isEndedWithParent !== null) {
    const kept = recorded.filter((f) => !isEndedWithParent(f.id));
    if (kept.length < recorded.length) {
      const read = existenceReader(kept, isDissolved, null);
      return (f) => (isEndedWithParent(f.id) ? undefined : read === null ? f : read(f));
    }
  }
  if (!recorded.some((f) => f.kind === FEATURE_KIND.Aggregate || isDirectDomainLeaf(f))) return null;

  const aggregateIds = new Set<FeatureId>();
  const recordedIds = new Set<FeatureId>();
  for (const f of recorded) {
    recordedIds.add(f.id);
    if (f.kind === FEATURE_KIND.Aggregate) aggregateIds.add(f.id);
  }
  const readLeaf: ReadExisting = (f) => {
    if (!isDirectDomainLeaf(f)) return f;
    const p = parentOf(f);
    if (p === undefined || aggregateIds.has(p)) return f;
    return !recordedIds.has(p) && isDissolved(p) ? releasedCopy(f) : undefined;
  };

  // 数えられる下位領域を持つ集約地物から始め、上位領域へ広げる。
  const alive = new Set<FeatureId>();
  const queue: FeatureId[] = [];
  const parentsViaAggregate = new Map<FeatureId, FeatureId[]>();
  for (const f of recorded) {
    const p = parentOf(f);
    if (f.kind === FEATURE_KIND.Aggregate) {
      if (p === undefined) continue;
      const list = parentsViaAggregate.get(f.id);
      if (list === undefined) parentsViaAggregate.set(f.id, [p]);
      else list.push(p);
      continue;
    }
    if (readLeaf(f) !== undefined) queue.push(f.id);
    if (p !== undefined && aggregateIds.has(p) && !alive.has(p)) {
      alive.add(p);
      queue.push(p);
    }
  }
  for (let i = 0; i < queue.length; i += 1) {
    for (const p of parentsViaAggregate.get(queue[i]!) ?? []) {
      if (!aggregateIds.has(p) || alive.has(p)) continue;
      alive.add(p);
      queue.push(p);
    }
  }
  return (f) => (f.kind !== FEATURE_KIND.Aggregate ? readLeaf(f) : alive.has(f.id) ? f : undefined);
}

/**
 * 記録はあるが、下位領域が無くてその年に存在しない集約地物。地図と一覧には出ないが、所属の変更と
 * 結合の行き先の候補には出す。同じ id の地物がその年に存在するなら、入れない。
 */
export function absentAggregates(recorded: readonly Feature[]): readonly Feature[] {
  // 解散の年の直轄領は集約地物ではないので、どちらとして扱っても結果は変わらない。
  const kept = existingFeatures(recorded, () => false);
  if (kept === recorded) return [];
  const taken = new Set<FeatureId>();
  for (const f of kept) taken.add(f.id);
  const out: Feature[] = [];
  for (const f of recorded) {
    if (f.kind !== FEATURE_KIND.Aggregate || taken.has(f.id)) continue;
    taken.add(f.id);
    out.push(f);
  }
  return out;
}

/**
 * 1 つの時点だけを見る検査（`validateHierarchy`）に渡す地物。`features` から、下位領域が無くて
 * 存在しない集約地物を除く。無ければ `features` をそのまま返す。
 */
export function standingInSlice(features: readonly Feature[]): readonly Feature[] {
  const absent = new Set<Feature>(absentAggregates(features));
  return absent.size === 0 ? features : features.filter((f) => !absent.has(f));
}

/** 記録 1 つが効いている区間と、その記録の種類・所属。 */
interface RecordSpan {
  readonly interval: TimeInterval;
  readonly kind: Feature['kind'];
  readonly parentId: FeatureId | undefined;
  /** 直轄領の印があり、上位領域を指していれば、その上位領域。 */
  readonly directDomainOf: FeatureId | undefined;
  /** 区間の終わりが、下位領域ごと終わる印のある終わりか。 */
  readonly endsWithChildren: boolean;
}

interface PointingRecord {
  readonly childId: FeatureId;
  readonly span: RecordSpan;
}

/** 区間の索引（記録 1 式につき 1 回作る）。 */
export interface ExistenceIndex {
  readonly calendar: Calendar;
  /** 地物ごとの、記録が効いている区間。 */
  readonly spansOf: ReadonlyMap<FeatureId, readonly RecordSpan[]>;
  /** 上位領域ごとの、その地物を指している記録。 */
  readonly pointingAt: ReadonlyMap<FeatureId, readonly PointingRecord[]>;
  /** 下位領域ごと終わる印のある終わりを持つ地物。 */
  readonly endingWithChildren: ReadonlySet<FeatureId>;
}

interface HistorySpans {
  readonly calendar: Calendar;
  readonly records: readonly { readonly featureId: FeatureId; readonly span: RecordSpan }[];
}

/** 履歴ごとの記録区間のキャッシュ（確定で入れ替わらなかった履歴は作り直さない）。 */
const spansByHistory = new WeakMap<FeatureHistory, HistorySpans>();

function historySpans(h: FeatureHistory, calendar: Calendar): HistorySpans {
  const known = spansByHistory.get(h);
  if (known !== undefined && known.calendar === calendar) return known;
  const records: { featureId: FeatureId; span: RecordSpan }[] = [];
  const entries = h.series.entries;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    const end = effectiveEnd(entries, i, calendar);
    if (end !== null && compare(entry.start, end, calendar) >= 0) continue;
    const interval: TimeInterval = { start: entry.start, end };
    // 印は、終わる系列の持ち主だけのもの（同じ歴史の錨に載るほかの地物は、時刻だけを共にする）。
    const ending = endsWithChildren(entry.end) && end !== null && compare(entry.end!, end, calendar) === 0;
    for (const f of entry.anchor.snapshot.features) {
      const parentId = parentOf(f);
      const directDomainOf = isDirectDomainLeaf(f) ? parentId : undefined;
      records.push({ featureId: f.id, span: { interval, kind: f.kind, parentId, directDomainOf, endsWithChildren: ending && f.id === h.featureId } });
    }
  }
  const made: HistorySpans = { calendar, records };
  spansByHistory.set(h, made);
  return made;
}

/** 記録の区間を、地物・種類・所属・直轄領の印ごとにまとめる。連続する歴史の錨は 1 つの区間にする。 */
function recordedPresence(h: FeatureHistory, calendar: Calendar): ReadonlyMap<string, readonly TimeInterval[]> {
  const out = new Map<string, TimeInterval[]>();
  for (const { featureId, span } of historySpans(h, calendar).records) {
    const key = JSON.stringify([featureId, span.kind, span.parentId ?? null, span.directDomainOf ?? null]);
    const intervals = out.get(key);
    if (intervals === undefined) out.set(key, [span.interval]);
    else intervals.push(span.interval);
  }
  return new Map([...out].map(([key, intervals]) => [key, mergeIntervals(intervals, calendar)]));
}

/**
 * 記録を `before` から `after` に書き換えても存在しなくなる地物が無いと、変わった履歴だけを見て
 * 言えるか。前からある履歴が、同じ地物・種類・所属を同じ区間に持っていれば真。偽なら、
 * 索引を作って確かめる。
 *
 * 決まり 6 は歴史の錨の始まりの年も読むので、印がある間は、前からあった始まりが減ったときと、
 * 印が変わったときも偽にする。
 */
export function keepsRecordedPresence(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
): boolean {
  const existed = new Set(before);
  const [was, now] = [new Map<FeatureId, FeatureHistory>(), new Map<FeatureId, FeatureHistory>()];
  for (const h of changedHistories(before, after)) {
    const side = existed.has(h) ? was : now;
    if (side.has(h.featureId)) return false; // 同じ地物の系列が 2 つある記録は、索引で確かめる。
    side.set(h.featureId, h);
  }
  // 既存の履歴を残して、同じ地物の履歴を追加したときも、存在する年は変わりうる。
  const added = new Set([...now.keys()].filter((id) => !was.has(id)));
  if (added.size > 0 && before.some((h) => added.has(h.featureId))) return false;
  const same = (a: TimePoint | null, b: TimePoint | null): boolean =>
    a === b || (a !== null && b !== null && compare(a, b, calendar) === 0);
  return [...was].every(([id, h]) => {
    const next = now.get(id);
    if (next === undefined) return false;
    if (!keepsStartsAndMarks(h, next, calendar) && (hasEndWithChildren(before) || hasEndWithChildren(after))) return false;
    const kept = recordedPresence(next, calendar);
    const old = recordedPresence(h, calendar);
    return old.size === kept.size && [...old].every(([key, spans]) => {
      const spansNow = kept.get(key);
      return spansNow?.length === spans.length &&
        spans.every((iv, i) => same(iv.start, spansNow[i]!.start) && same(iv.end, spansNow[i]!.end));
    });
  });
}

/** `next` が `h` の歴史の錨の始まりをすべて持ち、下位領域ごと終わる印のある終わりが同じかどうか。 */
function keepsStartsAndMarks(h: FeatureHistory, next: FeatureHistory, calendar: Calendar): boolean {
  const starts = new Set(next.series.entries.map((e) => normalize(e.start, calendar)));
  const marks = (of: FeatureHistory): string => JSON.stringify(
    historySpans(of, calendar).records.filter(({ span }) => span.endsWithChildren)
      .map(({ featureId, span }) => [featureId, normalize(span.interval.end!, calendar)]));
  return h.series.entries.every((e) => starts.has(normalize(e.start, calendar))) && marks(h) === marks(next);
}

/** 記録ごとの、区間の索引。記録は書き換えずに新しい配列に置き換えるので、配列をキーにできる。 */
const indexByHistories = new WeakMap<readonly FeatureHistory[], Map<Calendar, ExistenceIndex>>();
// ほかの記録に左右されない地物だけは、別の索引でも結果を使い回す。集約地物、直轄領、別の履歴にも
// 記録がある地物は除く。
const plainSourcesByIndex = new WeakMap<ExistenceIndex, ReadonlyMap<FeatureId, HistorySpans>>();
const plainIntervalsBySource = new WeakMap<HistorySpans, readonly TimeInterval[]>();
const plainOwnerBySource = new WeakMap<HistorySpans, boolean>();

function isPlainOwner(source: HistorySpans, owner: FeatureId): boolean {
  const cached = plainOwnerBySource.get(source);
  if (cached !== undefined) return cached;
  const plain = source.records.length > 0 && source.records.every(({ featureId, span }) =>
    featureId === owner && span.kind !== FEATURE_KIND.Aggregate && span.directDomainOf === undefined);
  plainOwnerBySource.set(source, plain);
  return plain;
}

/** 記録 `histories` の区間の索引。同じ地物の履歴が重複していれば、先のものを使う。 */
export function existenceIndexOf(histories: readonly FeatureHistory[], calendar: Calendar): ExistenceIndex {
  let byCalendar = indexByHistories.get(histories);
  if (byCalendar === undefined) {
    byCalendar = new Map();
    indexByHistories.set(histories, byCalendar);
  }
  const known = byCalendar.get(calendar);
  if (known !== undefined) return known;
  const spansOf = new Map<FeatureId, RecordSpan[]>();
  const pointingAt = new Map<FeatureId, PointingRecord[]>();
  const endingWithChildren = new Set<FeatureId>();
  const plainSources = new Map<FeatureId, HistorySpans>();
  for (const h of firstOwnerHistories(histories)) {
    const previous = spansByHistory.get(h);
    const source = previous?.calendar === calendar ? previous : historySpans(h, calendar);
    // すべて新しい履歴を読むときは追加のキャッシュを作らない。再利用した履歴だけが候補。
    if (source === previous && isPlainOwner(source, h.featureId) && !spansOf.has(h.featureId)) {
      plainSources.set(h.featureId, source);
    } else if (plainSources.size > 0) {
      // 別の系列が同じ地物の記録を含む場合は、索引全体から読む。
      for (const { featureId } of source.records) plainSources.delete(featureId);
    }
    for (const { featureId, span } of source.records) {
      const list = spansOf.get(featureId);
      if (list === undefined) spansOf.set(featureId, [span]);
      else list.push(span);
      if (span.endsWithChildren) endingWithChildren.add(featureId);
      if (span.parentId === undefined) continue;
      const pointing = pointingAt.get(span.parentId);
      if (pointing === undefined) pointingAt.set(span.parentId, [{ childId: featureId, span }]);
      else pointing.push({ childId: featureId, span });
    }
  }
  const index: ExistenceIndex = { calendar, spansOf, pointingAt, endingWithChildren };
  if (plainSources.size > 0) plainSourcesByIndex.set(index, plainSources);
  byCalendar.set(calendar, index);
  return index;
}

interface IntervalMemo {
  readonly done: Map<FeatureId, readonly TimeInterval[]>;
  /** 輪をたどったことがあれば、集約地物の結果はすべてまとめて求めてある。 */
  solvedAll: boolean;
}

const memoByIndex = new WeakMap<ExistenceIndex, IntervalMemo>();

function memoOf(index: ExistenceIndex): IntervalMemo {
  let memo = memoByIndex.get(index);
  if (memo === undefined) {
    memo = { done: new Map(), solvedAll: false };
    memoByIndex.set(index, memo);
  }
  return memo;
}

/** 記録が途切れる区間。記録の終わりから、次の記録の始まりまで。 */
function gapsAfter(recorded: readonly TimeInterval[]): readonly TimeInterval[] {
  return recorded.flatMap(({ end }, i) => (end === null ? [] : [{ start: end, end: recorded[i + 1]?.start ?? null }]));
}

interface EndedWithParent {
  /** 地物ごとの、上位領域と一緒に終わったままの区間。 */
  readonly ended: ReadonlyMap<FeatureId, readonly TimeInterval[]>;
  /** 地物ごとの、下位領域も一緒に終わらせる区間（終わる年から、自分が戻る年まで）。 */
  readonly ending: ReadonlyMap<FeatureId, readonly TimeInterval[]>;
}

const endedByIndex = new WeakMap<ExistenceIndex, EndedWithParent>();
const NO_INTERVALS: readonly TimeInterval[] = [];

/**
 * 地物 `id` が、上位領域と一緒に終わったままの区間（決まり 6）。古い順で、重ならない。
 * 自分の記録が途切れている年も、次に始まる年まで含む。
 */
export function endedWithParentIntervals(index: ExistenceIndex, id: FeatureId): readonly TimeInterval[] {
  return endedWithParentOf(index)?.ended.get(id) ?? NO_INTERVALS;
}

/**
 * 地物 `id` の歴史の錨を `at` で分けるときに、実際に分ける年。上位領域と一緒に終わったままの
 * 年なら、再び存在する年を返す（存在しなければ null）。終わったままの年で分けると、その年に始まる
 * 歴史の錨ができ、その年から再び存在するとみなされる（決まり 6）。
 */
export function splitTimeOf(
  histories: readonly FeatureHistory[], id: FeatureId, at: TimePoint, calendar: Calendar,
): TimePoint | null {
  if (!hasEndWithChildren(histories)) return at;
  const within = endedWithParentIntervals(existenceIndexOf(histories, calendar), id).find((iv) => insideAny(at, [iv], calendar));
  return within === undefined ? at : within.end;
}

/**
 * 地物 `ids` が、上位領域と一緒に終わる年と戻る年。並べ替えない。自分の記録の境目ではない年に、
 * 現れたり消えたりする。
 */
export function endedWithParentTimes(
  histories: readonly FeatureHistory[], ids: Iterable<FeatureId>, calendar: Calendar,
): readonly TimePoint[] {
  if (!hasEndWithChildren(histories)) return [];
  const index = existenceIndexOf(histories, calendar);
  return [...ids].flatMap((id) =>
    endedWithParentIntervals(index, id).flatMap(({ start, end }) => (end === null ? [start] : [start, end])));
}

/** 編集の前後で変わった、上位領域と一緒に終わったままの区間。 */
export interface EndedWithParentChange {
  readonly featureId: FeatureId;
  /** 新しく終わったままになった区間と、終わったままでなくなった区間。 */
  readonly ended: readonly TimeInterval[];
  readonly returned: readonly TimeInterval[];
}

/** 編集の前後で、{@link endedWithParentIntervals} が変わった地物。 */
export function endedWithParentDiff(
  before: readonly FeatureHistory[], after: readonly FeatureHistory[], calendar: Calendar,
): readonly EndedWithParentChange[] {
  if (before === after || (!hasEndWithChildren(before) && !hasEndWithChildren(after))) return [];
  const [was, now] = [existenceIndexOf(before, calendar), existenceIndexOf(after, calendar)];
  return [...new Set([...was.spansOf.keys(), ...now.spansOf.keys()])].flatMap((featureId) => {
    const [a, b] = [endedWithParentIntervals(was, featureId), endedWithParentIntervals(now, featureId)];
    const ended = subtractIntervals(b, a, calendar);
    const returned = subtractIntervals(a, b, calendar);
    return ended.length + returned.length === 0 ? [] : [{ featureId, ended, returned }];
  });
}

/** 地物 `id` が、下位領域も一緒に終わらせる区間（決まり 6）。終わる年から、自分が戻る年まで。 */
export function endingChildrenIntervals(index: ExistenceIndex, id: FeatureId): readonly TimeInterval[] {
  return endedWithParentOf(index)?.ending.get(id) ?? NO_INTERVALS;
}

/**
 * 中身が同じで続く歴史の錨 `entry` を、1 つ古い `older` とまとめてよいかの判定。印がどの記録にも
 * 無ければ undefined（いつでもまとめてよい）。
 *
 * 上位領域が下位領域ごと終わったままの年に始まる歴史の錨は、その年から戻るという記録である
 * （決まり 6）。まとめると終わったままになる。ほかは、まとめてもどの地物の
 * {@link EndedWithParent} も変わらないので、続けて何本まとめても同じ索引で答えられる。
 */
export function joinableAnchors(
  histories: readonly FeatureHistory[], calendar: Calendar,
): ((older: AnchorEntry, entry: AnchorEntry) => boolean) | undefined {
  if (!hasEndWithChildren(histories)) return undefined;
  return (older, entry) => !entry.anchor.snapshot.features.some((f) => {
    const parentId = parentOf(f);
    return parentId !== undefined && endingChildrenIntervals(existenceIndexOf(histories, calendar), parentId).some(({ start, end }) =>
      compare(start, older.start, calendar) > 0 && compare(start, entry.start, calendar) <= 0 &&
      (end === null || compare(end, entry.start, calendar) > 0));
  });
}

function endedWithParentOf(index: ExistenceIndex): EndedWithParent | undefined {
  if (index.endingWithChildren.size === 0) return undefined;
  let read = endedByIndex.get(index);
  if (read === undefined) endedByIndex.set(index, (read = collectEndedWithParent(index)));
  return read;
}

/** 印のある終わりを古い順に見て、その年に指していた記録を下へたどる。 */
function collectEndedWithParent(index: ExistenceIndex): EndedWithParent {
  const { calendar } = index;
  const recordedOf = (id: FeatureId): readonly TimeInterval[] =>
    mergeIntervals((index.spansOf.get(id) ?? []).map((s) => s.interval), calendar);
  const endings = [...index.endingWithChildren].flatMap((id) =>
    gapsAfter(recordedOf(id)).filter((gap) => (index.spansOf.get(id) ?? []).some((s) =>
      s.endsWithChildren && compare(s.interval.end!, gap.start, calendar) === 0)).map((gap) => ({ id, gap })));
  endings.sort((a, b) => compare(a.gap.start, b.gap.start, calendar));

  const ended = new Map<FeatureId, TimeInterval[]>();
  const ending = new Map<FeatureId, TimeInterval[]>();
  const push = (to: Map<FeatureId, TimeInterval[]>, id: FeatureId, interval: TimeInterval): void => {
    const list = to.get(id);
    if (list === undefined) to.set(id, [interval]);
    else list.push(interval);
  };
  for (const { id: root, gap } of endings) {
    // 自分も上位領域と一緒に先に終わっていれば、この年に終わるのではない。
    if (insideAny(gap.start, ended.get(root) ?? [], calendar)) continue;
    const at = gap.start;
    const seen = new Set<FeatureId>([root]);
    const queue: { readonly id: FeatureId; readonly until: TimePoint | null }[] = [{ id: root, until: gap.end }];
    for (const { id, until } of queue) {
      push(ending, id, { start: at, end: until });
      for (const { childId, span } of index.pointingAt.get(id) ?? []) {
        const { start, end } = span.interval;
        if (seen.has(childId) || compare(start, at, calendar) >= 0 || !isWithin(at, start, end, calendar)) continue;
        seen.add(childId);
        let back = until;
        if (end !== null && !endsBefore(until, end, calendar)) {
          // 自分の記録もここで途切れるなら、次に始まる年まで。続くなら、次の歴史の錨で戻る。
          const own = gapsAfter(recordedOf(childId)).find((g) => compare(g.start, end, calendar) === 0);
          back = own === undefined ? end : own.end;
        }
        push(ended, childId, { start: at, end: back });
        queue.push({ id: childId, until: back });
      }
    }
  }
  return { ended, ending };
}

/** 区間 `intervals` から、`id` が上位領域と一緒に終わったままの区間を除く。 */
function withoutEnded(index: ExistenceIndex, id: FeatureId, intervals: readonly TimeInterval[]): readonly TimeInterval[] {
  const ended = endedWithParentIntervals(index, id);
  return ended.length === 0 ? intervals : subtractIntervals(intervals, ended, index.calendar);
}

/** 地物 `id` の記録が集約地物である区間（古い順・重ならない。存在するかは問わない）。 */
export function aggregateRecordIntervals(index: ExistenceIndex, id: FeatureId): readonly TimeInterval[] {
  const out: TimeInterval[] = [];
  for (const s of index.spansOf.get(id) ?? []) if (s.kind === FEATURE_KIND.Aggregate) out.push(s.interval);
  return mergeIntervals(out, index.calendar);
}

/**
 * 集約地物 `id` が解散している区間（決まり 3 の (c)）。直轄領の記録の始まりは、続く
 * 歴史の錨をつないで見るので、途中で分割しても変わらない。上位領域と一緒に終わったままの年も、
 * 同じように扱う（決まり 6）。
 */
export function dissolvedIntervalsOf(index: ExistenceIndex, id: FeatureId): readonly TimeInterval[] {
  const { calendar } = index;
  const spans = index.spansOf.get(id) ?? [];
  const dissolved = gapsAfter(mergeIntervals(spans.map((s) => s.interval), calendar)).filter(({ start: end }) =>
    spans.some((s) =>
      s.kind === FEATURE_KIND.Aggregate && s.interval.end !== null && compare(s.interval.end, end, calendar) === 0) ||
    directDomainStartsAt(index, id, end));
  const ended = endedWithParentIntervals(index, id);
  if (ended.length === 0) return dissolved;
  return mergeIntervals([...dissolved, ...intersectIntervals(aggregateRecordIntervals(index, id), ended, calendar)], calendar);
}

/** `parentId` を指す直轄領の記録が、`at` ちょうどから始まるか。 */
function directDomainStartsAt(index: ExistenceIndex, parentId: FeatureId, at: TimePoint): boolean {
  const { calendar } = index;
  const own = (index.pointingAt.get(parentId) ?? []).filter(({ span }) => span.directDomainOf === parentId);
  const touches = (childId: FeatureId, on: (iv: TimeInterval) => TimePoint | null): boolean =>
    own.some((o) => {
      const edge = o.childId === childId ? on(o.span.interval) : null;
      return edge !== null && compare(edge, at, calendar) === 0;
    });
  return own.some(({ childId }) => touches(childId, (iv) => iv.start) && !touches(childId, (iv) => iv.end));
}

/** 直轄領の記録の区間を、その年の読み方（決まり 3）ごとに分けたもの。 */
export interface DirectDomainReading {
  /** (a) 直轄領として存在する区間。 */
  readonly attached: readonly TimeInterval[];
  /** (c) 上位領域が解散していて、ふつうの最上位の地物として存在する区間。 */
  readonly released: readonly TimeInterval[];
  /**
   * 記録はあるが存在しない区間（決まり 3 の (b)・(d)）。上位領域と一緒に終わったままの区間は
   * 入れない。
   */
  readonly absent: readonly TimeInterval[];
}

function readDirectDomainSpan(
  index: ExistenceIndex, id: FeatureId, interval: TimeInterval, parentId: FeatureId,
): DirectDomainReading {
  const { calendar } = index;
  const standing = withoutEnded(index, id, [interval]);
  const attached = intersectIntervals(standing, withoutEnded(index, parentId, aggregateRecordIntervals(index, parentId)), calendar);
  const released = intersectIntervals(standing, dissolvedIntervalsOf(index, parentId), calendar);
  return { attached, released, absent: subtractIntervals(standing, [...attached, ...released], calendar) };
}

/**
 * 地物 `id` の、直轄領の印がある記録の読み取り結果。古い順で、重ならない。`parentId` を渡すと、
 * その上位領域を指す記録だけを見る。
 */
export function directDomainReading(index: ExistenceIndex, id: FeatureId, parentId?: FeatureId): DirectDomainReading {
  const attached: TimeInterval[] = [];
  const released: TimeInterval[] = [];
  const absent: TimeInterval[] = [];
  for (const s of index.spansOf.get(id) ?? []) {
    if (s.directDomainOf === undefined || (parentId !== undefined && s.directDomainOf !== parentId)) continue;
    const read = readDirectDomainSpan(index, id, s.interval, s.directDomainOf);
    attached.push(...read.attached);
    released.push(...read.released);
    absent.push(...read.absent);
  }
  const { calendar } = index;
  return {
    attached: mergeIntervals(attached, calendar),
    released: mergeIntervals(released, calendar),
    absent: mergeIntervals(absent, calendar),
  };
}

/** 集約地物の記録以外で存在する区間（決まり 1・3・6。下位領域の存在を参照しない）。 */
function plainExistence(index: ExistenceIndex, id: FeatureId): TimeInterval[] {
  const out: TimeInterval[] = [];
  for (const s of index.spansOf.get(id) ?? []) {
    if (s.kind === FEATURE_KIND.Aggregate) continue;
    if (s.directDomainOf === undefined) {
      out.push(...withoutEnded(index, id, [s.interval]));
      continue;
    }
    const { attached, released } = readDirectDomainSpan(index, id, s.interval, s.directDomainOf);
    out.push(...attached, ...released);
  }
  return out;
}

/** 決まり 2 の 1 段。下位領域の存在から、`id` の存在する区間を出す。 */
function existenceStep(
  index: ExistenceIndex,
  id: FeatureId,
  existenceOf: (childId: FeatureId) => readonly TimeInterval[],
): readonly TimeInterval[] {
  const out = plainExistence(index, id);
  const asAggregate = withoutEnded(index, id, aggregateRecordIntervals(index, id));
  if (asAggregate.length > 0) {
    const counted: TimeInterval[] = [];
    for (const { childId, span } of index.pointingAt.get(id) ?? []) {
      if (span.kind !== FEATURE_KIND.Aggregate) counted.push(...withoutEnded(index, childId, [span.interval]));
      else counted.push(...intersectIntervals([span.interval], existenceOf(childId), index.calendar));
    }
    out.push(...intersectIntervals(asAggregate, mergeIntervals(counted, index.calendar), index.calendar));
  }
  return mergeIntervals(out, index.calendar);
}

export function sameIntervals(a: readonly TimeInterval[], b: readonly TimeInterval[], calendar: Calendar): boolean {
  if (a.length !== b.length) return false;
  const same = (x: TimePoint | null, y: TimePoint | null): boolean =>
    x === null || y === null ? x === y : compare(x, y, calendar) === 0;
  return a.every((iv, i) => same(iv.start, b[i]!.start) && same(iv.end, b[i]!.end));
}

/**
 * すべての集約地物の区間を、変わらなくなるまで繰り返し求める。所属関係が年をまたいで循環する
 * 記録のときに使う。どれも存在しない状態から始める。
 */
function solveAll(index: ExistenceIndex, memo: IntervalMemo): void {
  const ids = [...index.spansOf.keys()].filter((id) => aggregateRecordIntervals(index, id).length > 0);
  const current = new Map<FeatureId, readonly TimeInterval[]>();
  const read = (id: FeatureId): readonly TimeInterval[] =>
    current.get(id) ?? mergeIntervals(plainExistence(index, id), index.calendar);
  for (let changed = true; changed; ) {
    changed = false;
    for (const id of ids) {
      const next = existenceStep(index, id, read);
      if (sameIntervals(next, read(id), index.calendar)) continue;
      current.set(id, next);
      changed = true;
    }
  }
  memo.done.clear();
  for (const id of ids) memo.done.set(id, read(id));
  memo.solvedAll = true;
}

/** 地物 `featureId` が存在する区間（古い順・重ならない・隣り合う区間はつなぐ）。 */
export function existenceIntervals(index: ExistenceIndex, featureId: FeatureId): readonly TimeInterval[] {
  const memo = memoOf(index);
  const known = memo.done.get(featureId);
  if (known !== undefined) return known;
  const source = plainSourcesByIndex.get(index)?.get(featureId);
  if (source !== undefined && endedWithParentIntervals(index, featureId).length === 0) {
    let plain = plainIntervalsBySource.get(source);
    if (plain === undefined) {
      plain = mergeIntervals(source.records.map(({ span }) => span.interval), index.calendar);
      plainIntervalsBySource.set(source, plain);
    }
    memo.done.set(featureId, plain);
    return plain;
  }
  if (memo.solvedAll) {
    // 解いた後に残るのは、集約地物の記録を持たない地物だけ。
    const plain = mergeIntervals(plainExistence(index, featureId), index.calendar);
    memo.done.set(featureId, plain);
    return plain;
  }
  // 集約地物の記録が無ければ、下位領域をたどらない。
  const spans = index.spansOf.get(featureId) ?? [];
  if (!spans.some(s => s.kind === FEATURE_KIND.Aggregate)) {
    const intervals = plainExistence(index, featureId);
    // 全部の区間が同じ境目でつながっていれば、並べ直しは要らない。切れ目や重複があれば、
    // 暦で比べて並べる。
    const first = intervals[0];
    const last = intervals[intervals.length - 1];
    const plain = first !== undefined && last !== undefined &&
      intervals.every((iv,i) => i === 0 || intervals[i-1]!.end === iv.start)
      ? [{start:first.start,end:last.end}]
      : mergeIntervals(intervals, index.calendar);
    memo.done.set(featureId, plain);
    return plain;
  }
  // 下から順に求める。循環を見つけたら、途中の結果を捨てて全部をまとめて求める。たどる順で結果が
  // 変わらないようにするため。
  const visiting = new Set<FeatureId>();
  let cycle = false;
  const visit = (id: FeatureId): readonly TimeInterval[] => {
    const hit = memo.done.get(id);
    if (hit !== undefined) return hit;
    // 途中の結果は捨てるので、これ以上たどらない。たどり続けると、結果を保持しないまま経路の数だけ
    // 計算することになる。
    if (cycle) return [];
    if (visiting.has(id)) {
      cycle = true;
      return [];
    }
    visiting.add(id);
    const result = existenceStep(index, id, visit);
    visiting.delete(id);
    if (!cycle) memo.done.set(id, result);
    return result;
  };
  const result = visit(featureId);
  if (!cycle) return result;
  solveAll(index, memo);
  return existenceIntervals(index, featureId);
}

/**
 * `at` の年に、記録上で `parentId` を上位領域として指している地物。その年に存在しないものも含む。
 * `parentId` がその年に集約地物かは確かめない。
 */
export function recordedChildrenAt(index: ExistenceIndex, parentId: FeatureId, at: TimePoint): readonly FeatureId[] {
  const out = new Set<FeatureId>();
  for (const { childId, span } of index.pointingAt.get(parentId) ?? []) {
    if (!out.has(childId) && isWithin(at, span.interval.start, span.interval.end, index.calendar)) out.add(childId);
  }
  return [...out];
}

/** `intervals` のどこかの年に、記録で `parentId` を上位領域に指している地物。 */
export function recordedChildrenWithin(
  index: ExistenceIndex,
  parentId: FeatureId,
  intervals: readonly TimeInterval[],
): readonly FeatureId[] {
  const out = new Set<FeatureId>();
  for (const { childId, span } of index.pointingAt.get(parentId) ?? []) {
    if (!out.has(childId) && overlapsAny(span.interval.start, span.interval.end, intervals, index.calendar)) out.add(childId);
  }
  return [...out];
}

/** `at` の直前まで、記録で `parentId` を上位領域に指している地物。それより古い年に指すのをやめたものは入らない。 */
export function recordedChildrenUntil(index: ExistenceIndex, parentId: FeatureId, at: TimePoint): readonly FeatureId[] {
  const out = new Set<FeatureId>();
  for (const { childId, span } of index.pointingAt.get(parentId) ?? []) {
    const { start, end } = span.interval;
    if (compare(start, at, index.calendar) < 0 && (end === null || compare(end, at, index.calendar) >= 0)) out.add(childId);
  }
  return [...out];
}

/** その上位領域を指している間のうち、下位領域自身が存在する区間。 */
export function existingChildIntervals(
  index: ExistenceIndex,
  parentId: FeatureId,
): readonly { readonly childId: FeatureId; readonly interval: TimeInterval }[] {
  return (index.pointingAt.get(parentId) ?? []).flatMap(({ childId, span }) =>
    intersectIntervals([span.interval], existenceIntervals(index, childId), index.calendar)
      .map((interval) => ({ childId, interval })),
  );
}

/**
 * 地物 `childId` が、上位領域の下位領域として数えられる区間（決まり 2）。どの上位領域を
 * 指しているかは問わない。
 */
export function countedAsChildIntervals(index: ExistenceIndex, childId: FeatureId): readonly TimeInterval[] {
  const out: TimeInterval[] = [];
  for (const s of index.spansOf.get(childId) ?? []) if (s.kind !== FEATURE_KIND.Aggregate) out.push(...withoutEnded(index, childId, [s.interval]));
  out.push(...intersectIntervals(aggregateRecordIntervals(index, childId), existenceIntervals(index, childId), index.calendar));
  return mergeIntervals(out, index.calendar);
}

/**
 * 記録があるのに存在しない理由。`no-children` は、集約地物に数えられる下位領域が無い（決まり
 * 2）。`parent-not-aggregate` は、直轄領の上位領域が集約地物として記録されていない（決まり 3 の
 * (b)・(d)）。
 */
export type RecordedAbsenceCause = 'no-children' | 'parent-not-aggregate';

/**
 * `at` の年に、地物 `featureId` の記録があるのに存在しない理由。存在する年、記録の無い年、
 * 上位領域と一緒に終わったままの年は null。
 */
export function recordedAbsenceCauseAt(
  index: ExistenceIndex,
  featureId: FeatureId,
  at: TimePoint,
): RecordedAbsenceCause | null {
  const calendar = index.calendar;
  if (insideAny(at, [...existenceIntervals(index, featureId), ...endedWithParentIntervals(index, featureId)], calendar)) return null;
  for (const s of index.spansOf.get(featureId) ?? []) {
    if (!isWithin(at, s.interval.start, s.interval.end, calendar)) continue;
    if (s.kind === FEATURE_KIND.Aggregate) return 'no-children';
    if (s.directDomainOf !== undefined) return 'parent-not-aggregate';
  }
  return null;
}

/** 存在しなくなる区間 1 つと、その後に再び現れる年。 */
export interface LostExistence {
  readonly interval: TimeInterval;
  /** その後に最初に存在する年（再び現れなければ null）。 */
  readonly returnsAt: TimePoint | null;
}

/** 記録の前後での、1 つの地物の存在の差。 */
export interface ExistenceChange {
  readonly featureId: FeatureId;
  /** 前は存在し、後は存在しない区間（古い順）。 */
  readonly lost: readonly LostExistence[];
  /** 前は存在せず、後は存在する区間（古い順）。 */
  readonly gained: readonly TimeInterval[];
  /** 前はどこかの年に存在し、後はどの年にも存在しない。 */
  readonly whole: boolean;
}

/** 記録を `before` から `after` に変えたときの、地物 `ids` の存在の違い。変わった地物だけを返す。 */
export function existenceDiff(
  before: ExistenceIndex,
  after: ExistenceIndex,
  ids: Iterable<FeatureId>,
): readonly ExistenceChange[] {
  const calendar = after.calendar;
  const out: ExistenceChange[] = [];
  for (const id of ids) {
    const was = existenceIntervals(before, id);
    const now = existenceIntervals(after, id);
    const goneIntervals = mergeIntervals(subtractIntervals(was, now, calendar), calendar);
    const gained = mergeIntervals(subtractIntervals(now, was, calendar), calendar);
    if (goneIntervals.length === 0 && gained.length === 0) continue;
    const whole = was.length > 0 && now.length === 0;
    const lost = goneIntervals.map((interval): LostExistence => {
      const end = interval.end;
      const back = end === null ? undefined : now.find((p) => compare(p.start, end, calendar) >= 0);
      return { interval, returnsAt: back?.start ?? null };
    });
    out.push({ featureId: id, lost, gained, whole });
  }
  return out;
}
