// UI layer (U32 / property panel): 存続期間編集 intent assembly + rejection messaging
// (HB3-12, FR-54〜FR-59, 教訓 5.26 / 5.7).
//
// The property panel does NOT apply existence-period edits — it assembles the INTENT
// (which feature, which anchor, the U09 operation) and hands it to the command base
// (contracts.AnchorIntervalEditDispatch). The host runs the matching U09 op
// (changeStart / setEnd / deleteAnchor) as ONE undo unit. When U09 REJECTS an op it
// returns a typed {@link RejectReason}; this module maps that reason to a single
// Japanese message so the panel surfaces the domain's OWN testable reason (no silent
// no-op, no second hand-rolled validation source — 単一の真実源, 教訓 5.26 / 5.29).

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

/** Assemble a changeStart存続期間 intent (move when the feature appears). */
export function buildChangeStartIntent(
  featureId: FeatureId,
  anchorId: AnchorId,
  newStart: TimePoint,
): IntervalBoundaryIntent {
  return { featureId, anchorId, op: ANCHOR_INTERVAL_OP.ChangeStart, newStart };
}

/** Assemble a setEnd存続期間 intent (`null` = clear / open-ended / 継続中). */
export function buildSetEndIntent(
  featureId: FeatureId,
  anchorId: AnchorId,
  newEnd: TimePoint | null,
  endsWithChildren?: boolean,
): IntervalBoundaryIntent {
  return { featureId, anchorId, op: ANCHOR_INTERVAL_OP.SetEnd, newEnd, ...(endsWithChildren === undefined ? {} : { endsWithChildren }) };
}

/**
 * 「この年で終了する」の intent。`anchorId` はその年に効いている錨で、その終わりを `at` にする（終了年の欄で保存する
 * のと同じ記録になる。`at` がその錨の始まりちょうどなら、その錨を削除して 1 つ古い錨を終わらせる。より新しい年の錨は残る）。
 */
export function buildEndHereIntent(
  featureId: FeatureId,
  anchorId: AnchorId,
  at: TimePoint,
  endsWithChildren?: boolean,
): ImmediateIntervalIntent {
  return { featureId, anchorId, op: ANCHOR_INTERVAL_OP.EndHere, at, ...(endsWithChildren === undefined ? {} : { endsWithChildren }) };
}

/** 「この年で終了する」を断る理由を、ボタンとメニューで言う無効の理由に写す。 */
export const END_HERE_DISABLE_REASON = {
  endNotAfterStart: DISABLE_REASON.EndHereAtRunStart,
  endHereNoSurvivingPeriod: DISABLE_REASON.EndHereNoSurvivingPeriod,
} as const satisfies Readonly<Record<EndHereSurvivalRefusal, string>>;

/** {@link endHereTargetOf} の答え: 終わりを打つ錨か、打たずに状態行へ出す断りの文。 */
export type EndHereTarget =
  | { readonly kind: 'present'; readonly entry: AnchorEntry }
  | { readonly kind: 'refused'; readonly message: string };

/**
 * 「この年で終了する」が `at` に終わりを打つ、地物 `featureId` 自身の歴史の錨。
 *
 * **押せるかは、その年に地物が存在するかで決める**（地図・一覧・右の欄と同じ、その年の断面 `featureByIdAt`）。
 * 歴史の錨が年を覆っていても、下位領域が 1 つも存在しない年の集約地物は存在しないので、終わりを打たずに断る
 * （問 2 の段 Q2-2）。
 *
 * **終わりを打つ錨は、押す前の板と状態行が数える `planEnding` と同じ `resolveAt` で引く**（教訓 §5.44）。確定の側が
 * 自分で配列を後ろから探していたときは、並んでいない系列で別の錨を、終わった後・途切れの中の年で
 * 終わった錨を渡していた（後者は確定が「終了は次の錨の開始より前に」と断っていた）。
 *
 * 記録は開くときに地物ごとの歴史の錨へ揃える（B58。`autoRepairOnLoad`）ので、その年に地物が存在すれば、
 * 自分の系列にその年に効いている錨がある。存在しない年の断りの文は次の 2 つ。
 *   1. 最初に存在する年より前: 始まる年（歴史の錨はあるのに存在しない年なら、その理由も）。
 *   2. 存在した年より後・途切れの中の年・どの年にも存在しない: 「その年にはもう存在しない」。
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
  // 断りの文の年は、存在する区間から引く（最初に存在する年より前なら、その年を言う）。
  const status = existenceStatusAt(liveExistenceIndex(root, calendar), featureId, at);
  const notYet = status.kind === 'not-yet' ? absentStateText(status) : null;
  return {
    kind: 'refused',
    message: notYet ?? PROPERTY_STRINGS.endHereGoneWhileAsking(formatTimePoint(at)),
  };
}

/** Assemble a deleteAnchor存続期間 intent (remove this anchor). */
export function buildDeleteAnchorIntent(
  featureId: FeatureId,
  anchorId: AnchorId,
): ImmediateIntervalIntent {
  return { featureId, anchorId, op: ANCHOR_INTERVAL_OP.Delete };
}

/**
 * Map a U09 {@link RejectReason} to a single Japanese message (教訓 5.26). The reason
 * is the domain's own testable value; the UI never re-derives the constraint, it only
 * renders it — so a branch's message and its condition stay one-to-one (教訓 5.29).
 *
 * FR-70: the comparison messages are granularity-neutral (「開始/終了」より後・前, not
 * 「開始年/終了年」) because start/end may now carry月日, so a day-level violation
 * (500年3月15日 vs 500年3月10日) reads correctly. The `invalidTime` case delegates to
 * {@link ymdErrorMessage} — the SAME月日範囲メッセージ the input surfaces — so the range
 * text has one source (教訓 5.29) whether it is caught at the field or at the domain 砦.
 */
export function intervalRejectionMessage(
  reason: IntervalRejectReason,
  prefix: string = PROPERTY_STRINGS.intervalEditFailedPrefix,
): string {
  // 値が変わっていないのは失敗ではないので、「変更できません」を付けずに素性欄の保存の帯と同じ文言で
  // 表示する（バグ狩り 2026-11-08-5 の 1-2）。
  if (reason.code === 'endHereNoSurvivingPeriod') return CONTEXT_MENU_ITEM_MESSAGES.disabledEndHereNoSurvivingPeriod;
  if (reason.code === 'noChange') return PROPERTY_TEXT.intervalNoChange;
  if (reason.code === 'startLeavesRecordsUnchanged') return PROPERTY_TEXT.intervalStartLeavesRecordsUnchanged;
  if (reason.code === 'endLeavesPeriodUnchanged') {
    return PROPERTY_TEXT.intervalEndLeavesPeriodUnchanged(formatTimePoint(reason.nextStart));
  }
  // 消しても記録が変わらない歴史の錨。理由がそのまま文なので「変更できません」を付けない。
  if (reason.code === 'deleteChangesNothing') return PROPERTY_TEXT.intervalDeleteChangesNothing(formatThisTime(reason.at));
  // 動かしても記録が変わらない（問 2 の段 Q2-12a）。消す側と同じく「変更できません」を付けない。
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
 * 一緒に保存する名前などが原因の拒否かどうか。終了年を延ばすなどの確認に答えても解消しないため、確認ダイアログを
 * 出す前に拒否する。
 */
export function refusesSavingTogether(reason: IntervalRejectReason): boolean {
  return reason.code === 'absentAtSaveTime' ||
    reason.code === 'intervalOfOtherAnchor' ||
    reason.code === 'startPassesSaveTime';
}

/**
 * 歴史の錨を消す前の板を **開かずに** 言う断りの文（`AnchorDeleteDescription` の `refusal`）。押す前の空打ちが次の
 * 理由で断ったときで、どれも、板で［削除］を押しても確定が必ず同じ理由で断る形である（予告と確定が同じ答えを出す。
 * 教訓 5.26）。ほかの理由は undefined（板を開き、確定が言う）。
 *   - 消しても記録が変わらない（`deleteChangesNothing`）。
 *   - 消すと、下位領域の無い年へ集約地物の歴史の錨が広がる（`aggregateWithoutChildren`）。
 *   - 消すと、延ばした期間に直した形が失われる（`extendedShapeDiffers`）。
 *   - 消すと、上位領域がこの地物の下に居る年へ 1 つ前の歴史の錨の所属が広がる（`parentBelowSelf`。B346）。
 *   - 消すと、1 枚の面の年の上位領域を集約地物 ＋ 直轄領に作り替えられない（`parentLeafWithChildren`。問 2 の段 Q2-12a）。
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
