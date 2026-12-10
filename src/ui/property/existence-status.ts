// UI layer (素性欄 / 時刻レール): **いま見ている年に、選んでいる地物がどういう状態か**
// （増分 7 の手直し 2 回目 / 司令塔の決定 (12)・設計適合 指摘 5・GPT #5・バグ狩り 2-3）。
//
// 「この年に終わったことにする」を押した直後（その年を見たまま）、地物はその年には居ない。
// それを「見つかりません」「この年にはまだありません」と言うと、押した操作が失敗したように
// 読める。居ない理由は 2 つあり、言い方が違う:
//   - まだ始まっていない（最初の錨より前）     → 「○○年から始まります」
//   - もう終わっている（終わりを打った年以後）   → 「○○年で終わっています」
//     （後の年の錨で再び現れるなら、その年も言う）
// 居る年でも、いま居る区間に終わりが打たれていれば「○○年で終わります」と言う（GPT #5:
// 終わりの年を「最初に終わりのある錨」から引いていたので、過去の終了・後の再登場・終了より
// 前の年を区別していなかった）。
//
// 材料は **画面に出している系列**（自分の系列、または親から選り分ける系列）で、地物が居る
// 錨だけを区間として数える（錨が効くのは自分の終わりか次の錨の始まりの早いほうまで）。
// 素性欄と時刻レールの見出しが同じ 1 本から決める（教訓 5.29）。純粋。

import { resolveAt, type AnchorSeries } from '../../domain/anchor-series';
import type { Feature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';

export type ExistenceStatus =
  | { readonly kind: 'present'; readonly endsAt: TimePoint | null }
  | { readonly kind: 'not-yet'; readonly startsAt: TimePoint }
  | { readonly kind: 'ended'; readonly endedAt: TimePoint; readonly reappearsAt: TimePoint | null }
  | { readonly kind: 'unknown' };

interface Interval {
  readonly start: TimePoint;
  readonly end: TimePoint | null;
}

function intervalsOf(series: AnchorSeries, featureId: FeatureId, calendar: Calendar): Interval[] {
  const out: { start: TimePoint; end: TimePoint | null }[] = [];
  const entries = series.entries;
  entries.forEach((entry, i) => {
    if (!entry.anchor.snapshot.features.some((f) => f.id === featureId)) return;
    const next = entries[i + 1];
    let end: TimePoint | null = entry.end;
    if (next !== undefined && (end === null || compare(next.start, end, calendar) < 0)) {
      end = next.start;
    }
    const last = out[out.length - 1];
    if (last !== undefined && last.end !== null && compare(last.end, entry.start, calendar) === 0) {
      last.end = end;
      return;
    }
    out.push({ start: entry.start, end });
  });
  return out;
}

/** `at` の年に、`featureId` が `series` の上でどういう状態か。 */
export function existenceStatusAt(
  series: AnchorSeries | null,
  featureId: FeatureId | null,
  at: TimePoint,
  calendar: Calendar,
): ExistenceStatus {
  if (series === null || featureId === null) return { kind: 'unknown' };
  const intervals = intervalsOf(series, featureId, calendar);
  if (intervals.length === 0) return { kind: 'unknown' };
  for (const iv of intervals) {
    const started = compare(iv.start, at, calendar) <= 0;
    const notEnded = iv.end === null || compare(at, iv.end, calendar) < 0;
    if (started && notEnded) return { kind: 'present', endsAt: iv.end };
  }
  let endedAt: TimePoint | null = null;
  let reappearsAt: TimePoint | null = null;
  for (const iv of intervals) {
    if (iv.end !== null && compare(iv.end, at, calendar) <= 0) endedAt = iv.end;
    if (reappearsAt === null && compare(iv.start, at, calendar) > 0) reappearsAt = iv.start;
  }
  if (endedAt !== null) return { kind: 'ended', endedAt, reappearsAt };
  const first = intervals[0];
  return first === undefined ? { kind: 'unknown' } : { kind: 'not-yet', startsAt: first.start };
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
 * 消した後の系列が分からない（空打ちが断られた）ときは null。呼び手は「続く」とも「消える」とも言わない
 * （既定の文へ落とすと、分からないのに「1 つ前の姿が続く」と言ってしまう）。純粋。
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

export function anchorDeleteOutcomeOf(
  before: AnchorSeries | null,
  after: AnchorSeries | null,
  featureId: FeatureId,
  deletedStart: TimePoint,
  calendar: Calendar,
): AnchorDeleteOutcome | null {
  if (after === null) return null;
  const now = existenceStatusAt(after, featureId, deletedStart, calendar);
  switch (now.kind) {
    case 'not-yet':
      return { kind: 'starts-later', startsAt: now.startsAt };
    case 'ended':
      return { kind: 'absent', reappearsAt: now.reappearsAt };
    case 'present': {
      const was = existenceStatusAt(before, featureId, deletedStart, calendar);
      const beforeEnd = was.kind === 'present' ? was.endsAt : null;
      const same =
        beforeEnd === null || now.endsAt === null
          ? beforeEnd === now.endsAt
          : compare(beforeEnd, now.endsAt, calendar) === 0;
      // 消す錨そのものに打たれていた終わり（次の錨で区切られていただけなら null）。
      const deletedEntry = before === null ? null : resolveAt(before, deletedStart, calendar);
      const ownEnd = deletedEntry?.kind === 'present' ? deletedEntry.entry.end : null;
      const kept =
        ownEnd !== null && now.endsAt !== null && compare(ownEnd, now.endsAt, calendar) === 0 ? ownEnd : null;
      return {
        kind: 'previous-continues',
        endChange: was.kind === 'present' && !same ? { before: beforeEnd, after: now.endsAt } : null,
        keptEnd: kept,
      };
    }
    case 'unknown':
    default:
      // 系列はあるのに、どの錨にもこの地物が載っていない ＝ どの年にも存在しなくなる。
      return { kind: 'gone' };
  }
}

const NO_ENTRIES: AnchorSeries = { entries: [] };

/**
 * 錨を消す確定の空打ちの前後の記録 `before`・`after` から、{@link anchorDeleteOutcomeOf} を引く（素性欄の錨の表と
 * 時刻レールの右クリックの、錨を消す前の板が使う）。持ち主の載る錨が 1 本も残らない歴史は確定が丸ごと落とす
 * （`domain/editing/ownerless-history.ts`。H4）ので、消した後に自分の歴史が無ければ、どの年にも存在しなくなる。
 */
export function anchorDeleteOutcomeAcross(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  featureId: FeatureId,
  deletedStart: TimePoint,
  calendar: Calendar,
): AnchorDeleteOutcome | null {
  const ownSeries = (histories: readonly FeatureHistory[]): AnchorSeries | null =>
    histories.find((h) => h.featureId === featureId)?.series ?? null;
  return anchorDeleteOutcomeOf(ownSeries(before), ownSeries(after) ?? NO_ENTRIES, featureId, deletedStart, calendar);
}
