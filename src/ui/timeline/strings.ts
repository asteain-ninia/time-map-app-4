// 年月日の書き方と、入力欄の文。時間軸の文は `rail-strings.ts`。

/** 年月日の書き方。 */
export const TIME_DISPLAY_TEXT = {
  bceYear: (magnitude: number): string => `紀元前${magnitude}年`,
  ceYear: (magnitude: number): string => `${magnitude}年`,
  yearMonth: (year: string, month: number): string => `${year}${month}月`,
  yearMonthDay: (year: string, month: number, day: number): string => `${year}${month}月${day}日`,
  /** 年ちょうどの時点を、文の中で指す言い方。 */
  thisYear: 'この年',
  /** すぐ前の文で言った、年ちょうどの時点を指す言い方。 */
  thatYear: 'その年',
  /** 月日が無い理由の注記（読み取りの欄の `title`）。 */
  granularityYearNote: '月日は未指定です（指定された年のみ表示しています）',
  granularityYearMonthNote: '日は未指定です（指定された年月のみ表示しています）',
} as const;

/** 入力の誤り（`ymd-draft.ts` の `ymdErrorMessage`）。 */
export const YMD_ERROR_TEXT = {
  yearEmpty: '年を入力してください。',
  notInteger: '整数を入力してください。',
  yearOutOfRange: (max: string): string => `年は±${max}の範囲で入力してください。`,
  monthEmpty: '月を入力してください。',
  dayEmpty: '日を入力してください。',
  monthOutOfRange: '月は1〜12の範囲で入力してください。',
  dayOutOfRange: 'その月に存在しない日です。',
} as const;

/** 年月日の欄（`YearMonthDayInput.tsx`）。読み上げ名は「見出し 年」「見出し 月 未指定」の形。 */
export const YMD_INPUT_TEXT = {
  yearCaption: '年',
  monthCaption: '月',
  dayCaption: '日',
  yearLabel: (title: string): string => `${title} 年`,
  monthLabel: (title: string): string => `${title} 月`,
  monthUnsetLabel: (title: string): string => `${title} 月 未指定`,
  dayLabel: (title: string): string => `${title} 日`,
  dayUnsetLabel: (title: string): string => `${title} 日 未指定`,
  specified: '指定',
  unspecified: '未指定',
  /** 継続中を表示している間は［継続中にする］を押せない（押しても何も変わらない。1-2）。 */
  alreadyOpenReason: 'すでに継続中です。',
} as const;
