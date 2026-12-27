// UI layer (property): 地物の「続く」行の文と、存在しない年の見出しの文を、存在する区間から 1 本で作る
// （バグ狩り 2026-11-08-4 の 1-7。問 2 の段 Q2-2）。
//
// 右の欄（`PropertyPanel` の「続く」）と詳細のパネルが **同じ文** を出すための 1 本。以前は右の欄が
// 自分で組み、パネルは飾りの属性（開始年・終了年）を出していたので、終わらせた地物でもパネルだけ
// 「終了年 9999年」と言った（教訓 5.44）。
//
// 区間は `domain/hierarchy/existence.ts` の `existenceIntervals`（地図・一覧と同じ読み取り）を呼び手が引いて渡す。
// 歴史の錨の並びから区間を数えない（下位領域が 1 つも存在しない年の集約地物を「続く」と言ってしまう）。

import type { TimeInterval } from '../../domain/affiliation/series-intervals';

import { formatTimePoint } from '../timeline/time-display';

import type { ExistenceStatus } from './existence-status';
import { PROPERTY_STRINGS } from './messages';

/**
 * 「0年 → 2000年、3000年 → 継続中」のように、存在しない期間を隠さず 1 行にする。`intervals` はその地物が存在する
 * 区間（古い順）。どの年にも存在しなければ `undefined` を返す（行ごと表示しない）。
 */
export function existenceLabelOf(intervals: readonly TimeInterval[]): string | undefined {
  if (intervals.length === 0) return undefined;
  return intervals
    .map((run) => {
      const end = run.end === null ? PROPERTY_STRINGS.existenceOpenEnd : formatTimePoint(run.end);
      return `${formatTimePoint(run.start)} → ${end}`;
    })
    .join(PROPERTY_STRINGS.existenceRunSeparator);
}

/**
 * 選択中の地物が、いま見ている年に存在しない理由の文言（右の欄の見出しの下に表示する）。存在する年と、状態が
 * 分からないときは null。終了年で終わった場合や最初の歴史の錨より前の場合は従来どおりの文言とする。
 * 歴史の錨はあるのに読み取りで存在しない年（`cause` がある）は、理由を示す文言にする（終了年が書かれていないのに
 * 「終わっています」とは表示しない）。
 */
export function absentStateText(status: ExistenceStatus): string | null {
  switch (status.kind) {
    case 'ended': {
      const endedAt = formatTimePoint(status.endedAt);
      const reappears = status.reappearsAt === null ? null : formatTimePoint(status.reappearsAt);
      if (status.cause === null) {
        return reappears === null
          ? PROPERTY_STRINGS.endHereState(endedAt)
          : PROPERTY_STRINGS.endHereStateReappears(endedAt, reappears);
      }
      const cause = PROPERTY_STRINGS.derivedAbsenceCause(status.cause, false);
      return reappears === null
        ? PROPERTY_STRINGS.derivedEndedState(cause, endedAt)
        : PROPERTY_STRINGS.derivedEndedStateReappears(cause, endedAt, reappears);
    }
    case 'not-yet': {
      const startsAt = formatTimePoint(status.startsAt);
      return status.cause === null
        ? PROPERTY_STRINGS.notYetState(startsAt)
        : PROPERTY_STRINGS.derivedNotYetState(PROPERTY_STRINGS.derivedAbsenceCause(status.cause, false), startsAt);
    }
    case 'never':
      return status.cause === null
        ? PROPERTY_STRINGS.neverState
        : PROPERTY_STRINGS.derivedNeverState(PROPERTY_STRINGS.derivedAbsenceCause(status.cause, false));
    case 'present':
    case 'unknown':
    default:
      return null;
  }
}

/**
 * 存在する年に、現在の区間がいつ終わるかの文言（［○年で終了する］の隣）。終わりがなければ null。
 * 終了年で終わるなら「○年で終わります」、終了年がないまま読み取りで存在しなくなるなら理由を
 * 表示する。
 */
export function upcomingEndText(status: ExistenceStatus): string | null {
  if (status.kind !== 'present' || status.endsAt === null) return null;
  const endsAt = formatTimePoint(status.endsAt);
  return status.endCause === null
    ? PROPERTY_STRINGS.endHereFuture(endsAt)
    : PROPERTY_STRINGS.derivedEndFuture(PROPERTY_STRINGS.derivedAbsenceCause(status.endCause, true), endsAt);
}
