// 選んでいる地物が、見ている年に存在するか、しないならなぜかを求める。右サイドバーと時間軸の
// 見出しが使う。
//
// 歴史の錨でなく、存在する期間（`displayedIntervals`）から決める。下位領域の無い年の集約地物や、
// 上位領域がまだ始まっていない年の直轄領は、歴史の錨があっても存在しない。このときは理由を
// `cause` に入れ、「終わっています」とは言わないようにする。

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
 * `cause` と `endCause` は、歴史の錨があるのに存在しない理由（`recordedAbsenceCauseAt`）。
 * 歴史の錨の終わりや途切れで存在しないなら null。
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

/** `featureId` が `at` にどういう状態か。`index` は存在する期間の索引。 */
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
 * 存在しない年の大まかな区別。存在する年と、分からないときは null。
 *
 * - `not-yet`: 最初に存在する年より古い。
 * - `ended`: 終了年か、記録の途切れで終わった後。
 * - `unrecorded`: 歴史の錨はあるのに存在しない、最初に存在する年より新しい年。
 *   どの年にも存在しない地物も含む。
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
 * 存在しない年に、地物の名前などを引くための記録。その年より古い最後の記録、無ければ最初の記録。
 * どこにも無ければ undefined。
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
 * 歴史の錨を消した後、その年にこの地物がどうなるか。消す前の確認に使う。
 *
 * 1 つ前の記録が続くとは限らないので、削除の前後で存在する期間を求めて比べる
 * （{@link existenceStatusAt}）。後だけを見ると、もともと存在しない年について、
 * 事実と違う文になる。
 *
 * - `previous-continues`: 1 つ前の姿が続く。消す記録の終わりを引き継ぐなら `keptEnd`、
 *   終わりが変わるなら `endChange` に前後の終わり。1 つ前は 1 枚の面なのに、下位領域があるので
 *   集約地物のままなら `staysAggregate`。形は続かない。
 * - `unchanged`: 消す前からその年に存在せず、存在する期間も変わらない。`cause` は歴史の
 *   錨があるのに存在しない理由で、歴史の錨が無い年なら null。
 * - `gone`: どの年にも存在しなくなる。
 * - `starts-later`: 最初の記録を消すので、`startsAt` に始まるようになる。
 * - `absent`: 1 つ前の記録が先に終わっているので、その年から存在しない。`reappearsAt` で再び
 *   現れる。
 * - `absent-by-reading`: 1 つ前の姿では、歴史の錨があっても存在しない（`cause`）。
 *   `reappearsAt` で再び現れる。
 * - `changed`: それ以外。存在しなくなる期間 `lost` と、存在するようになる期間
 *   `gained` をそのまま言う。
 *
 * 消した後の記録を求められないときは、呼び手が結果を null にし、続くとも消えるとも言わない。
 */
export type AnchorDeleteOutcome =
  | {
      readonly kind: 'previous-continues';
      readonly endChange: { readonly before: TimePoint | null; readonly after: TimePoint | null } | null;
      /** 削除する記録に設定されていた終わりを、1 つ前の記録がそのまま引き継いだ。 */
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
 * 削除の確定を試した前後の記録から求める。地物の載る歴史の錨が 1 本も残らない系列は、
 * 確定で丸ごと消えるので、`after` に系列が無ければ、どの年にも存在しなくなる。`beforeIndex` を
 * 省略すると、その場で作る。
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
    // 削除する歴史の錨そのものに設定されていた終わり（次の歴史の錨で区切られていただけなら null）。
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
  // 理由は、削除した年で取得する。`now.cause` は最後に存在しなくなった年の理由なので、間に記録の
  // 途切れがあると、別の年の理由を返してしまう。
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
      // 「最初の記録なので」と表示できるのは、削除する歴史の錨より前に、この地物を含む歴史の錨が
      // 無いときだけ。
      const earlier = ownEntries.some(
        (e) =>
          compare(e.start, deletedStart, calendar) < 0 && e.anchor.snapshot.features.some((f) => f.id === featureId),
      );
      if (!earlier) return { kind: 'starts-later', startsAt: now.startsAt };
    }
  }
  return { kind: 'changed', lost, gained };
}
