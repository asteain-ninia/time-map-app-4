// 右の欄の［保存］の結果メッセージ（B172）。保存の操作名は変更した欄に合わせてあるが
// （`edit-label.ts`）、錨が増えたかどうかは文に表示されていなかった。保存前後の **ルート** を
// 比べて、その年の錨が新しく作られたときだけ、結果の文の後ろに「この年に錨を作りました」を続ける。
// 取り消し時の文は操作名だけにする（変えない）。
import type { AnchorId, FeatureId } from '../../domain/ids';
import { findHistoryIn } from '../../domain/editing/containing-history';
import type { DomainProject } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { compare as compareTimePoints } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { commandLabelJa, RESULT_STRINGS } from '../shell/command-result';
import { SENTENCE_END } from '../shell/strings';
import { formatThisTime } from '../timeline/time-display';

/**
 * その地物の歴史の錨（自分の系列。記録の置き場は自分の系列だけ＝技術方針 §6.15）に、その時刻ちょうどに
 * 始まる錨があるか。保存ボタンの出し分け（上書きか新設か）と、保存の結果の文がこれを使う。
 */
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
  /** 確定したコマンドの label（変えた欄の操作名）。 */
  readonly label: string | null | undefined;
}

/**
 * 右の欄の［保存］のあと、画面の一番下の行に表示する文。保存前はその年に錨が無く、
 * 保存後にはあるときだけ「この年に錨を作りました」を続けて表示する（推測せず、保存前後の根にある錨の
 * 並びで判定する）。
 */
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
