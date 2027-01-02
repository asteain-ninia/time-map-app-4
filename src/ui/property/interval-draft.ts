// 右サイドバーの未確定の変更のうち、存続期間（選んでいる歴史の錨の開始・終了）の分。名前などと同じ
// 下書きに入れ、［保存］1 回で確定する。
//
// 欄の下の断り・保存の列の文・保存する操作は、全部 {@link readIntervalDraft} の同じ結果から作る。
// 別々に読むと、画面の文と保存の結果が食い違う。

import { changeStart, hasGapAfter, endTime, setEnd, type AnchorEntry } from '../../domain/anchor-series';
import type { AnchorId, FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimeValue } from '../../domain/time/time-point';
import { draftFromTimePoint, parseYmdDraft, ymdErrorMessage, type YmdDraft } from '../timeline/ymd-draft';

import {
  ANCHOR_INTERVAL_OP,
  type IntervalBoundaryIntent,
  type PropertyEditIntent,
  type PropertyEditValues,
  type PropertySaveStep,
} from './contracts';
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

/** 右サイドバーの下書き。［保存］の 1 回で全部が確定し、破棄するときも一緒に破棄する。 */
export interface PropertyDraft {
  readonly values: PropertyEditValues;
  /** 編集する歴史の錨が決まらないときは null。 */
  readonly interval: IntervalDraft | null;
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

/** 同じ時点か。月日をどこまで書いたかも比べるので、500年 と 500年1月 は別とみなす。 */
export function sameTimePoint(a: TimeValue | null, b: TimeValue | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.granularity !== b.granularity || a.year !== b.year) return false;
  if (a.granularity === 'year' || b.granularity === 'year') return true;
  if (a.month !== b.month) return false;
  return a.granularity !== 'yearMonthDay' || b.granularity !== 'yearMonthDay' || a.day === b.day;
}

/** ［終了を指定］を押しただけで、まだ何も入力していない欄か。値はまだ「継続中」のまま。 */
function isBlank(field: YmdDraft): boolean {
  return field.yearText.trim() === '' && !field.monthSpecified && !field.daySpecified;
}

/**
 * 2 つの欄が同じ値か。「500」と「0500」は同じ、継続中と空の欄も同じとみなす。
 * 入力していないのに、継続中の歴史の錨の終わりを書き換えない。
 */
function sameField(a: YmdDraft | null, b: YmdDraft | null, calendar: Calendar): boolean {
  const openA = a === null || isBlank(a);
  const openB = b === null || isBlank(b);
  // 終わりが設定された欄を空にしただけでは「継続中」にならない（読み取れない年として拒否する）。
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

/** 確定値から変えた存続期間の欄の名前。 */
export function changedIntervalFields(
  draft: IntervalDraft | null,
  confirmed: IntervalDraft | null,
  calendar: Calendar,
): readonly string[] {
  if (draft === null || confirmed === null) return [];
  return [
    ...(sameField(draft.start, confirmed.start, calendar) ? [] : [PROPERTY_STRINGS.intervalStartTitle]),
    ...(sameField(draft.end, confirmed.end, calendar) ? [] : [PROPERTY_STRINGS.intervalEndTitle]),
  ];
}

/**
 * 未確定の変更を、新しい確定値へ移す。元の値から変えた項目だけを残す。存続期間の入力は、
 * 同じ歴史の錨にだけ残す。別の歴史の錨へ移すと、編集していない歴史の錨の年が変わる。
 */
export function rebasePropertyDraft(
  draft: PropertyDraft,
  from: PropertyDraft,
  to: PropertyDraft,
  calendar: Calendar,
): PropertyDraft {
  const values = rebasePropertyValues(draft.values, from.values, to.values);
  const [d, f, t] = [draft.interval, from.interval, to.interval];
  if (d === null || f === null || t === null || d.anchorId !== t.anchorId) return { values, interval: t };
  return {
    values,
    interval: {
      anchorId: t.anchorId,
      start: sameField(d.start, f.start, calendar) ? t.start : d.start,
      end: sameField(d.end, f.end, calendar) ? t.end : d.end,
    },
  };
}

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
 * 欄の内容を、確定済みの歴史の錨 `entry` と比べ、変わった欄だけを操作にする。
 *
 * 隣の歴史の錨との制限は、開始だけ・終了だけ・両方を変えたときのどれでも、確定と同じ
 * `changeStart`・`setEnd` を当てる順に当てて調べる（B1546）。欄の下の断りと、確定の断りが
 * 食い違わない。
 *
 * 両方を変えたときは、続く期間の最後の歴史の錨で終わりを後ろへ動かす（外す）なら終了を先に、
 * それ以外は開始を先に当てる。逆にすると、途中で開始が終了を追い越して断られる。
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
  const end = !endChanged ? endTime(entry.end) : parsedEnd?.ok === true ? parsedEnd.point : null;
  const index = entries.indexOf(entry);
  if (endChanged && end !== null && compare(start, end, calendar) >= 0) {
    endError = PROPERTY_TEXT.intervalEndNotAfterStart;
  }

  const startIntent = startChanged ? [buildChangeStartIntent(featureId, draft.anchorId, start)] : [];
  const endIntent = endChanged ? [buildSetEndIntent(featureId, draft.anchorId, end)] : [];
  const continues = index >= 0 && index < entries.length - 1 && !hasGapAfter(entries, index, calendar);
  const endMovesLater = !continues && entry.end !== null && (end === null || compare(end, entry.end, calendar) > 0);
  const intents = endMovesLater ? [...endIntent, ...startIntent] : [...startIntent, ...endIntent];

  // 保存で当てる順に、確定と同じ操作を試す。途中で断られたら、その操作の欄の下で断る。
  if (endError === null && index >= 0) {
    let series: { readonly entries: readonly AnchorEntry[] } = { entries };
    for (const intent of intents) {
      const moved = intent.op === ANCHOR_INTERVAL_OP.ChangeStart
        ? changeStart(series, draft.anchorId, start, calendar)
        : setEnd(series, draft.anchorId, end, calendar);
      if (!moved.ok) {
        const message = intervalRejectionMessage(moved.reason)
          .slice(PROPERTY_STRINGS.intervalEditFailedPrefix.length);
        if (intent.op === ANCHOR_INTERVAL_OP.ChangeStart) startError = message;
        else endError = message;
        break;
      }
      series = moved.series;
    }
  }
  if (startError !== null || endError !== null) {
    refusal = `${PROPERTY_STRINGS.intervalEditFailedPrefix}${endError ?? startError ?? ''}`;
    return { ...NO_INTERVAL_CHANGE, changed: true, startError, endError, refusal };
  }

  return { ...NO_INTERVAL_CHANGE, changed: true, intents };
}

/**
 * ［保存］で適用する操作の順番。表示している年の歴史の錨を上書きするなら、名前などを先に適用する
 * （開始を変更した後では、その年に始まる歴史の錨が無くなる）。表示している年に歴史の錨を作るなら、
 * 存続期間を先に適用する（作成した後では、選択中の歴史の錨の終了がその年になり、延ばせなくなる）。
 */
export function propertySaveSteps(
  intents: readonly IntervalBoundaryIntent[],
  attributes: PropertyEditIntent | null,
  overwrites: boolean,
): readonly PropertySaveStep[] {
  if (attributes === null) return intents;
  return overwrites ? [attributes, ...intents] : [...intents, attributes];
}
