// 所属変更を、移す地物の **後の年の記録** へ引き継ぐ（B160。2026-11-08 の 2 回目のバグ狩り 1-1）。
//
// **何が壊れていたか。** 所属変更の確定は、移す地物と元・行き先の上位領域を確定の年の記録だけで
// 書き換えていた（`applyPastEdit`）。移す地物の書き換えはその地物の **次の記録** の手前までしか
// 効かないので、次の記録の年から元の上位領域の下へ戻っていた。実データでは
// 「この国は 3400 年に滅びる」と先に決めてから、その前の年の割譲・自治化を足していく、ごく普通の
// 順で起きる（3400 年の「終わったことにする」で、州は 3400 年から最上位の記録を持つ）。
//
// **規則**（素性の欄の引き継ぎ `editing/carry-forward.ts`・教訓 §5.55 と同じ考え方。所有者の裁定
// 「保存は必ずいま見ている年に効く」から導いた。実装係の判断で、裁定で覆せる）:
//
// > 移す地物の、確定の年より後ろの記録を順に見て、所属が **移す前の所属のまま** なら新しい所属へ
// > 書き換え、**所属が本当に変わっている記録で止める**。
//
// 「移す前の所属のまま」には 1 つだけ例外を足す: **移す前の上位領域がその年に居ないので最上位に
// なっている記録**（B191 段階 4 以前の旧記録で「○年に終わったことにする」が所属を外した形 B139、
// 所属変更・結ぶで親の居ない年に所属を外す B135、読み込みの修復の結果）は、利用者が選んだ独立では
// なく、元の上位領域が無くなったことの帳簿なので、続きとみなして引き継ぐ。元の上位領域が居るのに
// 最上位になっている記録は、利用者が独立させた記録なので止める。
//
// 利用者が選んだ独立かどうかは、まず **「利用者が所属変更で最上位にした」印**（`topLevelByUser`。
// B184 / 所有者の答え 2026-11-08）で見る: 印のある記録のうち、対象が載っている直前の記録に印が無く
// その記録に印が付いたものは、元の上位領域が居ない年でも利用者の独立なので止める（元の記録に印が
// あっても、印の無い最上位を挟んで印が再び付いた記録は、利用者が最上位を選び直した記録である。B389）。印が続く記録は、
// 改名などで写した記録として引き継ぐ。印の無い最上位の記録は、上の「元の上位領域が居るか」で見分ける（実データの生成器が
// 書いた独立の記録には印が無いので、この見分けが要る）。印を書くのは
// 所属変更の「最上位へ」の確定（`affiliation/proposal.ts`）と、ここの引き継ぎ（{@link applyParentCarry}
// の行き先が最上位のとき）の 2 か所で、どちらも `withChosenParentId` を通る。
//
// ほかに止める所:
//   - **途切れの後の記録**（`hasGapAfter`。利用者がわざと作った復活。「○年に終わったことにする」の
//     「途切れの後に再び現れる記録は元の所属に戻る」と同じ扱い）。
//   - **行き先（新しく作る上位領域なら、その置き場の既にある上位領域）が、移す地物の下（下位領域、
//     またはその下）に居る年を含む記録**。移す地物の所属の欄は
//     同じでも、行き先との上下が逆になっているので「所属が本当に変わっている記録」である。引き継ぐと
//     互いを上位領域にする輪ができる（提案の段の循環の検査は確定の年しか見ない）。記録の始まりの年
//     だけでなく、その記録が効いている間のどの年でも見る。
//
// **確定の年の記録が効いていて引き継ぎが届く間に行き先が移す地物の下へ入るなら、止める所が無い**（下位領域の出入りでは
// 移す地物の歴史の錨は増えない）。その最初の年を計画に持たせ（{@link ParentCarryPlan.cycleAt}）、確定は年と名前を言って断る
// （`parent-cycle-refusal.ts`）。
//
// **行き先が末端か集約地物かでは止めない。** 行き先が確定の年に形を持つ末端（FR-37 の直轄領を生む形。州を持たない
// 国への割譲）でも、集約地物のときと同じ所まで引き継ぐ。行き先の後の記録は、確定の側が子を持つ全部の
// 年で集約地物 ＋ 直轄領に作り替える（`promotion/materialize-over-time.ts`）。行き先の次の記録で
// 止める案は採らない: 行き先に後の記録が 1 つあるかどうか（上位領域の錨に写っただけの記録でも）で、
// 移す地物の後の記録が元の所属へ戻るかどうかが変わり、利用者からは理由が見えない（所有者の答え
// 2026-11-22「具体的な例で使いやすい方を確かめて決める」。例は
// `editing/apply-proposal.later-records.test.ts` の「行き先が形を持つ末端」）。
//
// 止まった先は記録どおり。押す前の板の予告（`ui/reparent`）と確定は、同じ {@link planParentCarry} を
// 確定の前の記録に当てて数える（教訓 5.26 / 5.29: 予告と確定で別の数え方を作らない）。
//
// 純粋（I/O・時計・乱数なし）。時刻の比べは `compare` 1 本（教訓 5.16）。

import { createAnchorSnapshot } from '../anchor';
import { effectiveEnd, hasGapAfter, resolveAt, withEntrySnapshot, type AnchorEntry } from '../anchor-series';
import { FEATURE_KIND, isTopLevelByUser, withChosenParentId, isAreaFeature } from '../feature';
import {
  aggregateRecordIntervals,
  endingChildrenIntervals,
  existenceIndexOf,
  existenceIntervals,
  type ExistenceIndex,
} from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, compareNormalized, normalize, type Normalized } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { affiliationTimeline, gainingDuringOf } from './affiliation-timeline';
import { dissolvedStayIn, releaseDissolvedAt } from './dissolved-direct-domain';
import {
  insideAny,
  intersectIntervals,
  mergeIntervals,
  splitSeriesAt,
  subtractIntervals,
  type TimeInterval,
} from './series-intervals';
import { PARENT_DECISION, type ParentDecision } from './decision';

/**
 * 行き先の種類（分岐識別子は定数を経由する。教訓 5.19）。既存の上位領域であれば、より新しい年にその
 * 上位領域が移動対象の地物の下位に含まれないかを確認する（先頭の注記を参照）。押す前のパネルでは、
 * 新しく作る上位領域の終了年を表示するかどうかの判定にも使う（`ui/reparent/carry-notice.ts`）。
 */
export const CARRY_DESTINATION = {
  /** 最上位へ（独立）。 */
  Top: 'top',
  /** 既存の上位領域の下へ。 */
  Existing: 'existing',
  /** この確定で新しく作る上位領域の下へ（連邦化・自治化）。 */
  Created: 'created',
} as const;

export type CarryDestination =
  | { readonly kind: typeof CARRY_DESTINATION.Top }
  | { readonly kind: typeof CARRY_DESTINATION.Existing; readonly parentId: FeatureId }
  | {
      readonly kind: typeof CARRY_DESTINATION.Created;
      /**
       * 新しく作る上位領域を配置する、**既にある** 上位領域（複数段作る場合は、最も上位の新しい上位領域の
       * 配置先）。最上位に作る場合はない。より新しい年にこの上位領域が移動対象の地物の下にあると、新しい
       * 上位領域を挟んで所属が循環する。
       */
      readonly underId?: FeatureId;
    };

/** 行き先のうち、既にある上位領域（行き先そのもの、または新しく作る上位領域の配置先）。最上位なら undefined。 */
export function existingDestinationOf(destination: CarryDestination): FeatureId | undefined {
  switch (destination.kind) {
    case CARRY_DESTINATION.Top:
      return undefined;
    case CARRY_DESTINATION.Existing:
      return destination.parentId;
    case CARRY_DESTINATION.Created:
      return destination.underId;
  }
}

/** 板の決定から行き先を作る（押す前の予告が使う。確定は提案の結果から同じ形を作る）。 */
export function carryDestinationOfDecision(decision: ParentDecision): CarryDestination {
  if (decision.kind === PARENT_DECISION.None) return { kind: CARRY_DESTINATION.Top };
  if (decision.kind === PARENT_DECISION.Existing) {
    return { kind: CARRY_DESTINATION.Existing, parentId: decision.parentId };
  }
  let above = decision.above;
  while (above.kind === PARENT_DECISION.Create) above = above.above;
  return above.kind === PARENT_DECISION.Existing
    ? { kind: CARRY_DESTINATION.Created, underId: above.parentId }
    : { kind: CARRY_DESTINATION.Created };
}

/**
 * 形だけ無い期間（集約地物の下位領域がすべて終了し、存在しないとみなす期間）をまたいで再び現れる
 * 記録へ、新しい所属を引き継ぐかどうか（B389。所有者裁定2026-12-22 復活裁定 1=(エ): その場で
 * 選ばせる）。明示的な終了による途切れでは従来どおり常に止める。選択が無い呼び出し元は
 * 従来どおりまたいで引き継ぐ。合体（結合）で消える主体の記録をどこまで結果地物へ入れるか
 * （`merge/result-period.ts` の `mergeRunAt`）も同じ選択で決める。
 */
export const CARRY_ACROSS_ABSENCE = {
  /** 再び現れた後も新しい所属にする。 */
  Carry: 'carry',
  /** 再び現れる年で止め、その年からは記録どおりの所属にする。 */
  Stop: 'stop',
} as const;

export type CarryAcrossAbsence =
  (typeof CARRY_ACROSS_ABSENCE)[keyof typeof CARRY_ACROSS_ABSENCE];

/** 形だけ無い期間 1 つ。 */
export interface AbsenceCrossing {
  readonly absentFrom: TimePoint;
  readonly reappearsAt: TimePoint;
}

/**
 * `at` より新しい、形だけ無い期間（古い順）。`presence` はその地物が存在する区間、`stopsAt` は記録の続きが止まる年
 * （その年以降に再び現れるものは含めない。null は止まらない）。明示的な終了による途切れは `stopsAt` で止まるので、
 * 返されるのは記録が連続したまま形だけ無い期間だけである。所属変更の引き継ぎと合体（結合）の主体処理が使う。
 */
export function absenceCrossingsOf(
  presence: readonly TimeInterval[],
  at: TimePoint,
  stopsAt: TimePoint | null,
  calendar: Calendar,
): readonly AbsenceCrossing[] {
  const out: AbsenceCrossing[] = [];
  for (let i = 1; i < presence.length; i += 1) {
    const absentFrom = presence[i - 1]!.end;
    const reappearsAt = presence[i]!.start;
    if (absentFrom === null || compare(absentFrom, at, calendar) <= 0) continue;
    if (stopsAt !== null && compare(stopsAt, reappearsAt, calendar) <= 0) continue;
    out.push({ absentFrom, reappearsAt });
  }
  return out;
}

/** 移す地物 1 件の引き継ぎの計画。 */
export interface ParentCarryPlan {
  readonly targetId: FeatureId;
  /** 確定の年に効いていた所属（最上位なら undefined）。 */
  readonly oldParentId: FeatureId | undefined;
  /** 新しい所属へ書き換える、後ろの記録の始まり（古い順）。 */
  readonly carried: readonly TimePoint[];
  /** 引き継ぎが止まる記録の始まり（そこから先は記録どおり）。止まらなければ null。 */
  readonly stopsAt: TimePoint | null;
  /**
   * 確定の年に有効な記録が続く間（引き継ぎが {@link stopsAt} で止まるなら、その手前まで）に、行き先（新しく作る
   * 上位領域なら、その配置先）が移動対象の地物の下にある最初の年。なければ null。ある場合は、移動すると所属が
   * 循環する記録になるため確定しない（先頭の注記）。
   */
  readonly cycleAt: TimePoint | null;
  /** 新しい所属が効く区間（確定の年から止まる所まで、その地物が居る年に限る）。 */
  readonly window: readonly TimeInterval[];
  /**
   * 引き継ぎが形だけ無い期間を越えて再び現れる記録まで届く所（古い順）。
   * 板が「越えるか止めるか」を聞くかどうかはこれで決める（B389）。
   */
  readonly absenceCrossings: readonly AbsenceCrossing[];
  /**
   * 引き継ぎを、歴史の錨の始まりとは限らない年で止めるときの、その年（{@link stopsAt} と同じ年）。錨がその年をまたいで
   * 効いている形では、確定の側がその年で錨を割って後ろ側を記録どおりに保つ。止めるのは次の 2 つで、どちらでもなければ null。
   * - 「止める」選択で、再び現れる年。
   * - 行き先が解散の年の直轄領で、行き先がまた直轄領の記録で存在する年（{@link PlanParentCarryOptions}）。
   */
  readonly splitAt: TimePoint | null;
}

/** {@link planParentCarry} の切り替え。 */
export interface PlanParentCarryOptions {
  readonly carryAcrossAbsence?: CarryAcrossAbsence;
  /**
   * 行き先（新しく作る上位領域なら、その配置先）が上位領域の終了後の年の直轄領（`dissolved-direct-domain.ts`）
   * であっても、行き先が再び直轄領の記録で存在する年を越えて引き継ぐ。既定ではその年で止める（直轄領は
   * 上位領域になれないため、その年から先は記録どおりの所属のまま残す）。合体（結合）の後も存続する結合対象だけが渡す
   * （結果地物は、その年から最上位で存続する）。
   */
  readonly acrossDestinationReturn?: true;
  /**
   * 引き継ぎを、この年に始まる記録の手前で止める（錨編集。選んだ錨の期間だけを書き換える）。`until` が null なら、止める
   * 記録は無い。渡さなければ、所属が変わる記録まで引き継ぐ。
   */
  readonly onlyUntil?: { readonly until: TimePoint | null };
}

/** 地物の自分の系列の記録（記録の置き場は 1 通り。B58）。 */
function ownEntriesOf(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
): readonly AnchorEntry[] {
  return histories.find((h) => h.featureId === featureId)?.series.entries ?? [];
}

/**
 * 地物 1 件の、記録が指す親の移り変わり（B247）。`from[i]` の日から次の `from` の前日まで親は
 * `parent[i]` で、最初の `from` より前は親がない。記録の区間が重なるときは、区間の並びで先に
 * 有効になる記録を優先する順序を変えない（先の記録が有効な間は、後の記録の親は適用されない）。
 */
interface ParentTimeline {
  readonly from: readonly Normalized[];
  readonly parent: readonly (FeatureId | undefined)[];
}

/** 区間の索引 1 式ごとの親の移り変わりの覚え（同じ記録で判定を繰り返す側が作り直さない）。 */
const timelinesByIndex = new WeakMap<ExistenceIndex, Map<FeatureId, ParentTimeline>>();

function parentTimelineOf(index: ExistenceIndex, featureId: FeatureId): ParentTimeline {
  let byFeature = timelinesByIndex.get(index);
  if (byFeature === undefined) {
    byFeature = new Map();
    timelinesByIndex.set(index, byFeature);
  }
  const known = byFeature.get(featureId);
  if (known !== undefined) return known;

  const spans = index.spansOf.get(featureId) ?? [];
  // 区間の始まり・終わりごとに、効き始める記録と効かなくなる記録を集める。
  const events = new Map<Normalized, { add: number[]; remove: number[] }>();
  const eventAt = (day: Normalized): { add: number[]; remove: number[] } => {
    let event = events.get(day);
    if (event === undefined) {
      event = { add: [], remove: [] };
      events.set(day, event);
    }
    return event;
  };
  spans.forEach(({ interval }, i) => {
    const start = normalize(interval.start, index.calendar);
    const end = interval.end === null ? null : normalize(interval.end, index.calendar);
    if (end !== null && compareNormalized(end, start) <= 0) return; // 効く日が無い記録
    eventAt(start).add.push(i);
    if (end !== null) eventAt(end).remove.push(i);
  });

  // 日付を古い順にたどり、有効な記録のうち並びで最も先のものの親を、その日から続く親とする。最も
  // 先の記録は、記録の番号の最小ヒープ（小さい順に取り出せる構造）で管理し、終了した記録は印だけ
  // 付けて先頭に来たときに破棄する。
  const removed = new Array<boolean>(spans.length).fill(false);
  const heap: number[] = [];
  const heapPush = (value: number): void => {
    heap.push(value);
    for (let i = heap.length - 1; i > 0;) {
      const up = (i - 1) >> 1;
      if (heap[up]! <= heap[i]!) break;
      [heap[up], heap[i]] = [heap[i]!, heap[up]!];
      i = up;
    }
  };
  const heapDropTop = (): void => {
    const last = heap.pop()!;
    if (heap.length === 0) return;
    heap[0] = last;
    for (let i = 0;;) {
      const left = i * 2 + 1;
      const right = left + 1;
      let smallest = i;
      if (left < heap.length && heap[left]! < heap[smallest]!) smallest = left;
      if (right < heap.length && heap[right]! < heap[smallest]!) smallest = right;
      if (smallest === i) break;
      [heap[smallest], heap[i]] = [heap[i]!, heap[smallest]!];
      i = smallest;
    }
  };

  const from: Normalized[] = [];
  const parent: (FeatureId | undefined)[] = [];
  const days = [...events.keys()].sort(compareNormalized);
  for (const day of days) {
    const event = events.get(day)!;
    for (const i of event.remove) removed[i] = true;
    for (const i of event.add) heapPush(i);
    while (heap.length > 0 && removed[heap[0]!]) heapDropTop();
    const current = heap.length === 0 ? undefined : spans[heap[0]!]!.parentId;
    // 親が変わらない日と、最初の「親が無い」は表に残さない（表に無い間は親が無い）。
    if (parent.length === 0 ? current === undefined : current === parent[parent.length - 1]) continue;
    from.push(day);
    parent.push(current);
  }
  const timeline: ParentTimeline = { from, parent };
  byFeature.set(featureId, timeline);
  return timeline;
}

/** `at` の年の記録が指す親。 */
function recordedParentAt(timeline: ParentTimeline, at: Normalized): FeatureId | undefined {
  let lo = 0;
  let hi = timeline.from.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (compareNormalized(timeline.from[mid]!, at) <= 0) lo = mid + 1;
    else hi = mid;
  }
  return lo === 0 ? undefined : timeline.parent[lo - 1];
}

/** 所属の輪の検査は記録をたどる。輪を作った結果、集約地物が存在しなくなる場合も断る。 */
function isUnderAt(
  timelines: ReadonlyMap<FeatureId, ParentTimeline>,
  featureId: FeatureId,
  ancestorId: FeatureId,
  at: Normalized,
): boolean {
  const seen = new Set<FeatureId>([featureId]);
  let parent = recordedParentAt(timelines.get(featureId)!, at);
  while (parent !== undefined && !seen.has(parent)) {
    if (parent === ancestorId) return true;
    seen.add(parent);
    parent = recordedParentAt(timelines.get(parent)!, at);
  }
  return false;
}

/** 全部の系列の記録の始まり（古い順で、同じ日は最初の 1 つにまとめる）と、その暦の日。 */
interface SortedStarts {
  readonly points: readonly TimePoint[];
  readonly days: readonly Normalized[];
}

/**
 * 記録 1 式ごとの開始年一覧のキャッシュ。同じ記録で判定を繰り返す処理（所属変更の予告・引き継ぎの
 * 計画・存続期間の編集）が、すべての系列の開始年を毎回並べ直さずに済むようにする。記録は書き
 * 換えずに新しい配列で置き換える決まりなので、配列の同一性をキーにできる（親の移り変わりの
 * キャッシュと同じ方法）。
 */
const startsByHistories = new WeakMap<readonly FeatureHistory[], Map<Calendar, SortedStarts>>();

function sortedStartsOf(histories: readonly FeatureHistory[], calendar: Calendar): SortedStarts {
  let byCalendar = startsByHistories.get(histories);
  if (byCalendar === undefined) {
    byCalendar = new Map();
    startsByHistories.set(histories, byCalendar);
  }
  const known = byCalendar.get(calendar);
  if (known !== undefined) return known;
  const sorted = histories
    .flatMap((h) => h.series.entries.map(({ start }) => ({ start, day: normalize(start, calendar) })))
    .sort((a, b) => compareNormalized(a.day, b.day));
  const points: TimePoint[] = [];
  const days: Normalized[] = [];
  for (const t of sorted) {
    if (days.length > 0 && compareNormalized(days[days.length - 1]!, t.day) === 0) continue;
    points.push(t.start);
    days.push(t.day);
  }
  const starts: SortedStarts = { points: Object.freeze(points), days: Object.freeze(days) };
  byCalendar.set(calendar, starts);
  return starts;
}

/** 全部の系列の記録の始まり（古い順で、同じ日は 1 つにまとめる。上下の関係が変わりうる年）。 */
export function recordStarts(histories: readonly FeatureHistory[], calendar: Calendar): readonly TimePoint[] {
  return sortedStartsOf(histories, calendar).points;
}

/**
 * `from` から `until`（含まない。null なら最後まで）の間で、`featureId` が `ancestorId` の下（下位領域、
 * またはさらにその下）にある **最初の年**。該当しなければ null。上下関係が変わりうる年（`from` と、その間の
 * 記録の開始年）だけを確認する（記録の終了年は所属を外すだけで、所属を循環させないため）。所属変更の引き継ぎを
 * 止める処理（{@link planParentCarry}）、結合の確定時に循環する配置先を拒否するチェック
 * （`editing/apply-merge-proposal.ts` の `applyMergeProposal`。B217）、存続期間の編集時に循環する編集を
 * 拒否するチェック（`interval-parent-cycle.ts`。B346）が、共通でこの関数を使う（教訓 §5.44）。`starts` を
 * 省略するとすべての系列の記録の開始年を見るが、その一覧は下に位置する区間が見つかったときにだけ作成して記録 1
 * 式ごとにキャッシュするため、無関係な記録が何件あっても走査しない。候補の配列を渡すと、その並び順で最初に
 * 該当するものを返す。空配列を渡すと、より新しい記録の開始年は見ず `from` の時点だけを判定する。
 */
export function firstTimeUnder(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  ancestorId: FeatureId,
  from: TimePoint,
  until: TimePoint | null,
  calendar: Calendar,
  starts?: readonly TimePoint[],
  index: ExistenceIndex = existenceIndexOf(histories, calendar),
): TimePoint | null {
  const fromDay = normalize(from, calendar);
  const untilDay = until === null ? null : normalize(until, calendar);
  const onIndexCalendar = (time: TimePoint, day: Normalized): Normalized =>
    calendar === index.calendar ? day : normalize(time, index.calendar);

  // B247: たどるのは、`featureId` から親をたどって到達する地物だけである（`ancestorId` の
  // 親はたどらない。到達した時点で下にあると決まるため）。無関係な地物の記録が何件あっても、その
  // 親の移り変わりは作成せず、判定対象にもならない。
  const timelines = new Map<FeatureId, ParentTimeline>();
  const queue: FeatureId[] = [featureId];
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (timelines.has(id)) continue;
    timelines.set(id, parentTimelineOf(index, id));
    for (const { parentId } of index.spansOf.get(id) ?? []) {
      if (parentId !== undefined && parentId !== ancestorId && !timelines.has(parentId)) {
        queue.push(parentId);
      }
    }
  }
  // たどる地物の親が変わる日。隣り合う 2 つの日の間では、どの地物の親も変わらないので、
  // 下にあるかどうかも変わらない。
  const boundaries = [...new Set([...timelines.values()].flatMap((t) => t.from))]
    .sort(compareNormalized);
  /** `day` が、親の変わる日の並びのどこにあるか（`day` 以前の変わる日の数）。同じ数なら答えも同じ。 */
  const segmentOf = (day: Normalized): number => {
    let lo = 0;
    let hi = boundaries.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (compareNormalized(boundaries[mid]!, day) <= 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const fromIndexDay = onIndexCalendar(from, fromDay);
  if (isUnderAt(timelines, featureId, ancestorId, fromIndexDay)) return from;

  if (starts === undefined && calendar === index.calendar) {
    // すべての系列の開始年が候補のときは、開始年を 1 つずつ走査せず、`from` より後の区間（たどる
    // 地物の親が変わらない間。区間 `s` は `boundaries[s - 1]` から `boundaries[s]`、なければ
    // 最後まで）を古い順に判定する。下にある区間が見つかったときにだけ、開始年の一覧（記録 1
    // 式ごとにキャッシュしたもの）を二分探索し、その区間に入る最初の開始年を返す。区間の中に
    // 開始年がなければ、その区間は該当しないものとして次へ進む（記録の終了年で親が入れ替わる
    // 場合は、その後に最初に来る記録の開始年が答えになる）。下にある区間がなければ、一覧を作らずに
    // 終了する。
    let sorted: SortedStarts | undefined;
    for (let segment = segmentOf(fromIndexDay) + 1; segment <= boundaries.length; segment += 1) {
      const start = boundaries[segment - 1]!;
      if (untilDay !== null && compareNormalized(start, untilDay) >= 0) break;
      if (!isUnderAt(timelines, featureId, ancestorId, start)) continue;
      sorted ??= sortedStartsOf(histories, calendar);
      let lo = 0;
      let hi = sorted.days.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (compareNormalized(sorted.days[mid]!, start) < 0) lo = mid + 1;
        else hi = mid;
      }
      const day = sorted.days[lo];
      if (day === undefined) continue;
      const end = boundaries[segment] ?? null;
      if (end !== null && compareNormalized(day, end) >= 0) continue;
      if (untilDay !== null && compareNormalized(day, untilDay) >= 0) continue;
      return sorted.points[lo]!;
    }
    return null;
  }

  // 候補の配列が渡されたとき（暦が索引と異なるときのすべての開始年も含む）は、渡された順に確認し、
  // 答えが同じになる区間は最初の 1 つだけ判定する。
  const judged = new Set<number>([segmentOf(fromIndexDay)]);
  for (const time of starts ?? recordStarts(histories, calendar)) {
    if (time === undefined) continue;
    const day = normalize(time, calendar);
    if (compareNormalized(day, fromDay) <= 0 || (untilDay !== null && compareNormalized(day, untilDay) >= 0)) continue;
    const indexDay = onIndexCalendar(time, day);
    const segment = segmentOf(indexDay);
    if (judged.has(segment)) continue;
    judged.add(segment);
    if (isUnderAt(timelines, featureId, ancestorId, indexDay)) return time;
  }
  return null;
}

/**
 * `at` で `targetIds` の所属を `destination` へ変えるとき、各地物のそれ以降の記録のどこまで新しい
 * 所属を引き継ぐか（先頭の注記の規則）。**確定の前の記録**に適用する（確定処理も同じ記録を基に
 * 計算する）。`at` に存在しない地物は、引き継ぎも区間も空になる。
 */
export function planParentCarry(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  destination: CarryDestination,
  at: TimePoint,
  calendar: Calendar,
  existence: ExistenceIndex = existenceIndexOf(histories, calendar),
  options: PlanParentCarryOptions = {},
): readonly ParentCarryPlan[] {
  // より新しい年に移す地物の下にあってはならない、既存の上位領域（行き先そのもの、または新しく作る上位領域を置く
  // 先）。
  const destinationId = existingDestinationOf(destination);
  const destinationReturnsAt =
    destinationId === undefined || options.acrossDestinationReturn === true
      ? null
      : (dissolvedStayIn(existence, destinationId, at)?.stopsAt ?? null);
  /**
   * `entries[i]` が有効な間（`from` 以降。`stopsAt` を渡せばその手前まで）に、行き先が `targetId` の下にある最初の
   * 年。無ければ null。下位領域を持てるのは集約地物だけなので、その記録で移す地物が集約地物のときだけ調べる（普通の
   * 州の記録では何もしない）。
   */
  const destinationUnderTarget = (
    targetId: FeatureId,
    entries: readonly AnchorEntry[],
    i: number,
    from: TimePoint,
    stopsAt: TimePoint | null = null,
  ): TimePoint | null => {
    if (destinationId === undefined) return null;
    const entry = entries[i]!;
    const selfHere = entry.anchor.snapshot.features.find((f) => f.id === targetId);
    if (selfHere?.kind !== FEATURE_KIND.Aggregate) return null;
    const end = effectiveEnd(entries, i, calendar);
    const until = stopsAt !== null && (end === null || compare(stopsAt, end, calendar) < 0) ? stopsAt : end;
    return firstTimeUnder(histories, destinationId, targetId, from, until, calendar, undefined, existence);
  };

  const plans: ParentCarryPlan[] = [];
  const seen = new Set<FeatureId>();
  for (const targetId of targetIds) {
    if (seen.has(targetId)) continue;
    seen.add(targetId);
    // 解散の年の直轄領は、確定と同じく、上位領域が戻る年の手前までを通常の最上位の地物として扱う。
    const entries = ownEntriesOf(releaseDissolvedAt(histories, [targetId], at, calendar), targetId);
    const resolved = resolveAt({ entries }, at, calendar);
    const index = resolved.kind === 'present' ? entries.indexOf(resolved.entry) : -1;
    const current = index >= 0 ? entries[index] : undefined;
    const self = current?.anchor.snapshot.features.find((f) => f.id === targetId);
    const presence = existenceIntervals(existence, targetId);
    if (current === undefined || self === undefined || !insideAny(at, presence, calendar)) {
      plans.push({
        targetId,
        oldParentId: undefined,
        carried: [],
        stopsAt: null,
        cycleAt: null,
        window: [],
        absenceCrossings: [],
        splitAt: null,
      });
      continue;
    }
    const oldParentId = self.parentId;
    let previousTopLevelByUser = isTopLevelByUser(self);
    const carried: TimePoint[] = [];
    let stopsAt: TimePoint | null = null;
    const until = options.onlyUntil?.until ?? null;
    for (let i = index + 1; i < entries.length; i += 1) {
      const entry = entries[i]!;
      if (hasGapAfter(entries, i - 1, calendar) || (until !== null && compare(entry.start, until, calendar) >= 0)) {
        stopsAt ??= entry.start;
        break;
      }
      const selfHere = entry.anchor.snapshot.features.find((f) => f.id === targetId);
      // 空の錨には所属がない。同じ所属の記録が続けば空の期間を越え、続かなければ最初の空の錨で止まる。
      if (selfHere === undefined) {
        stopsAt ??= entry.start;
        continue;
      }
      const parentId = selfHere.parentId;
      const topLevelByUserHere = isTopLevelByUser(selfHere);
      const choseTopLevel = topLevelByUserHere && !previousTopLevelByUser;
      previousTopLevelByUser = topLevelByUserHere;
      const unchanged =
        !choseTopLevel &&
        (parentId === oldParentId ||
          // 元の上位領域がその年に存在しないため最上位になっている記録（旧記録の形）は、所属の続きとみなす（先頭の
          // 注記を参照）。
          (parentId === undefined &&
            oldParentId !== undefined &&
            !insideAny(entry.start, existenceIntervals(existence, oldParentId), calendar)));
      if (!unchanged || destinationUnderTarget(targetId, entries, i, entry.start) !== null) {
        stopsAt ??= entry.start;
        break;
      }
      stopsAt = null;
      // 存在しない年の記録（下位領域が途切れている間の国など）にも書く。書かないと、下位領域が後で戻ったときに、
      // その年だけ元の上位領域の下に現れる。
      carried.push(entry.start);
    }
    let splitAt: TimePoint | null = null;
    let effectiveCarried: readonly TimePoint[] = carried;
    if (destinationReturnsAt !== null && (stopsAt === null || compare(destinationReturnsAt, stopsAt, calendar) < 0)) {
      splitAt = destinationReturnsAt;
      stopsAt = destinationReturnsAt;
      effectiveCarried = carried.filter((t) => compare(t, destinationReturnsAt, calendar) < 0);
    }
    // 形だけ無い期間を越えて、再び現れる年より先まで引き継ぎが届く所（B389）。
    const absenceCrossings = absenceCrossingsOf(presence, at, stopsAt, calendar);
    let effectiveStopsAt = stopsAt;
    if (
      options.carryAcrossAbsence === CARRY_ACROSS_ABSENCE.Stop &&
      absenceCrossings.length > 0
    ) {
      const reappearsAt = absenceCrossings[0]!.reappearsAt;
      splitAt = reappearsAt;
      effectiveCarried = carried.filter((t) => compare(t, reappearsAt, calendar) < 0);
      effectiveStopsAt = reappearsAt;
    }
    const window = intersectIntervals(
      [{ start: at, end: effectiveStopsAt }],
      presence,
      calendar,
    );
    const cycleAt = destinationUnderTarget(targetId, entries, index, at, effectiveStopsAt);
    plans.push({
      targetId,
      oldParentId,
      carried: effectiveCarried,
      stopsAt: effectiveStopsAt,
      cycleAt,
      window,
      absenceCrossings,
      splitAt,
    });
  }
  return plans;
}

/**
 * 引き継ぎの計画のうち、確定できない理由になる最初の 1 件（{@link ParentCarryPlan.cycleAt} がある移す地物と、その
 * 年）。無ければ null。確定時の拒否判定と、確定ボタンを押す前のダイアログでの拒否判定を同じ処理で選ぶ（教訓 5.26）。
 */
export function firstParentCycle(
  plans: readonly ParentCarryPlan[],
): { readonly targetId: FeatureId; readonly at: TimePoint } | null {
  for (const plan of plans) if (plan.cycleAt !== null) return { targetId: plan.targetId, at: plan.cycleAt };
  return null;
}

/**
 * 計画どおりに、移す地物のより新しい年の記録の所属を書き換える。移す地物の記録は自身の系列にある（記録の
 * 置き場は 1 通り。B58）。書き換えるのは所属だけで、開始・終了・錨の id・形状は変更しない。利用者が
 * 選んだ所属なので `withChosenParentId` で書き込む（行き先が最上位なら「利用者が最上位にした」印を付け、
 * 上位領域なら印を外す。B184）。何も書き換えなければ入力をそのまま返す。
 */
export function applyParentCarry(
  histories: readonly FeatureHistory[],
  plans: readonly ParentCarryPlan[],
  newParentOf: (targetId: FeatureId) => FeatureId | undefined,
  calendar: Calendar,
): readonly FeatureHistory[] {
  let current = histories;
  for (const plan of plans) {
    if (plan.carried.length === 0 && plan.splitAt === null) continue;
    const index = current.findIndex((h) => h.featureId === plan.targetId);
    const history = index >= 0 ? current[index] : undefined;
    if (history === undefined) continue;
    const newParentId = newParentOf(plan.targetId);
    // 歴史の錨の途中の年で止める（{@link ParentCarryPlan.splitAt}。B389 の「止める」選択と、行き先がまた直轄領の
    // 記録で存在する年）: その年をまたいで有効な歴史の錨はその年で分割し、後半は記録どおりの所属のまま残す。分割は
    // 書き換えの前に行い、後半の複製が元の所属を持つようにする。確定の年の記録の書き換え（確定側の手順 2）も、
    // 分割した前半だけに適用されるようになる。
    const baseSeries =
      plan.splitAt === null
        ? history.series
        : splitSeriesAt(history.series, plan.targetId, plan.splitAt, calendar);
    let changed = baseSeries !== history.series;
    const entries = baseSeries.entries.map((entry) => {
      if (!plan.carried.some((t) => compare(t, entry.start, calendar) === 0)) return entry;
      const features = entry.anchor.snapshot.features.map((f) => {
        if (!isAreaFeature(f) || f.id !== plan.targetId) return f;
        const alreadyChosen =
          f.parentId === newParentId && (newParentId !== undefined || isTopLevelByUser(f));
        return alreadyChosen ? f : withChosenParentId(f, newParentId);
      });
      if (features.every((f, k) => f === entry.anchor.snapshot.features[k])) return entry;
      changed = true;
      return withEntrySnapshot(entry, createAnchorSnapshot(features, entry.anchor.snapshot.vertices));
    });
    if (!changed) continue;
    const updated: FeatureHistory = { featureId: plan.targetId, series: { entries } };
    current = current.map((h, i) => (i === index ? updated : h));
  }
  return current;
}

/** 新しい所属が効く区間の和（どれかの地物に効いている区間）。 */
function carriedWindows(
  plans: readonly ParentCarryPlan[],
  calendar: Calendar,
): readonly TimeInterval[] {
  return mergeIntervals(
    plans.flatMap((p) => p.window),
    calendar,
  );
}

/**
 * この確定で新しく作る上位領域が、下位領域をすべて失って **存在しなくなる年**（連邦化・自治化）。新しい
 * 上位領域の下位領域は移動対象の地物だけなので、すべての地物について新しい所属が止まる年（または地物が
 * 終了する年）のうち最も新しい年を返す。いずれかが終了せずに続くなら null を返す。確定処理では新しい
 * 上位領域の記録を終了させない（その年から存在しないことは、読み込み側で判定する。
 * `hierarchy/existence.ts`）。
 */
export function createdAggregateEndsAt(
  plans: readonly ParentCarryPlan[],
  calendar: Calendar,
): TimePoint | null {
  const windows = carriedWindows(plans, calendar);
  if (windows.length === 0) return null;
  const last = windows[windows.length - 1]!;
  return last.end;
}

/** 親が居なくなる年と、再び現れる年（{@link upcomingParentAbsence}）。 */
export interface ParentAbsence {
  /** 親が居なくなる最初の年（その年もこの親を指す地物は、最上位と読む）。 */
  readonly from: TimePoint;
  /** 親が再び現れる年（その年もこの親を指す地物は、その下位領域と読む）。再び現れないなら null。 */
  readonly reappearsAt: TimePoint | null;
}

/**
 * **押す前の板が言う予告**: `at` に `targetIds` を `parentId` の下へ移すと、その親が後の年に居なくなるか
 * （その区間は、移した地物を読む側で最上位と読む、その最初の区間。B191。記録の所属は外さない）。
 * 確定後の所属の年表（{@link affiliationTimeline}。B395、所有者の裁定 2026-12-22 で
 * 確認の文は確定前後の差分から作る方式にした）から導く: 記録は親を指すのに親が
 * 居なくて最上位と読む最初の区間が「終わる年」、その後で記録が親を指して
 * その下位領域と読めるようになる最初の年が「再び現れる年」。引き継ぎが止まる年に
 * 親が再び現れて記録どおり親の下に戻る形でも、年表の閉じの区間として出る。
 * ただし、親が居ない区間が引き継ぎが止まる年以後に始まるものは言わない（B438）:
 * その区間は確定で触らない記録が元から親を指している範囲で、今回の所属変更が
 * 作る最上位の期間ではない。居ない区間が止まる年より前に始まっていれば、
 * 再び現れる年が止まった後でも、その区間の終わりとして言う。
 * 居なくならなければ null。移す地物が数えられない年（下位領域の無い集約地物を
 * 移すときの、その地物が存在しない年）は、最上位になる相手が居ないので予告しない。
 * `index` は確定の前の記録の索引（画面は記録 1 式ごとに覚えたものを渡す）。
 * `carryAcrossAbsence` は板で選んだ止め方（B561）。指定しなければ確定と同じ従来の既定値。純粋。
 */
export function upcomingParentAbsence(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  at: TimePoint,
  targetIds: readonly FeatureId[],
  calendar: Calendar,
  index: ExistenceIndex = existenceIndexOf(histories, calendar),
  carryAcrossAbsence?: CarryAcrossAbsence,
): ParentAbsence | null {
  const plans = planParentCarry(
    histories,
    targetIds,
    { kind: CARRY_DESTINATION.Existing, parentId },
    at,
    calendar,
    index,
    carryAcrossAbsence === undefined ? {} : { carryAcrossAbsence },
  );
  const gainingDuring = gainingDuringOf(index, plans);
  const endingWithChildren = endingChildrenIntervals(index, parentId);
  let from: TimePoint | null = null;
  const reappearCandidates: TimePoint[] = [];
  for (const plan of plans) {
    const timeline = affiliationTimeline({
      histories,
      index,
      targetId: plan.targetId,
      destinationParentId: parentId,
      at,
      stopsAt: plan.stopsAt,
      gainingDuring,
    });
    // 引き継ぎが止まる年より前に始まる区間だけを、今回の確定が影響する区間として扱う（B438）。
    const startsBeforeStop = (start: TimePoint): boolean =>
      plan.stopsAt === null || compare(start, plan.stopsAt, calendar) < 0;
    let previous: (typeof timeline)[number] | undefined;
    // 現在続いている「親を指しているのに最上位とみなす区間」の始まり。年表の区間は記録が元から指す
    // 先の変化でも分かれるため、直前の区間の始まりだけでは足りない。
    let absentFrom: TimePoint | null = null;
    for (const segment of timeline) {
      const pointing = segment.countedAsChild && segment.recordedAfterParentId === parentId;
      // 上位領域と一緒に終わったままの年は、最上位にはならない（決まり 6）。
      const absent = pointing && segment.afterParentId === undefined && !insideAny(segment.interval.start, endingWithChildren, calendar);
      // 直前の区間が、隣り合う「親を指すのに最上位と読む区間」かどうか。
      const previousAbsentAdjacent =
        previous !== undefined &&
        previous.countedAsChild &&
        previous.recordedAfterParentId === parentId &&
        previous.afterParentId === undefined &&
        previous.interval.end !== null &&
        compare(previous.interval.end, segment.interval.start, calendar) === 0;
      if (absent && !previousAbsentAdjacent) absentFrom = segment.interval.start;
      if (absent && startsBeforeStop(segment.interval.start)) {
        if (from === null || compare(segment.interval.start, from, calendar) < 0) {
          from = segment.interval.start;
        }
      }
      // 再び現れる年は、同じ地物で「指すのに最上位とみなす区間」から「その下位領域とみなす区間」へ
      // 移る境目だけを数える。親が戻った後に記録が指し始めた年や、数えられるようになった年は、親が
      // 再び現れた年としては扱わない。
      if (
        pointing &&
        segment.afterParentId === parentId &&
        previousAbsentAdjacent &&
        // 止まる年以後に始まる居ない区間の終わりは言わない（B438）。
        absentFrom !== null &&
        startsBeforeStop(absentFrom)
      ) {
        reappearCandidates.push(segment.interval.start);
      }
      if (!absent) absentFrom = null;
      previous = segment;
    }
  }
  if (from === null) return null;
  // 再び現れる年は、終わる年より後で最も早いものとする（地物ごとに年表を見るため、別の地物の早い
  // 区間を拾わないよう最後に選ぶ）。ただし、終わる年の直前まで親の下にあった区間の始まりは再び
  // 現れた年ではないため、終わる年より前の候補は除外する。候補が親の存在する区間の途中から始まる形
  // （数えられるようになった年など）では、その年が「その下位領域とみなせるようになる年」になる。
  const after = reappearCandidates
    .filter((t) => compare(t, from!, calendar) > 0)
    .sort((a, b) => compare(a, b, calendar));
  return { from, reappearsAt: after[0] ?? null };
}

/**
 * 区間 `window` の間 `parentId` の下に居る地物（移した地物・合体の結果地物）から見て、**移した後に** 親が存在しない最初の
 * 区間。無ければ null。純粋。
 *
 * 親が存在するかは、読む側と同じ決まり（`hierarchy/existence.ts`）で数える。確定の前の記録の「親が存在する区間」を
 * そのまま引いてはいけない: 下位領域が 1 つも存在しない年の集約地物は、確定の前は存在しないが、移した地物が下位領域に
 * なる年からは存在する。だから、親が存在する区間は「確定の前から存在する区間」と「親の記録が集約地物で、移した地物が
 * 下位領域として数えられる区間」の和にする。`index` は確定の前の記録の索引。
 */
export function parentAbsenceWithin(
  index: ExistenceIndex,
  parentId: FeatureId,
  window: readonly TimeInterval[],
): ParentAbsence | null {
  const { calendar } = index;
  const parentExists = mergeIntervals(
    [
      ...existenceIntervals(index, parentId),
      ...intersectIntervals(aggregateRecordIntervals(index, parentId), window, calendar),
    ],
    calendar,
  );
  // 上位領域と一緒に終わったままの年は、最上位にはならない（決まり 6）。
  const missing = subtractIntervals(subtractIntervals(window, parentExists, calendar), endingChildrenIntervals(index, parentId), calendar);
  const first = [...missing].sort((a, b) => compare(a.start, b.start, calendar))[0];
  if (first === undefined) return null;
  // 再び現れる年は **親が存在する次の区間の開始年** とする。存在しない区間の終了年は、移動される側の
  // 終了年や引き継ぎが止まる記録の年でもあるため、そのままでは採用しない。その年に今回の所属がまだ
  // 有効なときだけ表示する（ちょうどその年に引き継ぎが止まるなら、移動する地物は記録どおりの
  // 所属になるため、戻るとは扱わない）。
  const back = parentExists.find((iv) => compare(iv.start, first.start, calendar) > 0);
  const reappears = back !== undefined && insideAny(back.start, window, calendar) ? back.start : null;
  return { from: first.start, reappearsAt: reappears };
}

/** 区間 `window` の間 `parentId` の下に居る地物が、上位領域と一緒に終わる最初の年と、再び存在する年。無ければ null。純粋。 */
export function endWithParentWithin(
  index: ExistenceIndex, parentId: FeatureId, window: readonly TimeInterval[],
): ParentAbsence | null {
  const first = endingChildrenIntervals(index, parentId).find(({ start }) => insideAny(start, window, index.calendar));
  if (first === undefined) return null;
  return { from: first.start, reappearsAt: first.end !== null && insideAny(first.end, window, index.calendar) ? first.end : null };
}
