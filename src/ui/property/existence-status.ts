// UI 層: いま見ている年に、選んでいる地物がどういう状態か（右サイドバーと時刻レールの見出しが使う。教訓 5.29）。
//
// 「この年で終了する」を押すと、地物はその年には居なくなる。「見つかりません」と言うと、操作が失敗したように読めるので、
// 居ない理由を言い分ける。
//   - 最初に存在する年より古い年 → 「○○年から始まります」
//   - 終わった年以後             → 「○○年で終わっています」（より新しい年に再び現れるなら、その年も言う）
// 居る年でも、その区間に終わりがあれば「○○年で終わります」と言う。
//
// 材料は、その地物が存在する区間（`domain/hierarchy/sole-direct-domain.ts` の `displayedIntervals`。地図・一覧と同じ）で、歴史の錨を
// じかには見ない。下位領域が 1 つも存在しない年の集約地物と、上位領域がまだ始まっていない年などの直轄領は、歴史の錨が
// あっても存在しないので、理由（`cause`）を付けて答える。終了年が書かれていないのに「終わっています」と言わないため。

import { displayedIntervals } from '../../domain/hierarchy/sole-direct-domain';
import {
  insideAny,
  mergeIntervals,
  subtractIntervals,
  type TimeInterval,
} from '../../domain/affiliation/series-intervals';
import type { AnchorSeries } from '../../domain/anchor-series';
import { FEATURE_KIND, type Feature } from '../../domain/feature';
import {
  aggregateRecordIntervals,
  existenceIndexOf,
  recordedAbsenceCauseAt,
  existenceIntervals,
  type ExistenceIndex,
  type RecordedAbsenceCause,
} from '../../domain/hierarchy/existence';
import type { FeatureId } from '../../domain/ids';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';

/**
 * `cause`・`endCause` は、その年に歴史の錨があるのに存在しない理由（`recordedAbsenceCauseAt`）。歴史の錨の終わり
 * （終了年・記録の途切れ）で存在しないなら null。
 */
export type ExistenceStatus =
  | { readonly kind: 'present'; readonly endsAt: TimePoint | null; readonly endCause: RecordedAbsenceCause | null }
  | { readonly kind: 'not-yet'; readonly startsAt: TimePoint; readonly cause: RecordedAbsenceCause | null }
  | {
      readonly kind: 'ended';
      readonly endedAt: TimePoint;
      readonly reappearsAt: TimePoint | null;
      readonly cause: RecordedAbsenceCause | null;
    }
  /** 歴史の錨はあるが、どの年にも存在しない。 */
  | { readonly kind: 'never'; readonly cause: RecordedAbsenceCause | null }
  | { readonly kind: 'unknown' };

/** 画面に無い年のうち、国が一枚の面に戻った年を記録の終了と区別する。 */
function displayAbsenceCauseAt(index: ExistenceIndex, id: FeatureId, at: TimePoint): RecordedAbsenceCause | null {
  if (insideAny(at, existenceIntervals(index, id), index.calendar)) return 'parent-not-aggregate';
  return recordedAbsenceCauseAt(index, id, at);
}

/** `at` の年に、`featureId` がどういう状態か。`index` は記録 1 式の索引（画面では `liveExistenceIndex`）。 */
export function existenceStatusAt(
  index: ExistenceIndex | null,
  featureId: FeatureId | null,
  at: TimePoint,
): ExistenceStatus {
  if (index === null || featureId === null) return { kind: 'unknown' };
  const calendar = index.calendar;
  const intervals = displayedIntervals(index, featureId);
  if (intervals.length === 0) {
    return index.spansOf.has(featureId)
      ? { kind: 'never', cause: displayAbsenceCauseAt(index, featureId, at) }
      : { kind: 'unknown' };
  }
  for (const iv of intervals) {
    const started = compare(iv.start, at, calendar) <= 0;
    const notEnded = iv.end === null || compare(at, iv.end, calendar) < 0;
    if (started && notEnded) {
      return {
        kind: 'present',
        endsAt: iv.end,
        endCause: iv.end === null ? null : displayAbsenceCauseAt(index, featureId, iv.end),
      };
    }
  }
  let endedAt: TimePoint | null = null;
  let reappearsAt: TimePoint | null = null;
  for (const iv of intervals) {
    if (iv.end !== null && compare(iv.end, at, calendar) <= 0) endedAt = iv.end;
    if (reappearsAt === null && compare(iv.start, at, calendar) > 0) reappearsAt = iv.start;
  }
  if (endedAt !== null) {
    return { kind: 'ended', endedAt, reappearsAt, cause: displayAbsenceCauseAt(index, featureId, endedAt) };
  }
  const first = intervals[0];
  return first === undefined
    ? { kind: 'unknown' }
    : { kind: 'not-yet', startsAt: first.start, cause: displayAbsenceCauseAt(index, featureId, at) };
}

/**
 * 編集時刻のバッジ（右の欄と時間軸の見出し）が言い分ける、存在しない年の大分け。存在する年・状態が分からないときは
 * null。
 * - `not-yet` … 最初に存在する年より前（「まだありません」）。
 * - `ended` … 終了年・記録の途切れで終わった年（「もうありません（終わっています）」）。
 * - `unrecorded` … 歴史の錨はあるのに読み取りで存在しない、存在した年より後の年と、どの年にも存在しない地物
 *   （終了年が書かれていないので「終わっています」と言わない）。
 */
export type AbsenceKind = 'not-yet' | 'ended' | 'unrecorded';

export function absenceKindOf(status: ExistenceStatus): AbsenceKind | null {
  switch (status.kind) {
    case 'not-yet':
      return 'not-yet';
    case 'ended':
      return status.cause === null ? 'ended' : 'unrecorded';
    case 'never':
      return 'unrecorded';
    case 'present':
    case 'unknown':
    default:
      return null;
  }
}

/**
 * 存在しない年に、選択中の地物の情報を参照するための記録（B26）。その年より古い最後の記録を使い、無ければ最初の記録を
 * 使う。右サイドバーの見出しと、年を移動したときの表示文で使う（教訓 5.29）。どの歴史の錨にも含まれていなければ
 * undefined。
 */
export function featureSnapshotNear(
  series: AnchorSeries | null,
  featureId: FeatureId | null,
  at: TimePoint,
  calendar: Calendar,
): Feature | undefined {
  if (series === null || featureId === null) return undefined;
  let found: Feature | undefined;
  for (const entry of series.entries) {
    const f = entry.anchor.snapshot.features.find((x) => x.id === featureId);
    if (f === undefined) continue;
    if (found === undefined || compare(entry.start, at, calendar) <= 0) found = f;
  }
  return found;
}

/**
 * 錨を消した後、消した錨の年にこの地物がどうなるか。錨を消す前の板が使う。
 *
 * 1 つ前の記録がそのまま続くとは限らない。最初の錨を消すと次の錨の年まで存在せず（FR-54）、1 つ前の記録に終わりがあって
 * 隙間があるときも、次の記録まで存在しない。だから、削除の前後の記録それぞれから存在する年を読み取って比べる
 * （{@link existenceStatusAt}）。後の状態だけを見ると、もとから存在しない地物について、事実と違う文になる。
 *
 * - `previous-continues` … 消した年に存在し、1 つ前の記録の姿が続く。消す記録に終わりがあって、1 つ前の記録がそれを
 *   引き継ぐ（B175。所有者の裁定 2026-11-08）ときは `keptEnd` にその終わり。終わりの年が変わるときは `endChange` に
 *   前後の終わり。1 つ古い記録は 1 枚の面なのに、下位領域が居るので消した年からも集約地物のままなら `staysAggregate`
 *   （形は続かない。B764）。
 * - `unchanged` … 消した年には削除の前から存在せず、削除しても存在する年が 1 つも変わらない。`cause` は、その年に
 *   歴史の錨があるのに存在しない理由（歴史の錨の無い年なら null）。
 * - `gone` … 削除の前はどこかの年に存在し、消すとどの年にも存在しなくなる（地物を載せている最後の錨を消した。
 *   0 年が空・2000 年に地物・3000 年が空の系列で 2000 年を消すときなど）。
 * - `starts-later` … 消すのは最初の記録で、消した年に存在していた。地物は `startsAt` から始まるようになる。
 * - `absent` … 消した年に存在していたが、1 つ前の記録が先に終わっている（途切れている）。消した年からは存在せず、
 *   `reappearsAt` で再び現れる。
 * - `absent-by-reading` … 消した年に存在していたが、1 つ前の記録の姿では、歴史の錨があっても存在しない（`cause`）。
 *   `reappearsAt` で再び現れる。
 * - `changed` … 上のどれにも当たらない変わり方。存在しなくなる区間（`lost`）と存在するようになる区間（`gained`）を
 *   そのまま言う。
 *
 * 空打ちが断られて、消した後の記録が分からないときは、呼び手が結果を null にし、続くとも消えるとも言わない。
 */
export type AnchorDeleteOutcome =
  | {
      readonly kind: 'previous-continues';
      readonly endChange: { readonly before: TimePoint | null; readonly after: TimePoint | null } | null;
      /** 消す記録に打たれていた終わりを、1 つ前の記録がそのまま引き継いだ（B175）。 */
      readonly keptEnd: TimePoint | null;
      readonly staysAggregate?: true;
    }
  | { readonly kind: 'unchanged'; readonly cause: RecordedAbsenceCause | null }
  | { readonly kind: 'gone' }
  | { readonly kind: 'starts-later'; readonly startsAt: TimePoint }
  | { readonly kind: 'absent'; readonly reappearsAt: TimePoint | null }
  | {
      readonly kind: 'absent-by-reading';
      readonly cause: RecordedAbsenceCause;
      readonly reappearsAt: TimePoint | null;
    }
  | { readonly kind: 'changed'; readonly lost: readonly TimeInterval[]; readonly gained: readonly TimeInterval[] };

/**
 * 錨を削除する確定処理のドライラン前後の記録 `before`・`after` から算出する（素性欄の錨の表と時刻レールの右
 * クリックにある、錨の削除前の確認ダイアログが使う）。持ち主の載る錨が 1 本も残らない歴史は確定時に丸ごと削除される
 * （`domain/editing/ownerless-history.ts`。H4）ため、削除後に自身の歴史がなければ、どの年にも存在しなくなる。
 * `beforeIndex` は `before` の存在する区間の索引（画面側からは記録一式ごとに保持している `liveExistenceIndex` を
 * 渡す。省略すると、その場で生成する）。
 */
export function anchorDeleteOutcomeAcross(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  featureId: FeatureId,
  deletedStart: TimePoint,
  calendar: Calendar,
  beforeIndex: ExistenceIndex = existenceIndexOf(before, calendar),
): AnchorDeleteOutcome {
  const afterIndex = existenceIndexOf(after, calendar);
  const was = existenceStatusAt(beforeIndex, featureId, deletedStart);
  const now = existenceStatusAt(afterIndex, featureId, deletedStart);
  const ownEntries = before.find((h) => h.featureId === featureId)?.series.entries ?? [];
  if (now.kind === 'present') {
    const beforeEnd = was.kind === 'present' ? was.endsAt : null;
    const same =
      beforeEnd === null || now.endsAt === null
        ? beforeEnd === now.endsAt
        : compare(beforeEnd, now.endsAt, calendar) === 0;
    // 消す錨そのものに打たれていた終わり（次の錨で区切られていただけなら null）。
    const ownEnd = ownEntries.find((e) => compare(e.start, deletedStart, calendar) === 0)?.end ?? null;
    const kept =
      ownEnd !== null && now.endsAt !== null && compare(ownEnd, now.endsAt, calendar) === 0 ? now.endsAt : null;
    const older = ownEntries.filter((e) => compare(e.start, deletedStart, calendar) < 0).at(-1);
    const staysAggregate =
      older?.anchor.snapshot.features.find((f) => f.id === featureId)?.kind === FEATURE_KIND.Leaf &&
      insideAny(deletedStart, aggregateRecordIntervals(afterIndex, featureId), calendar);
    return {
      kind: 'previous-continues',
      endChange: was.kind === 'present' && !same ? { before: beforeEnd, after: now.endsAt } : null,
      keptEnd: kept,
      ...(staysAggregate ? { staysAggregate } : {}),
    };
  }
  // 消した年には存在しない。削除の前後で、存在する年がどう変わるかを比べる。
  const existedIn = displayedIntervals(beforeIndex, featureId);
  const existsIn = displayedIntervals(afterIndex, featureId);
  const lost = mergeIntervals(subtractIntervals(existedIn, existsIn, calendar), calendar);
  const gained = mergeIntervals(subtractIntervals(existsIn, existedIn, calendar), calendar);
  // 存在しない理由は、**消した年**で取得する。`now.cause` は使わない。`ended` の理由は最後に存在しなくなった
  // 年のもので、その年と消した年の間に記録の途切れがあると、別の年の理由（「下位領域が存在しないので」）を
  // 返してしまう。
  const cause = displayAbsenceCauseAt(afterIndex, featureId, deletedStart);
  if (lost.length === 0 && gained.length === 0) return { kind: 'unchanged', cause };
  if (existsIn.length === 0) return { kind: 'gone' };
  if (was.kind === 'present') {
    if (now.kind === 'ended') {
      return cause === null
        ? { kind: 'absent', reappearsAt: now.reappearsAt }
        : { kind: 'absent-by-reading', cause, reappearsAt: now.reappearsAt };
    }
    if (now.kind === 'not-yet') {
      if (cause !== null) return { kind: 'absent-by-reading', cause, reappearsAt: now.startsAt };
      // 「最初の記録なので」と言えるのは、消す錨より前に、この地物を載せた錨が無いときだけ。
      const earlier = ownEntries.some(
        (e) =>
          compare(e.start, deletedStart, calendar) < 0 && e.anchor.snapshot.features.some((f) => f.id === featureId),
      );
      if (!earlier) return { kind: 'starts-later', startsAt: now.startsAt };
    }
  }
  return { kind: 'changed', lost, gained };
}
