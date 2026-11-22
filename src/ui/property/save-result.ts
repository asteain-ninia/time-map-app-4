// 右の欄の［保存］の結果の文（B172）。保存の操作名は変えた欄に合わせてあり（`edit-label.ts`）、
// 錨が増えたかは文に出ていなかった。**保存の前後の根を比べて**、その年の錨が新しくできたときだけ、
// 結果の文の後ろに「この年に錨を作りました」を続ける。取り消しの文は操作名だけで言う（変えない）。
import type { FeatureId } from '../../domain/ids';
import { findHistoryContaining } from '../../domain/editing/apply-proposal';
import type { DomainProject } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { compare as compareTimePoints } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { commandLabelJa, RESULT_STRINGS } from '../shell/command-result';
import { SENTENCE_END } from '../shell/strings';

/**
 * その時刻ちょうどに錨があるか。**編集が実際に書き込まれる系列**をドメインと同じ
 * `findHistoryContaining` で引いて判定する（集約地物の下位領域は上位領域の系列に書かれる。
 * 設計書 §C.6 / 教訓 5.30 単一真実源）。保存ボタンの出し分け（上書きか新設か）と、保存の結果の文が
 * これを使う。
 */
export function anchorStartsAt(
  root: DomainProject,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): boolean {
  const found = findHistoryContaining(root, featureId, at, calendar);
  if (found === undefined) return false;
  return found.history.series.entries.some((e) => compareTimePoints(e.start, at, calendar) === 0);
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
 * 右の欄の［保存］のあと、画面の一番下の行に出す文。保存の前にはその年の錨が無く、後にはあるときだけ
 * 「この年に錨を作りました」を続ける（推し量らず、前後の根の錨の系列で決める）。
 */
export function propertySaveResultText(input: PropertySaveResultInput): string {
  const done = RESULT_STRINGS.done(commandLabelJa(input.label));
  const created =
    !anchorStartsAt(input.before, input.featureId, input.at, input.calendar) &&
    anchorStartsAt(input.after, input.featureId, input.at, input.calendar);
  return created ? `${done}${SENTENCE_END}${RESULT_STRINGS.anchorCreatedHere}` : done;
}
