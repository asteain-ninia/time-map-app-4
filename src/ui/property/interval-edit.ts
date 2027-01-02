// 存続期間の編集の操作を組み立て、拒否された理由を表示文に変換する。拒否の条件はドメイン側で
// 判定し、ここでは調べ直さない。

import type { EndHereSurvivalRefusal } from '../../domain/affiliation/interval-edit';
import { CONTEXT_MENU_ITEM_MESSAGES } from '../../domain/context-menu/item-messages';
import { DISABLE_REASON } from '../../domain/context-menu/items';
import { resolveAt, type AnchorEntry } from '../../domain/anchor-series';
import type { AnchorId, FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';

import { featureByIdAt, liveExistenceIndex } from '../live-lookup';
import { formatThatTime, formatThisTime, formatTimePoint } from '../timeline/time-display';
import { ymdErrorMessage } from '../timeline/ymd-draft';

import {
  ANCHOR_INTERVAL_OP,
  type ImmediateIntervalIntent,
  type IntervalBoundaryIntent,
  type IntervalRejectReason,
} from './contracts';
import { absentStateText } from './existence-label';
import { existenceStatusAt } from './existence-status';
import { PROPERTY_STRINGS, PROPERTY_TEXT } from './messages';

export function buildChangeStartIntent(
  featureId: FeatureId,
  anchorId: AnchorId,
  newStart: TimePoint,
): IntervalBoundaryIntent {
  return { featureId, anchorId, op: ANCHOR_INTERVAL_OP.ChangeStart, newStart };
}

/** `null` は、終わりを外して継続中にする。 */
export function buildSetEndIntent(
  featureId: FeatureId,
  anchorId: AnchorId,
  newEnd: TimePoint | null,
  endsWithChildren?: boolean,
): IntervalBoundaryIntent {
  return { featureId, anchorId, op: ANCHOR_INTERVAL_OP.SetEnd, newEnd, ...(endsWithChildren === undefined ? {} : { endsWithChildren }) };
}

/**
 * 「この年で終了する」。`anchorId` は、その年に有効な歴史の錨。`at` がその開始ちょうどなら、その
 * 歴史の錨を削除し、1 つ古い歴史の錨を終了させる。より新しい年の歴史の錨は残る。
 */
export function buildEndHereIntent(
  featureId: FeatureId,
  anchorId: AnchorId,
  at: TimePoint,
  endsWithChildren?: boolean,
): ImmediateIntervalIntent {
  return { featureId, anchorId, op: ANCHOR_INTERVAL_OP.EndHere, at, ...(endsWithChildren === undefined ? {} : { endsWithChildren }) };
}

/** 「この年で終了する」を拒否する理由を、ボタンとメニューに表示する無効の理由に変換する。 */
export const END_HERE_DISABLE_REASON = {
  endNotAfterStart: DISABLE_REASON.EndHereAtRunStart,
  endHereNoSurvivingPeriod: DISABLE_REASON.EndHereNoSurvivingPeriod,
} as const satisfies Readonly<Record<EndHereSurvivalRefusal, string>>;

/** 終わりを書く歴史の錨か、断りの文。 */
export type EndHereTarget =
  | { readonly kind: 'present'; readonly entry: AnchorEntry }
  | { readonly kind: 'refused'; readonly message: string };

/**
 * 「この年で終了する」で、`at` に終わりを書く歴史の錨。
 *
 * その年に地物が存在するかは、地図や一覧と同じ `featureByIdAt` で決める。下位領域の無い年の
 * 集約地物は、歴史の錨があっても存在しないので断る。歴史の錨は、確認の文と同じ `resolveAt` で
 * 引く。系列を後ろから探すと、終わった後の年でも歴史の錨を返してしまう。
 *
 * 断りの文は 2 つ。
 *
 * 1. 最初に存在する年より古い: 始まる年を言う。歴史の錨はあるのに存在しない年なら、
 *    その理由も言う。
 * 2. それ以外: その年にはもう存在しないと言う。
 */
export function endHereTargetOf(
  root: DomainProject,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): EndHereTarget {
  const series = root.histories.find((h) => h.featureId === featureId)?.series;
  if (series !== undefined && featureByIdAt(root, at, featureId) !== undefined) {
    const r = resolveAt(series, at, calendar);
    if (r.kind === 'present') return { kind: 'present', entry: r.entry };
  }
  // 拒否の文言に使う年は、存在する区間から取得する（最初に存在する年より前なら、その年を
  // 表示する）。
  const status = existenceStatusAt(liveExistenceIndex(root, calendar), featureId, at);
  const notYet = status.kind === 'not-yet' ? absentStateText(status) : null;
  return {
    kind: 'refused',
    message: notYet ?? PROPERTY_STRINGS.endHereGoneWhileAsking(formatTimePoint(at)),
  };
}

export function buildDeleteAnchorIntent(
  featureId: FeatureId,
  anchorId: AnchorId,
): ImmediateIntervalIntent {
  return { featureId, anchorId, op: ANCHOR_INTERVAL_OP.Delete };
}

/**
 * 断られた理由 `RejectReason` を文に直す。月日まで入力できるので、「開始年」「終了年」でなく
 * 「開始」「終了」と表記する。範囲外の月日は、入力欄と同じ{@link ymdErrorMessage} の文にする。
 */
export function intervalRejectionMessage(
  reason: IntervalRejectReason,
  prefix: string = PROPERTY_STRINGS.intervalEditFailedPrefix,
): string {
  // 値が変わっていないのは失敗ではないので、「変更できません」を付けない。
  if (reason.code === 'endHereNoSurvivingPeriod') return CONTEXT_MENU_ITEM_MESSAGES.disabledEndHereNoSurvivingPeriod;
  if (reason.code === 'noChange') return PROPERTY_TEXT.intervalNoChange;
  if (reason.code === 'startLeavesRecordsUnchanged') return PROPERTY_TEXT.intervalStartLeavesRecordsUnchanged;
  if (reason.code === 'endLeavesPeriodUnchanged') {
    return PROPERTY_TEXT.intervalEndLeavesPeriodUnchanged(formatTimePoint(reason.nextStart));
  }
  // 消しても記録が変わらない歴史の錨。理由がそのまま文なので「変更できません」を付けない。
  if (reason.code === 'deleteChangesNothing') return PROPERTY_TEXT.intervalDeleteChangesNothing(formatThisTime(reason.at));
  // 動かしても記録が変わらない。失敗ではないので、「変更できません」を付けない。
  if (reason.code === 'startChangesNothing') return PROPERTY_STRINGS.intervalStartChangesNothing(formatTimePoint(reason.at));
  // 片方ずつなら変えられるので「変更できません」を付けない。
  if (reason.code === 'intervalOfOtherAnchor') {
    return PROPERTY_STRINGS.saveTouchesOtherAnchor(formatTimePoint(reason.savedAt), formatTimePoint(reason.anchorStart));
  }
  if (reason.code === 'startPassesSaveTime') return PROPERTY_STRINGS.saveStartPassesYear(formatTimePoint(reason.at));
  if (reason.code === 'absentAtSaveTime') return PROPERTY_STRINGS.intervalLeavesSaveYear(formatTimePoint(reason.at));
  const body = ((): string => {
    switch (reason.code) {
      case 'wouldBeEmpty':
        return PROPERTY_TEXT.intervalWouldBeEmpty;
      case 'anchorNotFound':
        return PROPERTY_TEXT.intervalAnchorNotFound;
      case 'endNotAfterStart':
        return PROPERTY_TEXT.intervalEndNotAfterStart;
      case 'endBeyondNextEnd':
        return PROPERTY_TEXT.intervalEndBeyondNextEnd;
      case 'startCrossesAnchor':
        return reason.side === 'older'
          ? PROPERTY_TEXT.intervalStartCrossesOlder(formatTimePoint(reason.anchorStart))
          : PROPERTY_TEXT.intervalStartCrossesNewer(formatTimePoint(reason.anchorStart));
      case 'startNotBeforeEnd':
        return PROPERTY_TEXT.intervalStartNotBeforeEnd(formatTimePoint(reason.runEnd));
      case 'leafPeriodShapeUnresolved':
        return PROPERTY_TEXT.intervalLeafPeriodShapeUnresolved;
      case 'leafPeriodChildrenPresent':
        return PROPERTY_TEXT.intervalLeafPeriodChildrenPresent;
      case 'leafPeriodFormerChildrenPresent':
        return PROPERTY_TEXT.intervalLeafPeriodFormerChildrenPresent;
      case 'aggregateWithoutChildren':
        return PROPERTY_STRINGS.intervalAggregateWithoutChildren(formatTimePoint(reason.from), formatThatTime(reason.from));
      case 'extendedShapeDiffers':
        return PROPERTY_STRINGS.intervalExtendedShapeDiffers(formatTimePoint(reason.at));
      case 'parentBelowSelf':
        return PROPERTY_STRINGS.intervalParentBelowSelf(formatTimePoint(reason.at), reason.parentName);
      case 'parentLeafWithChildren':
        return PROPERTY_STRINGS.intervalParentLeafWithChildren(formatTimePoint(reason.at), reason.parentName);
      case 'invalidTime':
        return ymdErrorMessage(reason.error);
    }
  })();
  return `${prefix}${body}`;
}

/**
 * 一緒に保存する名前などが原因の断りか。終わりを延ばす確認に答えても解消しないので、
 * 確認を出す前に断る。
 */
export function refusesSavingTogether(reason: IntervalRejectReason): boolean {
  return reason.code === 'absentAtSaveTime' ||
    reason.code === 'intervalOfOtherAnchor' ||
    reason.code === 'startPassesSaveTime';
}

/**
 * 歴史の錨を消す確認を開かずに出す、断りの文。確定で必ず断られる次の理由だけで、ほかは
 * undefined。
 *
 * - `deleteChangesNothing`: 消しても記録が変わらない。
 * - `aggregateWithoutChildren`: 下位領域の無い年へ、集約地物の歴史の錨が広がる。
 * - `extendedShapeDiffers`: 延ばした期間で直した形が失われる。
 * - `parentBelowSelf`: 上位領域がこの地物の下にある年へ、1 つ前の所属が広がる。
 * - `parentLeafWithChildren`: 1 枚の面の年の上位領域を、直轄領を持つ集約地物に作り替えられない。
 */
export function anchorDeleteRefusalMessage(reason: IntervalRejectReason): string | undefined {
  return reason.code === 'deleteChangesNothing' ||
    reason.code === 'aggregateWithoutChildren' ||
    reason.code === 'extendedShapeDiffers' ||
    reason.code === 'parentBelowSelf' ||
    reason.code === 'parentLeafWithChildren'
    ? intervalRejectionMessage(reason, PROPERTY_STRINGS.anchorDeleteFailedPrefix)
    : undefined;
}
