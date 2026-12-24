// 右サイドバーの未確定変更のうち、存続期間（選んでいる歴史の錨の開始・終了）の分（B29）。
//
// 名前や見た目と同じ 1 つの下書きに入れ、［保存］の 1 回で一緒に確定する。ここは純粋な読み取りだけを持つ:
// 欄の下の断り・保存の列の 1 行・保存に渡す操作は、全部 {@link readIntervalDraft} の同じ結果を使う
// （別々に読むと、画面が言うことと保存の結果が食い違う）。

import { changeStart, hasGapAfter, resolveAt, type AnchorEntry, type AnchorSeries } from '../../domain/anchor-series';
import type { AnchorId, FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { draftFromTimePoint, parseYmdDraft, ymdErrorMessage, type YmdDraft } from '../timeline/ymd-draft';

import type { IntervalBoundaryIntent, PropertyEditIntent, PropertyEditValues, PropertySaveStep } from './contracts';
import { propertyValuesEqual, rebasePropertyValues } from './edit-intent';
import { buildChangeStartIntent, buildSetEndIntent, intervalRejectionMessage } from './interval-edit';
import { PROPERTY_STRINGS, PROPERTY_TEXT } from './messages';

/** 存続期間の欄に打った内容。`end` の null は「継続中」。 */
export interface IntervalDraft {
  /** どの歴史の錨の存続期間か。 */
  readonly anchorId: AnchorId;
  readonly start: YmdDraft;
  readonly end: YmdDraft | null;
}

/** 右サイドバーの下書き。［保存］の 1 回で全部が確定し、捨てるときも一緒に捨てる。 */
export interface PropertyDraft {
  readonly values: PropertyEditValues;
  /** 編集する歴史の錨が決まらないときは null。 */
  readonly interval: IntervalDraft | null;
}

/** 確定済みの姿。`series` は、そのときの歴史の錨の並び。 */
export interface ConfirmedDraft extends PropertyDraft {
  readonly series: AnchorSeries | null;
}

/** 確定済みの歴史の錨から、欄の初めの値を作る。 */
export function intervalDraftOf(entry: AnchorEntry | null | undefined): IntervalDraft | null {
  if (entry === null || entry === undefined) return null;
  return {
    anchorId: entry.anchor.id,
    start: draftFromTimePoint(entry.start),
    end: entry.end === null ? null : draftFromTimePoint(entry.end),
  };
}

/** 同じ時点か（粒度まで同じ。500年 と 500年1月 は別の値として扱う＝粒度を落とす・上げる編集は変更）。 */
export function sameTimePoint(a: TimePoint | null, b: TimePoint | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.granularity !== b.granularity || a.year !== b.year) return false;
  if (a.granularity === 'year' || b.granularity === 'year') return true;
  if (a.month !== b.month) return false;
  return a.granularity !== 'yearMonthDay' || b.granularity !== 'yearMonthDay' || a.day === b.day;
}

/** ［終了を指定］を押しただけで、まだ何も打っていない欄か。値はまだ「継続中」のまま。 */
function isBlank(field: YmdDraft): boolean {
  return field.yearText.trim() === '' && !field.monthSpecified && !field.daySpecified;
}

/**
 * 2 つの欄が同じ値を言っているか。打ち方だけの違い（「500」と「0500」）と、継続中と空の欄は同じとみなす。
 * 継続中の錨の終わりを、打っていないのに書き換えない（F2）。
 */
function sameField(a: YmdDraft | null, b: YmdDraft | null, calendar: Calendar): boolean {
  const openA = a === null || isBlank(a);
  const openB = b === null || isBlank(b);
  // 終わりのある欄を空にしただけでは「継続中」にならない（読めない年として断る）。
  if (a === null || b === null) return openA && openB;
  if (
    a.yearText === b.yearText &&
    a.monthSpecified === b.monthSpecified &&
    a.daySpecified === b.daySpecified &&
    (!a.monthSpecified || a.monthText === b.monthText) &&
    (!a.daySpecified || a.dayText === b.dayText)
  ) {
    return true;
  }
  const pa = parseYmdDraft(a, calendar);
  const pb = parseYmdDraft(b, calendar);
  return pa.ok && pb.ok && sameTimePoint(pa.point, pb.point);
}

export function intervalDraftsEqual(a: IntervalDraft | null, b: IntervalDraft | null, calendar: Calendar): boolean {
  if (a === null || b === null) return a === b;
  return a.anchorId === b.anchorId && sameField(a.start, b.start, calendar) && sameField(a.end, b.end, calendar);
}

export function propertyDraftsEqual(a: PropertyDraft, b: PropertyDraft, calendar: Calendar): boolean {
  return propertyValuesEqual(a.values, b.values) && intervalDraftsEqual(a.interval, b.interval, calendar);
}

/** {@link rebaseIntervalDraft} の答え。 */
export interface RebasedInterval {
  readonly interval: IntervalDraft | null;
  /** 変えたのに移せなかった欄。 */
  readonly lostStart: boolean;
  readonly lostEnd: boolean;
  /** 変えた終了を、別の歴史の錨へ持ち越したか。 */
  readonly endMoved: boolean;
}

/**
 * `to` に出ている歴史の錨が、`from` の歴史の錨の期間を途中で分けてできた新しいもので、同じ終わりを受け継いでいるか。
 * 前からある歴史の錨は、終わりが同じでも当てはまらない（触っていない錨の年を変えない）。
 */
function inheritsEnd(from: ConfirmedDraft, to: ConfirmedDraft, calendar: Calendar): boolean {
  const entryIn = (draft: ConfirmedDraft, id: AnchorId | undefined): AnchorEntry | undefined =>
    draft.series?.entries.find((entry) => entry.anchor.id === id);
  const older = entryIn(from, from.interval?.anchorId);
  const newer = entryIn(to, to.interval?.anchorId);
  if (from.series === null || older === undefined || newer === undefined) return false;
  if (entryIn(from, newer.anchor.id) !== undefined) return false;
  const covering = resolveAt(from.series, newer.start, calendar);
  return covering.kind === 'present' && covering.entry === older && sameTimePoint(older.end, newer.end);
}

/**
 * 存続期間の入力を、新しい確定値の上へ移す。同じ歴史の錨なら、変えた欄だけを残す。編集していた期間が途中で分かれて、
 * 新しい歴史の錨が終わりを受け継いだときは、変えた終了だけを持ち越す（開始は歴史の錨ごとに違う）。
 * ほかの歴史の錨へは移さず、移せなかった欄を答える。
 */
export function rebaseIntervalDraft(
  draft: IntervalDraft | null,
  from: ConfirmedDraft,
  to: ConfirmedDraft,
  calendar: Calendar,
): RebasedInterval {
  const [f, t] = [from.interval, to.interval];
  const kept = { interval: t, lostStart: false, lostEnd: false, endMoved: false };
  if (draft === null || f === null) return kept;
  const startChanged = !sameField(draft.start, f.start, calendar);
  const endChanged = !sameField(draft.end, f.end, calendar);
  if (t === null) return { ...kept, lostStart: startChanged, lostEnd: endChanged };
  const sameAnchor = draft.anchorId === t.anchorId;
  const endMoved = !sameAnchor && endChanged && inheritsEnd(from, to, calendar);
  const start = startChanged && sameAnchor ? draft.start : t.start;
  const end = endChanged && (sameAnchor || endMoved) ? draft.end : t.end;
  return {
    interval: { anchorId: t.anchorId, start, end },
    lostStart: startChanged && !sameField(draft.start, start, calendar),
    lostEnd: endChanged && !sameField(draft.end, end, calendar),
    endMoved,
  };
}

/** 未確定の変更を、新しい確定値の上へ移す（元にした値から変えた項目だけを残す）。 */
export function rebasePropertyDraft(
  draft: PropertyDraft,
  from: ConfirmedDraft,
  to: ConfirmedDraft,
  calendar: Calendar,
): PropertyDraft {
  return {
    values: rebasePropertyValues(draft.values, from.values, to.values),
    interval: rebaseIntervalDraft(draft.interval, from, to, calendar).interval,
  };
}

/** {@link readIntervalDraft} の答え。 */
export interface IntervalReading {
  /** 確定済みの存続期間から変わっているか。 */
  readonly changed: boolean;
  /** 開始の欄・終了の欄の下に出す断り（読めない年、開始が終了より後）。 */
  readonly startError: string | null;
  readonly endError: string | null;
  /** 保存を断る文（断らないなら null）。 */
  readonly refusal: string | null;
  /** 保存で当てる操作（当てる順）。断るとき・変わっていないときは空。 */
  readonly intents: readonly IntervalBoundaryIntent[];
}

export const NO_INTERVAL_CHANGE: IntervalReading = {
  changed: false,
  startError: null,
  endError: null,
  refusal: null,
  intents: [],
};

/**
 * 欄の内容を、確定済みの歴史の錨 `entry` と比べて読む。変わった欄だけを操作にする。
 *
 * `entries` は `entry` の並ぶ系列。開始だけを変えるときの限り（ほかの歴史の錨をまたがない・続く期間の終わりより古い）は、
 * 確定と同じ `changeStart` に聞く。欄の下と確定で断りの文が食い違わない（FR-58）。
 *
 * 開始と終了を両方変えたときの順は、続く期間の最後の歴史の錨で終わりを後ろへ動かす（外す）なら終了が先、そうでなければ
 * 開始が先。逆だと、最後の姿は正しいのに途中の姿で開始が終了を追い越して断られる。
 */
export function readIntervalDraft(
  featureId: FeatureId,
  draft: IntervalDraft | null,
  entry: AnchorEntry | null,
  entries: readonly AnchorEntry[],
  calendar: Calendar,
): IntervalReading {
  const stored = intervalDraftOf(entry);
  if (draft === null || entry === null || stored === null || draft.anchorId !== stored.anchorId) return NO_INTERVAL_CHANGE;
  const startChanged = !sameField(draft.start, stored.start, calendar);
  const endChanged = !sameField(draft.end, stored.end, calendar);
  if (!startChanged && !endChanged) return NO_INTERVAL_CHANGE;

  const parsedStart = startChanged ? parseYmdDraft(draft.start, calendar) : null;
  const parsedEnd = endChanged && draft.end !== null ? parseYmdDraft(draft.end, calendar) : null;
  let startError = parsedStart !== null && !parsedStart.ok ? ymdErrorMessage(parsedStart.error) : null;
  let endError = parsedEnd !== null && !parsedEnd.ok ? ymdErrorMessage(parsedEnd.error) : null;
  const refuse = (title: string, error: string): string =>
    `${PROPERTY_STRINGS.intervalEditFailedPrefix}${PROPERTY_STRINGS.intervalFieldError(title, error)}`;
  let refusal =
    startError !== null
      ? refuse(PROPERTY_STRINGS.intervalStartTitle, startError)
      : endError !== null
        ? refuse(PROPERTY_STRINGS.intervalEndTitle, endError)
        : null;
  if (refusal !== null) return { ...NO_INTERVAL_CHANGE, changed: true, startError, endError, refusal };

  const start = parsedStart?.ok === true ? parsedStart.point : entry.start;
  const end = !endChanged ? entry.end : parsedEnd?.ok === true ? parsedEnd.point : null;
  const index = entries.indexOf(entry);
  if (endChanged) {
    if (end !== null && compare(start, end, calendar) >= 0) endError = PROPERTY_TEXT.intervalEndNotAfterStart;
  } else if (index >= 0) {
    const moved = changeStart({ entries }, draft.anchorId, start, calendar);
    if (!moved.ok) startError = intervalRejectionMessage(moved.reason).slice(PROPERTY_STRINGS.intervalEditFailedPrefix.length);
  }
  if (startError !== null || endError !== null) {
    refusal = `${PROPERTY_STRINGS.intervalEditFailedPrefix}${endError ?? startError ?? ''}`;
    return { ...NO_INTERVAL_CHANGE, changed: true, startError, endError, refusal };
  }

  const startIntent = startChanged ? [buildChangeStartIntent(featureId, draft.anchorId, start)] : [];
  const endIntent = endChanged ? [buildSetEndIntent(featureId, draft.anchorId, end)] : [];
  const continues = index >= 0 && index < entries.length - 1 && !hasGapAfter(entries, index, calendar);
  const endMovesLater = !continues && entry.end !== null && (end === null || compare(end, entry.end, calendar) > 0);
  return {
    ...NO_INTERVAL_CHANGE,
    changed: true,
    intents: endMovesLater ? [...endIntent, ...startIntent] : [...startIntent, ...endIntent],
  };
}

/**
 * ［保存］の 1 回で当てる操作の並び。見ている年の歴史の錨を上書きするときは、その錨を見つけられるよう
 * 名前や見た目を先に書く（開始を動かした後では、その年に始まる錨が無くなる）。見ている年に歴史の錨を作る
 * ときは存続期間が先（作った後では、選んでいる錨の終わりがその年で切れていて、終わりを延ばせない）。
 */
export function propertySaveSteps(
  intents: readonly IntervalBoundaryIntent[],
  attributes: PropertyEditIntent | null,
  overwrites: boolean,
): readonly PropertySaveStep[] {
  if (attributes === null) return intents;
  return overwrites ? [attributes, ...intents] : [...intents, attributes];
}
