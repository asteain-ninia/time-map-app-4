// U31 deletion — 「その時刻に効いている全系列の束」で掃除する（所有者の裁定 2026-09-07「直す」）。
//
// **何が壊れていたか**: U31 の削除は錨を 1 枚ずつ掃除していた（DeletionState は全系列の錨を
// 平らに並べたもの）。記録の置き場を直して（司令塔の決定 (1)）子が自分の系列を持つように
// なると、集約地物の錨の中には子が 1 件も居ない。錨 1 枚だけを見ると「下位領域を全部失った
// 集約地物」に見えるので、**何を消しても**その集約地物が連鎖剪定されていた。実際に起きた
// のは「集約地物 P を消す → P から外へ移した子の行き先の集約地物 Q まで消え、子の上位領域が
// 『なし』になる」である（連邦化で作った集約地物でも同じ）。
//
// **直し方**: 錨ごとに、その錨の始まる時刻に **全系列で効いている錨の地物**を束ねた「束」へ
// 載せる（DeletionState.bundling）。掃除と連鎖剪定は束の上で判定し、書き戻すのは
// その錨自身の地物だけ。こうすると Q の錨の束には Q を親とする子が居るので Q は残り、
// 子を本当に全部失った集約地物だけが消える（教訓 5.6: 結果状態で判定する、の判定範囲を
// 「錨 1 枚」から「その時刻の世界」へ正した）。
//
// 教訓 5.21「削除は参照掃除と連鎖剪定まで行う。片方向・単一時点だけの掃除は dangling 参照を
// 残す」の適用: 自分の系列を持つ子が消える親を指していても、子の錨には親が居ないので
// 以前は掃除されなかった（保存前検査が「消えた親を指す parentId」で保存を止める形）。
// 束の上で掃除するので、子の parentId も同じ操作で外れる。
//
// 純粋: 入力を変更せず新しい histories を返す。

import { createAnchor, createAnchorSnapshot, type Anchor } from '../anchor';
import { createSeriesResolver, effectiveEnd, resolveAt, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { cutDormantDirectDomainRecords } from '../affiliation/direct-domain-records';
import { childrenToResyncAfterCut, planVanishEmptiedParents, recordWindowAt } from '../affiliation/emptied-parents';
import { syncAggregateChildIds } from '../affiliation/interval-edit';
import { cutSeries, mergeIntervals, type TimeInterval } from '../affiliation/series-intervals';
import { scrubReferencesToVanished } from '../affiliation/vanished-references';
import { cutEmptiedParents, syncChildIdsPartly } from '../editing/parent-settle';
import { FEATURE_KIND, pruneVertexStore, type Feature } from '../feature';
import { stringTupleKey, type DomainId, type FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { existingFeatures, existingSlice, firstOwnerHistories, isDissolvedAt, sliceVertexStore, type SliceEntry } from '../hierarchy/existence';
import type { Calendar } from '../time/calendar';
import { compare, normalize } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import type { VertexStore } from '../vertex';

import { createDeleteFeatureCommand, isNoOpDeletion } from './command';
import {
  createDeletionState,
  type DeletionBundle,
  type DeletionBundleSlot,
  type DeletionState,
} from './state';

/** 平らにした錨 1 枚が、どの系列のどの錨から来たか。 */
export interface HistoryAnchorOrigin {
  readonly historyIndex: number;
  readonly entryIndex: number;
}

/** 系列の並びから組んだ削除の見方（束つき）と、錨ごとの出どころ。 */
export interface BundledDeletionState {
  readonly state: DeletionState;
  readonly origins: readonly HistoryAnchorOrigin[];
}

function timeKey(t: TimePoint): string {
  return JSON.stringify(t);
}

/**
 * 系列の並びから、錨を「その時刻の全系列の束」に載せた削除の見方を組む（純粋）。
 *
 * 束は **相異なる開始時刻ごとに 1 つ**: その時刻に効いている各系列の錨の地物を系列の順に
 * 連結し、頂点も同じ順に重ねる（後の系列が勝つ ―― 画面の束ね方と同じ。頂点の表は判定が
 * 読むときに組む）。錨 (h, e) は、e が自分の開始時刻に系列 h で効いている錨なら、その時刻の
 * 束の「h の範囲」に載る。
 * 同じ時刻に始まる錨は同じ束を共有するので、掃除も判定も束ごとに 1 回で済む
 * （錨ごとに束を作ると、実データ 689 系列で数十秒かかった）。
 *
 * 錨は区間 [start, end) に効くが、束は **始まりの時刻**で組む。錨 1 枚は丸ごと書き換えるか
 * 残すかしか選べないので、書き戻しはその錨が始まる時点の世界の掃除の結果で行う。ただし
 * **集約地物の連鎖剪定だけは区間の途中も見る**（増分 7 の手直し 2 回目 / 反証 #3・GPT #3）:
 * 区間の途中にある全系列の境目の時刻ごとの束を `interior` で引けるようにし、区間のどこかで
 * 子が居る集約地物は剪定しない（`sweep-state.ts`）。途中の束は必要になったときだけ組む。
 * 自分の開始時刻に効いていない錨（同じ開始の錨が 2 つある壊れた系列など）は束に載せず、
 * 錨 1 枚で掃除する。
 */
export function deletionStateFromHistories(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
): BundledDeletionState {
  interface Bundle {
    readonly index: number;
    readonly row: readonly (AnchorEntry | undefined)[];
    /** 系列ごとの、束の地物列の中の範囲（効いていない系列は undefined）。 */
    readonly ranges: readonly ({ readonly from: number; readonly to: number } | undefined)[];
  }
  // 系列ごとに、錨の始まりを 1 度だけ正規化した引き方（`resolveAt` と同じ規則。B177）。
  // 束は相異なる始まりの時刻ごとに全部の系列を引くので、引くたびに正規化し直すと重い。
  // 同じ持ち主の系列が 2 本ある記録は、修復で先の 1 本だけが残る。判定の世界
  // （束の地物・頂点・区間の途中）は先の系列だけにし、書き戻しの記録・錨・範囲は
  // 全系列のまま残す（B361。2 本目の掃除も届かせるため）。
  const firstSeries = new Set(firstOwnerHistories(histories));
  const seenFirst = new Set<FeatureHistory>();
  const isFirst = histories.map((h) => {
    if (!firstSeries.has(h) || seenFirst.has(h)) return false;
    seenFirst.add(h);
    return true;
  });
  const resolvers = histories.map((h) => createSeriesResolver(h.series, calendar));
  const rowAt = (t: TimePoint): (AnchorEntry | undefined)[] => {
    const at = normalize(t, calendar);
    return resolvers.map((resolve) => {
      const r = resolve(at);
      return r.kind === 'present' ? r.entry : undefined;
    });
  };
  const bundleByTime = new Map<string, Bundle>();
  const bundles: DeletionBundle[] = [];
  const sliceOf = (row: readonly (AnchorEntry | undefined)[], features: readonly Feature[], t: TimePoint) => {
    const entries: SliceEntry[] = [];
    row.forEach((entry, i) => {
      if (entry === undefined || !isFirst[i]) return;
      const snap = entry.anchor.snapshot;
      entries.push({ ownerId: histories[i]!.featureId, features: snap.features, vertices: snap.vertices });
    });
    return existingSlice({ entries, features, isDissolved: isDissolvedAt(histories, t, calendar) });
  };
  /** その時刻に効いている全系列の錨の地物を系列の順に連結したもの（区間の途中の束）。 */
  const interiorByTime = new Map<string, readonly Feature[]>();
  const featuresAt = (t: TimePoint): readonly Feature[] => {
    const key = timeKey(t);
    const known = bundleByTime.get(key);
    if (known !== undefined) return bundles[known.index]!.features;
    const cached = interiorByTime.get(key);
    if (cached !== undefined) return cached;
    const features: Feature[] = [];
    const row = rowAt(t);
    row.forEach((entry, i) => {
      if (entry !== undefined && isFirst[i]) features.push(...entry.anchor.snapshot.features);
    });
    const existing = existingFeatures(features, isDissolvedAt(histories, t, calendar));
    interiorByTime.set(key, existing);
    return existing;
  };
  const bundleAt = (t: TimePoint): Bundle => {
    const key = timeKey(t);
    const cached = bundleByTime.get(key);
    if (cached !== undefined) return cached;
    const row = rowAt(t);
    const features: Feature[] = [];
    const firstFeatures: Feature[] = [];
    const ranges = row.map((entry, i) => {
      if (entry === undefined) return undefined;
      const from = features.length;
      features.push(...entry.anchor.snapshot.features);
      if (isFirst[i]) firstFeatures.push(...entry.anchor.snapshot.features);
      return { from, to: features.length };
    });
    const slice = sliceOf(row, firstFeatures, t);
    // 頂点の表は判定の形の検査だけが読むので、存在する地物の錨から読むときに組む。
    let store: VertexStore | null = null;
    const vertices = (): VertexStore => store ??= sliceVertexStore(slice);
    const bundle: Bundle = { index: bundles.length, row, ranges };
    bundles.push({ features: slice.features, vertices, ...(slice.features === features ? {} : { recorded: features }) });
    bundleByTime.set(key, bundle);
    return bundle;
  };

  const anchors: Anchor[] = [];
  const slots: (DeletionBundleSlot | undefined)[] = [];
  const origins: HistoryAnchorOrigin[] = [];
  /** 錨ごとの区間 [始まり, 実際の終わり)（`interior` が途中の境目を探すのに使う）。 */
  const spans: { readonly start: TimePoint; readonly end: TimePoint | null }[] = [];
  histories.forEach((history, historyIndex) => {
    const entries = history.series.entries;
    entries.forEach((entry, entryIndex) => {
      const bundle = bundleAt(entry.start);
      const range = bundle.ranges[historyIndex];
      const onBundle = bundle.row[historyIndex] === entry && range !== undefined;
      anchors.push(entry.anchor);
      slots.push(onBundle ? { bundle: bundle.index, from: range.from, to: range.to } : undefined);
      origins.push({ historyIndex, entryIndex });
      spans.push({ start: entry.start, end: effectiveEnd(entries, entryIndex, calendar) });
    });
  });

  // 全系列の境目の時刻（始まりと終わり）を昇順に 1 度だけ並べる（必要になってから）。
  let boundaries: readonly TimePoint[] | null = null;
  const allBoundaries = (): readonly TimePoint[] => {
    if (boundaries !== null) return boundaries;
    const byKey = new Map<string, TimePoint>();
    for (const h of histories) {
      for (const e of h.series.entries) {
        byKey.set(timeKey(e.start), e.start);
        if (e.end !== null) byKey.set(timeKey(e.end), e.end);
      }
    }
    boundaries = [...byKey.values()].sort((a, b) => compare(a, b, calendar));
    return boundaries;
  };
  const interiorMemo = new Map<number, readonly (readonly Feature[])[]>();
  const interior = (anchorIndex: number): readonly (readonly Feature[])[] => {
    const hit = interiorMemo.get(anchorIndex);
    if (hit !== undefined) return hit;
    const span = spans[anchorIndex];
    if (span === undefined) return [];
    const out: (readonly Feature[])[] = [];
    for (const t of allBoundaries()) {
      if (compare(t, span.start, calendar) <= 0) continue;
      if (span.end !== null && compare(t, span.end, calendar) >= 0) break;
      out.push(featuresAt(t));
    }
    interiorMemo.set(anchorIndex, out);
    return out;
  };
  return { state: createDeletionState(anchors, { bundles, slots, interior }), origins };
}

/** {@link deleteFeatureFromHistories} の結果: 消した後の系列と、地物の生死。 */
export interface HistoryDeletionOutcome {
  readonly histories: readonly FeatureHistory[];
  /** 全部の年から居なくなった系列の持ち主（対象＋連鎖で消えた集約地物）。 */
  readonly deleted: ReadonlySet<DomainId>;
  /** 消した後も系列を持って生き残った地物。 */
  readonly survived: ReadonlySet<DomainId>;
}

/**
 * 系列ごとに、`targetId` の削除の掃除が **結果を変えうるか**（純粋。`histories` と同じ並び）。
 *
 * 掃除（`sweep.ts`）が地物を消す・書き換えるのは、対象そのもの・`parentId` を持つ地物・
 * 集約地物だけで、判定に読むのも同じ顔ぶれである。そこで、全部の錨を通して次のどれかに当たる
 * **id** を集め、その id の地物を 1 件でも錨に持つ系列を「関わる」とする。
 *   - 対象
 *   - 集約地物（子を削除すると連鎖で消えうる）
 *   - `parentId` を持つ地物
 * id で集めるので、同じ id の写しが複数の系列にあれば全部が関わる側に入る（判定の世界は
 * 同じ持ち主の先の系列だけだが、2 本目の掃除も届かせるため保守的に全部入れる。B361）。
 *
 * 関わらない系列の地物は、どの錨でも親を持たない点・線・面である。消えも書き換わりもせず、
 * 束に居ても居なくても関わる側の掃除の結果を変えない（面が親として指されていても、掃除が
 * 読むのは子の側の `parentId` と、集約地物の子の有無だけ）。`bundle.narrowing.test.ts` が
 * 全系列を載せた結果と比べる。
 *
 * 「対象を指す系列だけ」までは絞れない。対象の上位領域とそのまた上位領域が、連鎖で消えうる。
 */
export function seriesInvolvedInDeletion(
  histories: readonly FeatureHistory[],
  targetId: FeatureId,
): readonly boolean[] {
  const ids = new Set<FeatureId>([targetId]);
  for (const h of histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) {
        if (f.kind === FEATURE_KIND.Aggregate || f.parentId !== undefined) ids.add(f.id);
      }
    }
  }
  return histories.map((h) =>
    h.series.entries.some((e) => e.anchor.snapshot.features.some((f) => ids.has(f.id))),
  );
}

/**
 * 掃除が触らない錨（関わらない系列の錨）。地物はそのままで、頂点の体だけを、地物が引くものに
 * する（B40。`command.ts` の `planDeletion` が全部の錨にしているのと同じ `pruneVertexStore`）。
 * 落とす頂点が無く並びも同じなら、元の錨をそのまま返す。
 */
function entryWithPrunedVertices(entry: AnchorEntry): AnchorEntry {
  const { features, vertices } = entry.anchor.snapshot;
  const pruned = pruneVertexStore(vertices, features);
  if (pruned.byId.size === vertices.byId.size) {
    const kept = pruned.byId.keys();
    let same = true;
    for (const id of vertices.byId.keys()) {
      if (kept.next().value !== id) {
        same = false;
        break;
      }
    }
    if (same) return entry;
  }
  return {
    anchor: createAnchor(entry.anchor.id, createAnchorSnapshot(features, pruned)),
    start: entry.start,
    end: entry.end,
  };
}

/**
 * 掃除で中身が無くなった錨（掃除の前は地物が載っていた錨）を、その錨の区間だけ持ち主を居なくする形に直す
 * （バグ狩り hunt7a の F8。B270）。下位領域を全て失った集約地物が一部の年からだけ消えると、掃除はその年の錨から
 * 集約地物を外すだけなので、中身の無い錨が残っていた。所属変更・合体（結合）・形を無くすで下位領域を全て失う
 * 上位領域は、区間を切って前の錨に終わりを打つ（`editing/parent-settle.ts` の `cutEmptiedParents`）ので、同じ
 * {@link cutSeries} を通して同じ形にする。中身の無い錨は、右の欄の歴史の錨の一覧に中身の無い年として出て、
 * 存続期間の編集が居る年として数えていた。掃除の前から中身の無かった錨（形を無くした年の錨）は触らない。純粋。
 */
function withoutEmptiedAnchors(
  before: readonly AnchorEntry[],
  swept: readonly AnchorEntry[],
  ownerId: FeatureId,
  calendar: Calendar,
): AnchorSeries {
  const cuts: TimeInterval[] = [];
  swept.forEach((entry, i) => {
    if (entry.anchor.snapshot.features.length > 0) return;
    if ((before[i]?.anchor.snapshot.features.length ?? 0) === 0) return;
    cuts.push({ start: entry.start, end: effectiveEnd(swept, i, calendar) });
  });
  return cutSeries({ entries: swept }, ownerId, cuts, calendar);
}

/**
 * 削除の前の系列 `histories` から `targetId` を消した系列を組む（純粋）。対象がどこにも
 * 居なければ `null`。`involved`（`histories` と同じ並び）が真の系列だけを束に載せて掃除し、
 * 偽の系列は頂点の剪定だけをする。`involved` が {@link seriesInvolvedInDeletion} の答えを
 * 含んでいれば、全部を真にしたときと同じ結果になる。
 */
export function sweepTargetFromHistories(
  histories: readonly FeatureHistory[],
  involved: readonly boolean[],
  targetId: FeatureId,
  calendar: Calendar,
): readonly FeatureHistory[] | null {
  const onBundle: FeatureHistory[] = [];
  /** 束に載せた系列の番号 → `histories` の中の番号。 */
  const preparedIndexOf: number[] = [];
  histories.forEach((history, index) => {
    if (involved[index] !== true) return;
    onBundle.push(history);
    preparedIndexOf.push(index);
  });

  const { state: before, origins } = deletionStateFromHistories(onBundle, calendar);
  if (isNoOpDeletion(before, targetId)) return null;

  const outcome = createDeleteFeatureCommand(before, targetId).execute(before);
  const afterAnchors = outcome.state.anchors;

  const rebuiltEntries = new Map<number, AnchorEntry[]>();
  onBundle.forEach((h, i) => {
    const at = preparedIndexOf[i];
    if (at !== undefined) rebuiltEntries.set(at, h.series.entries.map((e) => e));
  });
  afterAnchors.forEach((anchor, flatIndex) => {
    const origin = origins[flatIndex];
    if (origin === undefined) return;
    const at = preparedIndexOf[origin.historyIndex];
    const slot = at === undefined ? undefined : rebuiltEntries.get(at);
    const entry = slot?.[origin.entryIndex];
    if (slot === undefined || entry === undefined) return;
    slot[origin.entryIndex] = { anchor, start: entry.start, end: entry.end };
  });

  const out: FeatureHistory[] = [];
  histories.forEach((history, index) => {
    const swept = rebuiltEntries.get(index);
    if (swept !== undefined) {
      if (swept.every((e) => e.anchor.snapshot.features.length === 0)) return;
      out.push({
        featureId: history.featureId,
        series: withoutEmptiedAnchors(history.series.entries, swept, history.featureId, calendar),
      });
      return;
    }
    const source = history.series.entries;
    if (source.every((e) => e.anchor.snapshot.features.length === 0)) return;
    const entries = source.map(entryWithPrunedVertices);
    out.push(
      entries.every((e, i) => e === source[i])
        ? history
        : { featureId: history.featureId, series: { entries } },
    );
  });
  return out;
}

/** 掃除で一部の年の記録から外れた集約地物の、外れた記録 1 つ分。 */
interface PartlyVanished {
  readonly featureId: FeatureId;
  /** 外れた記録で指していた上位領域。 */
  readonly parentId: FeatureId;
  /** 外れた記録の始まり。 */
  readonly at: TimePoint;
}

/**
 * 掃除の前の系列 `before` の記録のうち、掃除の後の系列 `after` で集約地物が外れた記録（純粋）。ほかの年の記録に
 * 残る集約地物だけを数える（どの年からも消えた集約地物は、掃除がどの年の束でも参照を外す）。対象自身と、上位領域を
 * 指していない集約地物は数えない。記録は持ち主と錨の id で突き合わせる（掃除は錨を元の位置へ同じ id で書き戻し、
 * 中身の無くなった錨は落とす）。
 */
function partlyVanished(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  targetId: FeatureId,
): readonly PartlyVanished[] {
  const keyOf = (owner: FeatureId, anchorId: string): string => stringTupleKey([String(owner), anchorId]);
  // 上位領域を指す集約地物の錨だけ比べる。候補の無い世界では、掃除後の全錨の索引は要らない（B177）。
  const candidates: (PartlyVanished & { readonly key: string })[] = [];
  const keys = new Set<string>();
  const candidateIds = new Set<FeatureId>();
  for (const h of before) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) {
        if (f.kind !== FEATURE_KIND.Aggregate || f.id === targetId || f.parentId === undefined) continue;
        const key = keyOf(h.featureId, String(e.anchor.id));
        candidates.push({ featureId: f.id, parentId: f.parentId, at: e.start, key });
        keys.add(key);
        candidateIds.add(f.id);
      }
    }
  }
  if (candidates.length === 0) return [];
  const kept = new Map<string, ReadonlySet<FeatureId>>();
  const present = new Set<FeatureId>();
  for (const h of after) {
    for (const e of h.series.entries) {
      const key = keyOf(h.featureId, String(e.anchor.id));
      const here = keys.has(key) ? new Set<FeatureId>() : undefined;
      for (const f of e.anchor.snapshot.features) {
        if (!candidateIds.has(f.id)) continue;
        present.add(f.id);
        here?.add(f.id);
      }
      // 同じ鍵が続く場合に、後の錨が空でも前の記録を上書きする点は同じ。
      if (here !== undefined) kept.set(key, here);
    }
  }
  const out: PartlyVanished[] = [];
  for (const { key, featureId, parentId, at } of candidates) {
    if (present.has(featureId) && kept.get(key)?.has(featureId) !== true) out.push({ featureId, parentId, at });
  }
  return out;
}

/** `at` に効いている記録で、集約地物 `parentId` の下位領域の一覧に `childId` が載っているか。 */
function listsChildAt(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  childId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): boolean {
  return histories.some((h) => {
    const r = resolveAt(h.series, at, calendar);
    return (
      r.kind === 'present' &&
      r.entry.anchor.snapshot.features.some(
        (f) => f.id === parentId && f.kind === FEATURE_KIND.Aggregate && f.childIds.includes(childId),
      )
    );
  });
}

/** 親子組ごとに、掃除で新しく一覧が食い違った区間だけを取り出す。前からの食い違いは残す。 */
function newlyMismatchedIntervals(
  before: ReadonlyMap<FeatureId, FeatureHistory>,
  after: ReadonlyMap<FeatureId, FeatureHistory>,
  parentId: FeatureId,
  childId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const oldParent = before.get(parentId);
  const oldChild = before.get(childId);
  const newParent = after.get(parentId);
  const newChild = after.get(childId);
  if (newParent === undefined) return [];
  const boundaries: TimePoint[] = [];
  for (const h of [oldParent, oldChild, newParent, newChild]) {
    for (const e of h?.series.entries ?? []) {
      boundaries.push(e.start);
      if (e.end !== null) boundaries.push(e.end);
    }
  }
  boundaries.sort((a, b) => compare(a, b, calendar));
  const times = boundaries.filter((t, i) => i === 0 || compare(boundaries[i - 1]!, t, calendar) !== 0);
  const recordAt = (h: FeatureHistory | undefined, id: FeatureId, t: TimePoint): Feature | undefined => {
    if (h === undefined) return undefined;
    const r = resolveAt(h.series, t, calendar);
    return r.kind === 'present' ? r.entry.anchor.snapshot.features.find((f) => f.id === id) : undefined;
  };
  const mismatches = (p: FeatureHistory | undefined, c: FeatureHistory | undefined, t: TimePoint): boolean => {
    const parent = recordAt(p, parentId, t);
    if (parent?.kind !== FEATURE_KIND.Aggregate) return false;
    return parent.childIds.includes(childId) !== (recordAt(c, childId, t)?.parentId === parentId);
  };
  return mergeIntervals(times.flatMap((start, i) =>
    !mismatches(oldParent, oldChild, start) && mismatches(newParent, newChild, start)
      ? [{ start, end: times[i + 1] ?? null }]
      : [],
  ), calendar);
}

/**
 * 掃除で記録の変わった集約地物の上位領域の一覧も、記録に書かれた所属に揃える（B360）。
 * 途中の年に下位領域が居ない集約地物の錨は残ることがある。錨の始まりの束では居ない扱いに
 * なって上位領域の一覧から外れても、記録同士の所属は揃える（B239・B258）。区間を落とさない。
 * 書き換えた集約地物から上位領域をたどり、関係のない子の一覧を揃えない。
 */
function syncChangedAggregateParents(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  vanished: readonly PartlyVanished[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  const oldByOwner = new Map(firstOwnerHistories(before).map((h) => [h.featureId, h]));
  const newByOwner = new Map(firstOwnerHistories(after).map((h) => [h.featureId, h]));
  const changed = new Set(vanished.map((v) => v.featureId));
  const parents = new Map<FeatureId, Set<FeatureId>>();
  for (const h of newByOwner.values()) {
    const old = oldByOwner.get(h.featureId);
    let oldEntries: Map<AnchorEntry['anchor']['id'], AnchorEntry> | undefined;
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) {
        if (f.kind !== FEATURE_KIND.Aggregate) continue;
        if (f.parentId !== undefined) {
          const ids = parents.get(f.id) ?? new Set<FeatureId>();
          ids.add(f.parentId);
          parents.set(f.id, ids);
        }
        if (old === h) continue;
        oldEntries ??= new Map(old?.series.entries.map((entry) => [entry.anchor.id, entry]));
        const previous = oldEntries.get(e.anchor.id);
        const was = previous?.anchor.snapshot.features.find((v) => v.id === f.id);
        if (
          was?.kind !== FEATURE_KIND.Aggregate ||
          was.parentId !== f.parentId ||
          was.childIds.length !== f.childIds.length ||
          was.childIds.some((id, i) => id !== f.childIds[i])
        ) {
          changed.add(f.id);
        }
      }
    }
  }

  // 中間の集約地物の一覧が既に揃っていても、その年に存在するかは子によって変わる。
  // そのまた上の一覧が掃除で外れていることがあるので、記録にある上位領域を順にたどる。
  // 一覧を揃えても所属（親の id）は変わらず、循環のある壊れた記録でも処理は終わる。
  const only = new Map<FeatureId, Map<FeatureId, readonly TimeInterval[]>>();
  const seen = new Set<FeatureId>();
  const pending = [...changed];
  for (let i = 0; i < pending.length; i += 1) {
    const child = pending[i]!;
    if (seen.has(child)) continue;
    seen.add(child);
    for (const parent of parents.get(child) ?? []) {
      const intervals = newlyMismatchedIntervals(oldByOwner, newByOwner, parent, child, calendar);
      if (intervals.length > 0) {
        const children = only.get(parent) ?? new Map<FeatureId, readonly TimeInterval[]>();
        children.set(child, intervals);
        only.set(parent, children);
      }
      pending.push(parent);
    }
  }
  return syncAggregateChildIds(after, only.keys(), calendar, only);
}

/**
 * `at` の年の記録から外れた集約地物 `vanishedId` の、上位領域の後始末（バグ狩り hunt7a の F4。B285）。
 *
 * 1. 下位領域を全て失う上位領域は、下位領域が居ない間だけ居なくする（計画は `planVanishEmptiedParents` を掃除の前の
 *    記録 `before` に当てる。切り方は合体（結合）・重なりの解決と同じ `cutEmptiedParents`）。
 * 2. 元の上位領域 `parentId` の下位領域の一覧から、居なくなった区間（`at` に効いていた記録の間）だけ外す。1 で切った
 *    上位領域を載せていた上位領域も、切った区間だけ揃える。ほかの子・ほかの年の一覧は書かれたまま残す。
 *
 * 掃除は連鎖で消える集約地物を記録から外すので、その上位領域もここで切る。形を無くす確定・所属変更は上位領域の記録を
 * 切らない（`editing/parent-settle.ts` の `settleParentsAfterVanish`）。削除を同じ形にするのは、歴史の錨ごとの連鎖の
 * 剪定を外す段（問 2 の段 Q2-10）。純粋。
 */
function cutParentsAfterSweep(
  before: readonly FeatureHistory[],
  histories: readonly FeatureHistory[],
  vanishedId: FeatureId,
  parentId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const window = recordWindowAt(before, vanishedId, at, calendar);
  if (window === undefined) return histories;
  const plans = planVanishEmptiedParents(before, vanishedId, at, calendar);
  const out = cutEmptiedParents(histories, plans, at, calendar);

  const only = new Map<FeatureId, Map<FeatureId, readonly TimeInterval[] | null>>();
  const syncChild = (aggId: FeatureId, childId: FeatureId, within: readonly TimeInterval[] | null): void => {
    const children = only.get(aggId) ?? new Map<FeatureId, readonly TimeInterval[] | null>();
    children.set(childId, within);
    only.set(aggId, children);
  };
  for (const [aggId, children] of childrenToResyncAfterCut(before, plans, calendar)) {
    for (const childId of children) syncChild(aggId, childId, null);
  }
  syncChild(parentId, vanishedId, [window]);
  return syncChildIdsPartly(out, [], only, calendar);
}

/**
 * 掃除の後の系列 `swept` で、一部の年の記録からだけ外れた集約地物（{@link partlyVanished}）の上位領域を、
 * {@link cutParentsAfterSweep} で後始末する（バグ狩り hunt7a の F4。B285）。掃除の書き戻しは
 * 錨の始まりの時刻の束で決まるので、上位領域の記録がその年をまたいでいると、外れた集約地物が上位領域の下位領域の
 * 一覧に残り、下位領域がそれだけなら下位領域の無い上位領域が残っていた。逆に、外れた年から始まる上位領域の記録が、集約地物の
 * 残る後の年も覆っていると、その年の一覧からも外れていたので、外れた集約地物の分だけを年ごとの所属に揃える（ほかの
 * 下位領域は書かれたまま）。`prepared` は掃除の前の系列。純粋。
 */
export function settlePartlyVanished(
  prepared: readonly FeatureHistory[],
  swept: readonly FeatureHistory[],
  targetId: FeatureId,
  calendar: Calendar,
): readonly FeatureHistory[] {
  let out = swept;
  const listed = new Map<FeatureId, Map<FeatureId, null>>();
  const vanished = partlyVanished(prepared, swept, targetId);
  for (const { featureId, parentId, at } of vanished) {
    const children = listed.get(parentId) ?? new Map<FeatureId, null>();
    listed.set(parentId, children.set(featureId, null));
    // 上位領域の記録が同じ年に始まっていれば、掃除が同じ束で一覧から外し、下位領域を全て失う上位領域も剪定して
    // いる。一覧に残っているときだけ後始末する。
    if (!listsChildAt(out, parentId, featureId, at, calendar)) continue;
    out = cutParentsAfterSweep(prepared, out, featureId, parentId, at, calendar);
  }
  return syncChangedAggregateParents(prepared, syncAggregateChildIds(out, listed.keys(), calendar, listed), vanished, calendar);
}

/**
 * `targetId` を全部の年から消した後の系列を組む（純粋）。対象がどこにも居なければ `null`
 * （取り消しの段を積まない ―― 教訓 5.24）。
 *
 * 1. 子・孫の記録はそれぞれ自分の歴史の錨にある（記録の置き場は 1 通り。B58。開くときに揃い、どの確定もほかの
 *    地物の歴史の錨へ書かない）ので、対象の歴史を落としても一緒には消えない（直す前は、対象の錨の中の州が丸ごと
 *    消えた。60 州）。
 * 2. 削除の掃除が結果を変えうる系列（{@link seriesInvolvedInDeletion}）の錨を、その開始時刻の
 *    束に載せて平らにし、U31 の削除（掃除＋連鎖剪定）を 1 回だけ走らせる。関わらない系列は
 *    束に載せない（B177。5,000 件 × 錨 10 本で、始まりの年ごとに全系列を束ねるのが確定の
 *    いちばん重い所だった）。
 * 3. 掃除した錨を元の系列・元の位置へ書き戻す（開始・終了は変えない）。全部の錨が空に
 *    なった系列は落とす（持ち主の居ない空の系列を残さない）。掃除で中身が無くなった錨は、
 *    前の錨に終わりを打つ形にする（{@link withoutEmptiedAnchors}）。
 * 4. 一部の年の記録からだけ外れた集約地物の上位領域を後始末する
 *    （{@link settlePartlyVanished}。下位領域の一覧を揃え、下位領域を全て失う上位領域はその間だけ
 *    居なくする）。
 *
 * 影響の一覧と判定（`describeDeletionImpact`・`judgeDeletion`）は、絞らない
 * {@link deletionStateFromHistories} を使う。判定は掃除の後のその時刻の世界の全部を階層の
 * 検査に掛けるので、関わらない系列を外すと検査する範囲が変わる。
 */
export function deleteFeatureFromHistories(
  histories: readonly FeatureHistory[],
  targetId: FeatureId,
  calendar: Calendar,
): HistoryDeletionOutcome | null {
  // 対象の直轄領はふつうの面として残る（B349）。対象が集約地物でない年の直轄領は存在しなかったので、記録も残さない。
  const live = cutDormantDirectDomainRecords(histories, histories, targetId, calendar);
  const swept = sweepTargetFromHistories(live, seriesInvolvedInDeletion(live, targetId), targetId, calendar);
  if (swept === null) return null;
  // 掃除が上位領域の存在しない年まで参照を外すのは削除の対象だけで、連鎖で消える集約地物は、その集約地物が居る
  // 時刻の束の中でしか外れない。その集約地物が存在しない年の記録がそれを指して残ると、どの年にも存在しない上位
  // 領域を指す壊れた所属になる（B191）ので、最後に確定の側と同じ 1 本で外す。
  const out = scrubReferencesToVanished(live, settlePartlyVanished(live, swept, targetId, calendar), calendar);

  // 母集合は削除の前の系列の持ち主。
  const baselineIds = new Set<FeatureId>(histories.map((h) => h.featureId));
  const finalIds = new Set<FeatureId>(out.map((h) => h.featureId));
  const deleted = new Set<DomainId>();
  const survived = new Set<DomainId>();
  for (const id of baselineIds) {
    if (finalIds.has(id)) survived.add(id);
    else deleted.add(id);
  }
  return { histories: out, deleted, survived };
}
