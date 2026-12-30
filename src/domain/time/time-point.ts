// ドメイン層（time）: TimePoint 値型とその生成ヘルパー。
//
// TimePoint は必須の年（整数。天文学的な規約により負の値をとる）と、任意の月および日を持つ。
// exactOptionalPropertyTypes のもとで `undefined` に頼るのではなく、月や日の未指定を明示的に
// 表現する（教訓 5.18）。粒度を判別子として持つため、0 や falsy な値を未指定と誤認しない。
//
// 教訓 5.16: 時刻の値はばらばらの年・月・日の数値ではなく、1 つのまとまった値として受け渡す。
// 以下の公開コンストラクタが TimePoint を生成する唯一の手段であり、一部の数値だけが単独の引数として
// 後続の API に漏れるのを防ぐ。

/**
 * TimePoint の粒度。月と日のうちどの項目が有効かを決める。
 *
 * - 'year': 年のみ指定（月日は未指定）。
 * - 'yearMonth': 年と月を指定（日は未指定）。
 * - 'yearMonthDay': 年・月・日をすべて指定。
 */
export type TimeGranularity = 'year' | 'yearMonth' | 'yearMonthDay';

/**
 * 作中時間軸上の 1 点の値。`granularity` を判別子とする判別可能ユニオン型とし、
 * 月や日の未指定を構造で表現する。`month?: number` のように `undefined` が有効な値と混同される形は
 * 採らない。
 */
export type TimeValue =
  | { readonly granularity: 'year'; readonly year: number }
  | { readonly granularity: 'yearMonth'; readonly year: number; readonly month: number }
  | {
      readonly granularity: 'yearMonthDay';
      readonly year: number;
      readonly month: number;
      readonly day: number;
    };

/**
 * 作中時間軸上の 1 点を表す型。歴史の錨の終わり（`anchor-series.ts` の `AnchorEnd`）は、下位領域も一緒に終わる印を持てる
 * ので、そのままでは渡せない。始まり・表示中の年・区間の端に使うときは `endTime` で時刻だけを取り出す。
 * {@link TimeValue} を受け取るのは、比べる・書き出すだけで時刻を返さない関数に限る。
 */
export type TimePoint = TimeValue & { readonly withChildren?: never };

/** 未指定の粒度を正規化するときに適用する既定の月と日。 */
export const DEFAULT_MONTH = 1;
export const DEFAULT_DAY = 1;

/** 年のみの TimePoint を生成する（月日は未指定）。 */
export function timePointYear(year: number): TimePoint {
  return { granularity: 'year', year };
}

/** 年と月の TimePoint を生成する（日は未指定）。 */
export function timePointYearMonth(year: number, month: number): TimePoint {
  return { granularity: 'yearMonth', year, month };
}

/** 年・月・日がそろった TimePoint を生成する。 */
export function timePointYearMonthDay(year: number, month: number, day: number): TimePoint {
  return { granularity: 'yearMonthDay', year, month, day };
}

/**
 * 年・月・日がすべて具体的な値で確定した時刻の型。TimePoint に既定値の補完を適用した結果であり、
 * denormalize が返す型でもある。往復一致はこの型に対して定義される。
 */
export interface CompleteTimePoint {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/**
 * 未指定の月日を暦の既定値（1 月 1 日）で補完し、TimePoint を CompleteTimePoint に変換する。
 * 既定値の補完はここだけで行い、normalize と往復一致の基準の両方がこの関数を通る（単一の真実源）。
 * 粒度ごとに明示的に補完するため、0 年などの値が既定値に置き換えられることはない（教訓 5.18）。
 */
export function complete(point: TimePoint): CompleteTimePoint {
  switch (point.granularity) {
    case 'year':
      return { year: point.year, month: DEFAULT_MONTH, day: DEFAULT_DAY };
    case 'yearMonth':
      return { year: point.year, month: point.month, day: DEFAULT_DAY };
    case 'yearMonthDay':
      return { year: point.year, month: point.month, day: point.day };
  }
}

/** CompleteTimePoint 同士の構造的な等価判定を行う。 */
export function completeEquals(a: CompleteTimePoint, b: CompleteTimePoint): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

/**
 * 時刻を年に切り捨てる（月日を捨てる）。年のみの時刻は実際に月日を持たないため逆変換は存在せず、
 * この操作は意図的に情報を失う（教訓 5.18: 未指定は値が無い状態であって既定値ではない）。
 *
 * 理由: タイムラインのスライダーはつまみの位置を日数単位の数値に変換するため、
 * 10,000 年分のスライダーを 1 回操作しただけで「5080年12月31日」のような時刻が生成されていた。
 * その時刻で編集を保存すると、利用者が選んでいない月日を持つ歴史の錨が書き込まれてしまう。
 * 数値が時刻に変換される唯一の場所であるスライダー側で年単位に丸めることで、これを防ぐ。
 * 編集の入口では使わない。利用者が月日を選んで表示している歴上点は、その日の歴史の錨になる。
 */
export function toYearPoint(point: TimePoint): TimePoint {
  return point.granularity === 'year' ? point : timePointYear(point.year);
}

/**
 * 年ちょうどであるかを判定する。粒度ではなく値で判定する。
 * 月日を既定値で補完した結果が 1 月 1 日であれば、その時刻は年の始まりを指している。
 */
export function isYearAligned(point: TimePoint): boolean {
  const c = complete(point);
  return c.month === 1 && c.day === 1;
}
