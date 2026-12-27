// UI layer (U21 / timeline): 年月日の入力欄（右サイドバーの、歴史の錨の開始と終了。FR-70）。
//
// 値は持たない。打った内容（{@link YmdDraft}）は呼ぶ側の下書きに入り、［保存］で確定する（B29）。ここで値を抱えると、
// 打ったまま別の地物を選んだときに、誰も気付かずに消える。読み方と断りの文は `ymd-draft.ts` の 1 本を使う。

import type { YmdDraft } from './ymd-draft';
import { EMPTY_YMD_DRAFT } from './ymd-draft';
import { YMD_INPUT_TEXT } from './strings';

export interface YearMonthDayInputProps {
  /** 欄の見出し（「開始」「終了」）。 */
  readonly title: string;
  /**
   * 入力された内容。null は「継続中」（{@link openEnded} のある欄だけ）。日付の欄は空では押せず、［終了を指定］を
   * 押すまで具体的な日付にならない（存在しない終了日を作らない。F2）。
   */
  readonly value: YmdDraft | null;
  readonly onChange: (next: YmdDraft | null) => void;
  /** 欄の下に出す断り（読めない年など）。 */
  readonly error: string | null;
  /** 「継続中」を選べる欄の文字。 */
  readonly openEnded?: { readonly state: string; readonly specify: string; readonly clear: string };
  /** 中の部品の testid の頭。 */
  readonly testId: string;
}

export function YearMonthDayInput(props: YearMonthDayInputProps): JSX.Element {
  const { title, value, onChange, error, openEnded, testId } = props;
  const open = value === null;
  const draft = value ?? EMPTY_YMD_DRAFT;
  const patch = (next: Partial<YmdDraft>): void => onChange({ ...draft, ...next });

  return (
    <div className="ymd-input" data-testid={testId}>
      <div className="ymd-input__title">{title}</div>
      <div className="ymd-input__fields">
        <label className="ymd-input__field">
          <span>{YMD_INPUT_TEXT.yearCaption}</span>
          <input
            type="number"
            aria-label={YMD_INPUT_TEXT.yearLabel(title)}
            data-testid={`${testId}-year`}
            value={draft.yearText}
            disabled={open}
            onChange={(e) => patch({ yearText: e.target.value })}
          />
        </label>

        <label className="ymd-input__field">
          <span>{YMD_INPUT_TEXT.monthCaption}</span>
          <input
            type="number"
            aria-label={YMD_INPUT_TEXT.monthLabel(title)}
            data-testid={`${testId}-month`}
            value={draft.monthText}
            disabled={open || !draft.monthSpecified}
            onChange={(e) => patch({ monthText: e.target.value })}
          />
          <button
            type="button"
            aria-pressed={!draft.monthSpecified}
            aria-label={YMD_INPUT_TEXT.monthUnsetLabel(title)}
            data-testid={`${testId}-month-toggle`}
            disabled={open}
            onClick={() =>
              patch(
                draft.monthSpecified
                  ? { monthSpecified: false, daySpecified: false }
                  : { monthSpecified: true },
              )
            }
          >
            {draft.monthSpecified ? YMD_INPUT_TEXT.specified : YMD_INPUT_TEXT.unspecified}
          </button>
        </label>

        <label className="ymd-input__field">
          <span>{YMD_INPUT_TEXT.dayCaption}</span>
          <input
            type="number"
            aria-label={YMD_INPUT_TEXT.dayLabel(title)}
            data-testid={`${testId}-day`}
            value={draft.dayText}
            disabled={open || !draft.monthSpecified || !draft.daySpecified}
            onChange={(e) => patch({ dayText: e.target.value })}
          />
          <button
            type="button"
            aria-pressed={!draft.daySpecified}
            aria-label={YMD_INPUT_TEXT.dayUnsetLabel(title)}
            data-testid={`${testId}-day-toggle`}
            disabled={open || !draft.monthSpecified}
            onClick={() => patch({ daySpecified: !draft.daySpecified })}
          >
            {draft.daySpecified ? YMD_INPUT_TEXT.specified : YMD_INPUT_TEXT.unspecified}
          </button>
        </label>
      </div>

      {open && openEnded !== undefined && (
        <div className="ymd-input__open" data-testid={`${testId}-open`}>
          {openEnded.state}
        </div>
      )}

      {error !== null && (
        <div className="ymd-input__error" role="alert" data-testid={`${testId}-error`}>
          {error}
        </div>
      )}

      {openEnded !== undefined && (
        <div className="ymd-input__actions">
          {open && (
            <button type="button" data-testid={`${testId}-specify`} onClick={() => onChange(EMPTY_YMD_DRAFT)}>
              {openEnded.specify}
            </button>
          )}
          {/* 継続中の間は押せない（押しても何も変わらない）。理由は title で読める。 */}
          <button
            type="button"
            data-testid={`${testId}-clear`}
            disabled={open}
            title={open ? YMD_INPUT_TEXT.alreadyOpenReason : undefined}
            onClick={() => onChange(null)}
          >
            {openEnded.clear}
          </button>
        </div>
      )}
    </div>
  );
}
