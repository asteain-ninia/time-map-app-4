// UI layer (素性欄 / 時刻レール): **いま見ている年に、選んでいる地物がどういう状態か**
// （増分 7 の手直し 2 回目 / 司令塔の決定 (12)・設計適合 指摘 5・GPT #5・バグ狩り 2-3）。
//
// 「この年に終わったことにする」を押した直後（その年を見たまま）、地物はその年には居ない。
// それを「見つかりません」「この年にはまだありません」と言うと、押した操作が失敗したように
// 読める。居ない理由は 2 つあり、言い方が違う:
//   - まだ始まっていない（最初に存在する年より前）   → 「○○年から始まります」
//   - もう終わっている（終わりを打った年以後）       → 「○○年で終わっています」
//     （後の年に再び現れるなら、その年も言う）
// 居る年でも、いま居る区間に終わりが打たれていれば「○○年で終わります」と言う（GPT #5:
// 終わりの年を「最初に終わりのある錨」から引いていたので、過去の終了・後の再登場・終了より
// 前の年を区別していなかった）。
//
// 材料は **その地物が存在する区間**（`domain/hierarchy/existence.ts` の `existenceIntervals`。地図・一覧と同じ
// 読み取り）で、歴史の錨をじかに歩かない（問 2 の段 Q2-2）。下位領域が 1 つも存在しない年の集約地物と、上位領域が
// 集約地物として存在しない年の直轄領は、歴史の錨があっても存在しないので、その年は理由（`cause`）を付けて答える
// （終了年が書かれていないのに「終わっています」と言わないため）。素性欄と時刻レールの見出しが同じ 1 本から決める
// （教訓 5.29）。純粋。

import type { AnchorSeries } from '../../domain/anchor-series';
import type { Feature } from '../../domain/feature';
import {
  existenceIndexOf,
  existenceIntervals,
  recordedAbsenceCauseAt,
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

/** `at` の年に、`featureId` がどういう状態か。`index` は記録 1 式の索引（画面では `liveExistenceIndex`）。 */
export function existenceStatusAt(
  index: ExistenceIndex | null,
  featureId: FeatureId | null,
  at: TimePoint,
): ExistenceStatus {
  if (index === null || featureId === null) return { kind: 'unknown' };
  const calendar = index.calendar;
  const intervals = existenceIntervals(index, featureId);
  if (intervals.length === 0) {
    return index.spansOf.has(featureId)
      ? { kind: 'never', cause: recordedAbsenceCauseAt(index, featureId, at) }
      : { kind: 'unknown' };
  }
  for (const iv of intervals) {
    const started = compare(iv.start, at, calendar) <= 0;
    const notEnded = iv.end === null || compare(at, iv.end, calendar) < 0;
    if (started && notEnded) {
      return {
        kind: 'present',
        endsAt: iv.end,
        endCause: iv.end === null ? null : recordedAbsenceCauseAt(index, featureId, iv.end),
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
    return { kind: 'ended', endedAt, reappearsAt, cause: recordedAbsenceCauseAt(index, featureId, endedAt) };
  }
  const first = intervals[0];
  return first === undefined
    ? { kind: 'unknown' }
    : { kind: 'not-yet', startsAt: first.start, cause: recordedAbsenceCauseAt(index, featureId, at) };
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
 * **存在しない年に、選んでいる地物をどの姿で名指すか**（B26 / 司令塔の決定 (12)）。その年より前の
 * 最後の姿、無ければ最初の姿。素性欄の見出しと、年を動かしたときの状態行の文が同じ 1 本から
 * 引く（教訓 5.29）。どの錨にも載っていなければ undefined。純粋。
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
 * **錨を消したあと、消した錨の年にこの地物がどうなるか**（バグ狩り 2026-11-08 の 4 回目 1-3）。
 *
 * 錨を消す前の板は「この年からは、1 つ前の記録の姿がそのまま続く」と必ず言っていた。最初の錨には
 * 1 つ前の記録が無いので、消すと次の錨の年まで地物が存在しなくなる（FR-54「最初の錨の開始時刻が
 * 存在開始」のとおりで、動きは正しい）。1 つ前の記録に終わりが打たれていて隙間がある錨も同じで、
 * 消した年から次の記録までは存在しない。文は錨の順番からではなく、**消した後の系列**（確定と同じ
 * 組み立ての空打ちの結果）から決める。
 *
 * - `previous-continues` … 1 つ前の記録の姿が続く。消す記録に終わりがあって、1 つ前の記録がそれを引き継ぐ
 *   （B175。所有者の裁定 2026-11-08）ときは `keptEnd` にその終わり。終わりの年が変わるときは `endChange` に
 *   前後の終わり（1 つ前の記録が先に終わっていて消す記録の区間が居なくなる形は `absent` 側）。
 * - `starts-later` … 消した錨より前に記録が無い。地物は `startsAt` から始まるようになる。
 * - `absent` … 1 つ前の記録が先に終わっている。消した年からは存在せず、`reappearsAt` で再び現れる。
 * - `gone` … 消した後の系列のどの錨にもこの地物が載っていない（地物を載せている最後の錨を消した。
 *   GPT の審査 1: 0 年が空・2000 年に地物・3000 年が空の系列で 2000 年を消す形）。どの年にも存在しなくなる。
 * 「存在する」は、消した後の記録から読み取る（{@link existenceStatusAt}。消した年に歴史の錨が残っていても、下位領域の
 * 無い集約地物なら `absent`・`starts-later`・`gone` のどれかになる）。空打ちが断られて消した後の記録が分からないとき、
 * 呼び手は結果を null にして「続く」とも「消える」とも言わない（既定の文へ落とすと、分からないのに「1 つ前の姿が
 * 続く」と言ってしまう）。純粋。
 */
export type AnchorDeleteOutcome =
  | {
      readonly kind: 'previous-continues';
      readonly endChange: { readonly before: TimePoint | null; readonly after: TimePoint | null } | null;
      /** 消す記録に打たれていた終わりを、1 つ前の記録がそのまま引き継いだ（B175）。 */
      readonly keptEnd: TimePoint | null;
    }
  | { readonly kind: 'starts-later'; readonly startsAt: TimePoint }
  | { readonly kind: 'absent'; readonly reappearsAt: TimePoint | null }
  | { readonly kind: 'gone' };

/**
 * 錨を消す確定の空打ちの前後の記録 `before`・`after` から引く（素性欄の錨の表と時刻レールの右クリックの、錨を消す前の
 * 板が使う）。持ち主の載る錨が 1 本も残らない歴史は確定が丸ごと落とす（`domain/editing/ownerless-history.ts`。H4）ので、
 * 消した後に自分の歴史が無ければ、どの年にも存在しなくなる。消した後の記録に歴史の錨が残っていても、どの年にも
 * 存在しなくなるなら同じ（`gone`）。
 */
export function anchorDeleteOutcomeAcross(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  featureId: FeatureId,
  deletedStart: TimePoint,
  calendar: Calendar,
): AnchorDeleteOutcome {
  const now = existenceStatusAt(existenceIndexOf(after, calendar), featureId, deletedStart);
  switch (now.kind) {
    case 'not-yet':
      return { kind: 'starts-later', startsAt: now.startsAt };
    case 'ended':
      return { kind: 'absent', reappearsAt: now.reappearsAt };
    case 'present': {
      const was = existenceStatusAt(existenceIndexOf(before, calendar), featureId, deletedStart);
      const beforeEnd = was.kind === 'present' ? was.endsAt : null;
      const same =
        beforeEnd === null || now.endsAt === null
          ? beforeEnd === now.endsAt
          : compare(beforeEnd, now.endsAt, calendar) === 0;
      // 消す錨そのものに打たれていた終わり（次の錨で区切られていただけなら null）。
      const ownEnd =
        before
          .find((h) => h.featureId === featureId)
          ?.series.entries.find((e) => compare(e.start, deletedStart, calendar) === 0)?.end ?? null;
      const kept =
        ownEnd !== null && now.endsAt !== null && compare(ownEnd, now.endsAt, calendar) === 0 ? ownEnd : null;
      return {
        kind: 'previous-continues',
        endChange: was.kind === 'present' && !same ? { before: beforeEnd, after: now.endsAt } : null,
        keptEnd: kept,
      };
    }
    case 'never':
    case 'unknown':
    default:
      // どの錨にもこの地物が載っていない・載っていてもどの年にも存在しない ＝ どの年にも存在しなくなる。
      return { kind: 'gone' };
  }
}
