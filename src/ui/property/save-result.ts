// ［保存］の結果の文。保存の前後の記録を比べ、その年の歴史の錨が新しくできたときだけ、
// 「この年に錨を作りました」を続ける。
import type { AnchorId, FeatureId } from '../../domain/ids';
import { findHistoryIn } from '../../domain/editing/containing-history';
import type { DomainProject } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { compare as compareTimePoints } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { commandLabelJa, RESULT_STRINGS } from '../shell/command-result';
import { SENTENCE_END } from '../shell/strings';
import { formatThisTime } from '../timeline/time-display';

/** その地物の系列に、`at` ちょうどに始まる歴史の錨があるか。 */
export function anchorStartsAt(
  root: DomainProject,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): boolean {
  return anchorIdStartingAt(root, featureId, at, calendar) !== null;
}

/** 指定地物のその時刻にちょうど始まる錨の番号（なければ null）。 */
export function anchorIdStartingAt(
  root: DomainProject,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): AnchorId | null {
  const found = findHistoryIn(root.histories, featureId);
  return found?.history.series.entries.find((e) => compareTimePoints(e.start, at, calendar) === 0)?.anchor.id ?? null;
}

export interface PropertySaveResultInput {
  /** 保存の前の根。 */
  readonly before: DomainProject;
  /** 保存の後の根（自動配色を合わせた確定のあと）。 */
  readonly after: DomainProject;
  readonly featureId: FeatureId;
  /** 保存した年（編集の時刻）。 */
  readonly at: TimePoint;
  readonly calendar: Calendar;
  /** 確定したコマンドの名前（変えた欄の操作の名前）。 */
  readonly label: string | null | undefined;
}

/** ［保存］の後に、ステータスバーに出す文。 */
export function propertySaveResultText(input: PropertySaveResultInput): string {
  const done = RESULT_STRINGS.done(commandLabelJa(input.label));
  const created = anchorCreatedText(input);
  return created === null ? done : `${done}${SENTENCE_END}${created}`;
}

/** 保存でその年の錨が新しくできたことを言う文（できていなければ null）。 */
export function anchorCreatedText(input: Omit<PropertySaveResultInput, 'label'>): string | null {
  return !anchorStartsAt(input.before, input.featureId, input.at, input.calendar) &&
    anchorStartsAt(input.after, input.featureId, input.at, input.calendar)
    ? RESULT_STRINGS.anchorCreatedHere(formatThisTime(input.at))
    : null;
}
