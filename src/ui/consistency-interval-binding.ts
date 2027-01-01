// 存続期間の編集（開始・終了・この年で終了・歴史の錨の削除）を組み立て、予告を出し、ほかの編集と
// 同じ確定の手続きに通す。

import { pruneSelectionRenames } from '../domain/selection/selection-renames';
import {
  PROCESS_STATUS,
  type ConsistencyPorts,
  type EditProposal,
  type ProcessResult,
  type RejectedResult,
  type Resolution,
  createEditProposal,
  startProcessSteps,
} from '../domain/consistency/index';
import {
  createCompositeCommand,
  createStateSwapCommand,
  type Command,
} from '../domain/command/index';
import { createCommandResult, type CommandResult } from '../domain/command/result';
import type { AnchorId, DomainId, FeatureId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/index';
import { createAnchorSnapshot } from '../domain/anchor';
import { colorInfoEqual } from '../domain/attributes';
import {
  changeStart,
  deleteAnchor,
  effectiveEnd,
  endsWithChildren,
  hasGapAfter,
  type AnchorSeries,
  type SeriesResult,
  normalizeSeries,
  resolveAt,
  withEntrySnapshot,
  withWriteMark,
  endTime,
} from '../domain/anchor-series';
import type {
  AnchorIntervalEditIntent,
  IntervalBoundaryIntent,
  IntervalRejectReason,
  PropertySaveStep,
} from './property/index';
import {
  ANCHOR_INTERVAL_OP,
  featureWithEditValues,
  propertyValuesEqual,
  rebasePropertyValues,
  refusesSavingTogether,
  RESTORE_PARENT_CHOICE,
  sameTimePoint,
  valuesFromFeature,
} from './property/index';
import { applyEditProposal } from '../domain/editing/apply-proposal';
import { shareCornersInExtendedSpans } from '../domain/editing/extended-span-corners';
import { maybeComposeAutoRecolor } from './coloring/recolor-binding';
import { extendedIntervalOf, laterDifferentParentOf } from './property/unend-confirm';
import {
  editFeatureInterval,
  endHereSurvivalRefusal,
  type CascadedEnd,
  type RestoredChild,
} from '../domain/affiliation/interval-edit';
import { changedHistoryIds, splitSeriesAt, type TimeInterval } from '../domain/affiliation/series-intervals';
import { separateReturnedCorners } from '../domain/affiliation/returned-corners';
import { endHereAt, setEndKeepingReturn } from '../domain/affiliation/dissolved-direct-domain';
import { leafPeriodMint, type LeafPeriod } from '../domain/affiliation/aggregate-leaf-period';
import { existenceDiff, existenceIntervals } from '../domain/hierarchy/existence';
import { featureByIdAt, featuresAt, liveExistenceIndex } from './live-lookup';
import { UI_COMMAND_LABEL, type UiCommandLabel } from './shell/command-result';
import { sameRingOutlines } from '../domain/shape-record';
import { createTerminalShapeCache } from '../domain/spatial/index';
import { collectRawIds } from '../domain/project-ids';
import {
  FEATURE_KIND,
  isDirectDomainLeaf,
  withChosenParentId,
  withoutDirectDomainMark,
  isAreaFeature,
  type Feature,
} from '../domain/feature';
import { compare as compareTime } from '../domain/time/normalized';
import { timePointYear, type TimePoint } from '../domain/time/time-point';
import { distinctAnchorTimes } from '../domain/persistence/consistency';
import {
  EDIT_OPERATION,
  editRejectionMessage,
  ringShapeViolationsIntroduced,
  tagRejectionOperation,
  type RingHierarchyGateViolation,
} from './ring-hierarchy-gate';
import { CONSISTENCY_BINDING_TEXT } from './strings';
import { formatTimePoint } from './timeline/time-display';
import { type DomainRoot, type DomainRootAccess, calendar } from './consistency-context';
import { introducedOverlapsDetector } from './consistency-overlap-detector';
import type { StopOf } from './consistency-resolution';
import {
  runGuarded,
  runStepped,
  checkTimeOver,
  bindPortsToProposal,
  type UnboundConsistencyPorts,
  createAccumulatingApplyWithProgress,
} from './consistency-binding';
import type { ProgressRequest } from './shell/process-progress';
import { sameRecords } from './same-records';
import { isVertexDivergence, vertexDivergencesIntroduced } from './vertex-divergence-gate';
import { worldCirclingViolationsIntroduced } from './world-circling-gate';

/**
 * 開始か終了を、いまと同じ値にする編集か（終了は、下位領域も一緒に終わらせるかも同じとき）。
 * 何も変わらない編集を、取り消しの履歴に積まないために調べる。歴史の錨が無ければ false。
 */
function intervalIntentChangesNothing(root: DomainRoot, intent: AnchorIntervalEditIntent): boolean {
  if (intent.op !== ANCHOR_INTERVAL_OP.SetEnd && intent.op !== ANCHOR_INTERVAL_OP.ChangeStart) return false;
  const entry = root.histories
    .find((h) => h.featureId === intent.featureId)
    ?.series.entries.find((e) => e.anchor.id === intent.anchorId);
  if (entry === undefined) return false;
  return intent.op === ANCHOR_INTERVAL_OP.SetEnd
    ? sameTimePoint(entry.end, intent.newEnd) &&
      (intent.newEnd === null || endsWithChildren(entry.end) === (intent.endsWithChildren ?? endsWithChildren(entry.end)))
    : sameTimePoint(entry.start, intent.newStart);
}

/**
 * 終了を変えても次の歴史の錨まで続くままの編集なら、次の歴史の錨の開始を返す。終了の記録が無い
 * 場合と、次の歴史の錨の開始を終了に書いた場合は存続期間が同じなので、書き替えても履歴に積まない。
 * 当てはまらなければ undefined。
 */
function nextStartOfUnchangedPeriod(root: DomainRoot, intent: AnchorIntervalEditIntent): TimePoint | undefined {
  if (intent.op !== ANCHOR_INTERVAL_OP.SetEnd) return undefined;
  const entries = root.histories.find((h) => h.featureId === intent.featureId)?.series.entries ?? [];
  const i = entries.findIndex((e) => e.anchor.id === intent.anchorId);
  const next = entries[i + 1];
  if (i < 0 || next === undefined || hasGapAfter(entries, i, calendar)) return undefined;
  return intent.newEnd === null || compareTime(intent.newEnd, next.start, calendar) === 0 ? next.start : undefined;
}

/** `intent` の操作を `series` に当てる。断られたら、その理由をそのまま返す。 */
function runIntervalOp(
  root: DomainRoot,
  series: AnchorSeries,
  intent: AnchorIntervalEditIntent,
  anchorId: AnchorId,
): SeriesResult {
  switch (intent.op) {
    case ANCHOR_INTERVAL_OP.ChangeStart:
      return changeStart(series, anchorId, intent.newStart, calendar);
    case ANCHOR_INTERVAL_OP.SetEnd:
      return setEndKeepingReturn(root.histories, series, intent.featureId, anchorId, intent.newEnd, calendar, intent.endsWithChildren);
    case ANCHOR_INTERVAL_OP.EndHere:
      return endHereAt(root.histories, series, intent.featureId, anchorId, intent.at, calendar, intent.endsWithChildren);
    case ANCHOR_INTERVAL_OP.Delete:
    default:
      // 型の上では起きないが、知らない操作は、歴史の錨の削除として扱う。
      return deleteAnchor(series, anchorId, calendar);
  }
}

/**
 * 終了を延ばすとき、延ばした期間の所属の扱いを結果の系列に反映する。`later`（より新しい記録の
 * 所属にする）のときだけ、元の終了の年で系列を分け、延ばした期間の所属を書き換える。元の終了と
 * 所属は編集前の記録から取る。
 */
function runSetEndWithRestoreChoice(
  root: DomainRoot,
  series: AnchorSeries,
  intent: Extract<AnchorIntervalEditIntent, { op: typeof ANCHOR_INTERVAL_OP.SetEnd }>,
): SeriesResult {
  const result = setEndKeepingReturn(
    root.histories, series, intent.featureId, intent.anchorId, intent.newEnd, calendar, intent.endsWithChildren,
  );
  if (!result.ok || intent.restoreParentChoice !== RESTORE_PARENT_CHOICE.Later) return result;
  const entries = root.histories.find((h) => h.featureId === intent.featureId)?.series.entries;
  if (entries === undefined) return result;
  const index = entries.findIndex((e) => e.anchor.id === intent.anchorId);
  const extended = extendedIntervalOf(entries, index, intent.newEnd, calendar);
  if (extended === null) return result;
  const later = laterDifferentParentOf(entries, index, intent.featureId, extended, calendar);
  if (later === null) return result;
  // 延ばした期間の所属はユーザーが選んだので、その年の記録は歴史の錨にする。
  const split = splitSeriesAt(result.series, intent.featureId, extended.start, calendar, 'userEdit');
  const rewritten = split.entries.map((entry) => {
    if (compareTime(entry.start, extended.start, calendar) !== 0) return entry;
    if (!entry.anchor.snapshot.features.some((f) => f.id === intent.featureId)) return entry;
    return withEntrySnapshot(
      withWriteMark(entry, 'userEdit'),
      createAnchorSnapshot(
        entry.anchor.snapshot.features.map((f) => {
          if (!isAreaFeature(f) || f.id !== intent.featureId) return f;
          // 直轄領の印は元の上位領域の分け残しの印なので、所属を変えるなら外す。
          const base = isDirectDomainLeaf(f) ? withoutDirectDomainMark(f) : f;
          // 画面で選んだ最上位なので、より新しい記録に印が無くても、利用者が選んだ印を付ける。
          return withChosenParentId(base, later.parentId);
        }),
        entry.anchor.snapshot.vertices,
      ),
    );
  });
  return { ok: true, series: normalizeSeries(rewritten, calendar) };
}

/**
 * 存続期間を編集した後の記録。押す前の予告に使う。確定と同じ {@link editIntervalState} を
 * 通すので、予告と結果は食い違わない。
 */
export function previewAnchorIntervalForRoot(
  root: DomainRoot,
  intent: AnchorIntervalEditIntent,
): ReturnType<typeof editIntervalState> {
  return editIntervalState(root, intent);
}

/**
 * 存続期間を編集した後の記録を組み立てる。より新しい年の重なりも、頂点の座標の食い違いも
 * 調べない。確定するときは {@link createLiveIntervalBinding} を通すこと。
 *
 * 地物が存在しなくなる期間でも、それを指す下位領域の所属は書き換えない。その年は、
 * 読む側が最上位として扱う。断られたら、理由をそのまま返す。
 */
function editIntervalState(
  root: DomainRoot,
  intent: AnchorIntervalEditIntent,
  pendingAttributeAt?: TimePoint,
):
  | {
      readonly ok: true;
      readonly finalState: DomainRoot;
      /**
       * 延ばした期間の頂点を隣と揃える前の記録。新しく存在するようになった期間を数えるのに使う
       * （`newlyEffectiveSpans`）。揃えた後の記録では、期間の変わらない隣まで数えてしまう。
       */
      readonly movedState: DomainRoot;
      /** 書き換えた地物。編集した地物、所属が変わった下位領域、期間が変わった上位領域と直轄領。 */
      readonly touched: readonly FeatureId[];
      readonly promoted: readonly FeatureId[];
      readonly cascaded: readonly CascadedEnd[];
      readonly restored: readonly RestoredChild[];
      readonly leafPeriods: readonly LeafPeriod[];
      readonly landGained: readonly TimeInterval[];
    }
  | { readonly ok: false; readonly reason: IntervalRejectReason } {
  if (intervalIntentChangesNothing(root, intent)) return { ok: false, reason: { code: 'noChange' } };
  const nextStart = nextStartOfUnchangedPeriod(root, intent);
  if (nextStart !== undefined) return { ok: false, reason: { code: 'endLeavesPeriodUnchanged', nextStart } };
  if (intent.op === ANCHOR_INTERVAL_OP.EndHere) {
    const series = root.histories.find((h) => h.featureId === intent.featureId)?.series;
    if (series !== undefined) {
      const refusal = endHereSurvivalRefusal(
        series, intent.featureId, intent.at, calendar, () => liveExistenceIndex(root, calendar), intent.anchorId,
      );
      if (refusal === 'endHereNoSurvivingPeriod') return { ok: false, reason: { code: refusal } };
    }
  }
  const edited = editFeatureInterval(
    root.histories,
    intent.featureId,
    (series) =>
      intent.op === ANCHOR_INTERVAL_OP.SetEnd
        ? runSetEndWithRestoreChoice(root, series, intent)
        : runIntervalOp(root, series, intent, intent.anchorId),
    calendar,
    // 新しい頂点と輪の id は、吸着の控えにある頂点の id も避ける。記録には無い id なので、
    // 避けないと、控えが別の頂点を指してしまう。
    { avoidIds: collectRawIds(root), ...(pendingAttributeAt === undefined ? {} : { pendingAttributeAt }) },
  );
  if (!edited.ok) {
    return { ok: false, reason: edited.reason ?? { code: 'anchorNotFound', id: intent.anchorId } };
  }
  // 結果の記録が編集の前と同じなら、断る。何も変わらない操作を、取り消しの履歴に積まないため。
  //
  // 末端地物が下位領域を得た年の歴史の錨を消しても、同じ年に同じ歴史の錨がまたできて、
  // 元と同じ記録になることがある。
  const endsAsRead = intent.op === ANCHOR_INTERVAL_OP.ChangeStart || intent.op === ANCHOR_INTERVAL_OP.Delete;
  if (sameRecords(root, { ...root, histories: edited.histories }, endsAsRead)) {
    if (intent.op === ANCHOR_INTERVAL_OP.ChangeStart) {
      return { ok: false, reason: { code: 'startLeavesRecordsUnchanged' } };
    }
    const deleted = intent.op !== ANCHOR_INTERVAL_OP.Delete
      ? undefined
      : root.histories.find((h) => h.featureId === intent.featureId)
          ?.series.entries.find((e) => e.anchor.id === intent.anchorId);
    return {
      ok: false,
      reason: deleted === undefined ? { code: 'noChange' } : { code: 'deleteChangesNothing', at: deleted.start },
    };
  }
  // 延びた期間の角を、隣の面情報と同じ頂点にする。事前の確認も確定も、同じこの処理を通る。
  const movedState: DomainRoot = { ...root, histories: edited.histories };
  // 上位領域と一緒に終わったままだった下位領域が戻るなら、先に、隣と食い違う頂点を分ける。
  const separated = separateReturnedCorners(
    root.histories, edited.histories, calendar, () => leafPeriodMint(edited.histories, collectRawIds(root)),
  );
  const shared = shareCornersInExtendedSpans(root.histories, separated, root.snapMarks, calendar);
  const written: DomainRoot =
    shared.histories === edited.histories
      ? movedState
      : shared.snapMarks === root.snapMarks || shared.snapMarks === undefined
        ? { ...root, histories: shared.histories }
        : { ...root, histories: shared.histories, snapMarks: shared.snapMarks };
  const finalState = intent.op === ANCHOR_INTERVAL_OP.Delete ? pruneSelectionRenames(written) : written;
  // 消した歴史の錨が、下位領域のためにまた作られるときだけ、自動配色まで行ってから比べる。
  // 色の違いだけが残り、確定すると同じ記録に戻ることがある。
  if (intent.op === ANCHOR_INTERVAL_OP.Delete) {
    const deleted = root.histories.find((h) => h.featureId === intent.featureId)
      ?.series.entries.find((e) => e.anchor.id === intent.anchorId);
    const previous = deleted?.anchor.snapshot.features.find((f) => f.id === intent.featureId);
    if (deleted !== undefined && previous?.kind === FEATURE_KIND.Aggregate && previous.color.autoColorEnabled) {
      const rebuilt = finalState.histories.find((h) => h.featureId === intent.featureId)?.series.entries
        .find((e) => compareTime(e.start, deleted.start, calendar) === 0)?.anchor.snapshot.features
        .find((f) => f.id === intent.featureId);
      if (rebuilt?.kind === FEATURE_KIND.Aggregate && rebuilt.color.autoColorEnabled &&
          !colorInfoEqual(previous.color, rebuilt.color)) {
        const trial = maybeComposeAutoRecolor(
          intervalSwapCommand(root, finalState, [intent.featureId]), root, deleted.start,
        ).execute(root).state;
        if (sameRecords(root, trial, true)) return { ok: false, reason: { code: 'deleteChangesNothing', at: deleted.start } };
      }
    }
  }
  return {
    ok: true,
    finalState,
    movedState,
    touched: [intent.featureId, ...edited.promoted, ...edited.restored.map((r) => r.featureId), ...edited.landRewritten, ...changedHistoryIds(edited.histories, separated)],
    promoted: edited.promoted,
    cascaded: edited.cascaded,
    restored: edited.restored,
    leafPeriods: edited.leafPeriods,
    landGained: edited.landGained,
  };
}

/**
 * 存続期間の編集を、取り消しの 1 回分にする。作り直しで直轄領ができたり消えたりしたら、
 * それも数える。変わった地物が 1 つなら、「元に戻す」にその名前を出せる。
 */
function intervalSwapCommand(
  root: DomainRoot,
  finalState: DomainRoot,
  touched: readonly DomainId[],
  label: UiCommandLabel = UI_COMMAND_LABEL.Interval,
): Command<DomainRoot> {
  const before = new Set<DomainId>(root.histories.map((h) => h.featureId));
  const after = new Set<DomainId>(finalState.histories.map((h) => h.featureId));
  const created = touched.filter((id) => !before.has(id));
  // 記録ごと消えた上位領域は、書き換えた地物に入っていないことがある。見ている年から
  // 存在しなくなるだけの地物とは分けて数える。
  const deleted = [...before].filter((id) => !after.has(id));
  const survived = touched.filter((id) => before.has(id) && after.has(id));
  const forward: CommandResult = createCommandResult({ survived, created, deleted });
  return createStateSwapCommand(label, root, finalState, forward);
}

/**
 * 終わりを延ばすとき、「元に戻す」に出す名前を調べる時点。新しい終わりの時点では、
 * 地物が存在しないか、次の歴史の錨の名前になる。
 *
 * - 末端地物: 元の終わり。延ばした先でも、この歴史の錨の姿で存在する。
 * - 集約地物: この歴史の錨の期間のうち、実際に存在していた期間の始まり。下位領域も同じ年に
 *   終わっていると、元の終わりには存在しない。
 * - 終わりを外すとき: この歴史の錨の開始。
 *
 * どれでも調べられなければ undefined。操作名だけを出す。
 */
export function anchorIntervalUndoLabelTime(
  root: DomainRoot,
  intent: AnchorIntervalEditIntent,
): TimePoint | undefined {
  if (intent.op !== ANCHOR_INTERVAL_OP.SetEnd) return undefined;
  const entries = root.histories.find((h) => h.featureId === intent.featureId)?.series.entries;
  const index = entries?.findIndex((e) => e.anchor.id === intent.anchorId) ?? -1;
  const entry = index >= 0 ? entries?.[index] : undefined;
  if (entries === undefined || entry === undefined || entry.end === null) return undefined;
  if (intent.newEnd === null) return entry.start;
  if (compareTime(entry.end, intent.newEnd, calendar) >= 0) return undefined;
  const record = entry.anchor.snapshot.features.find((f) => f.id === intent.featureId);
  if (record === undefined) return undefined;
  const endedAt = endTime(entry.end);
  if (record.kind === FEATURE_KIND.Leaf) return endedAt;
  const windowEnd = effectiveEnd(entries, index, calendar) ?? endedAt;
  if (compareTime(entry.start, windowEnd, calendar) >= 0) return undefined;
  for (const iv of existenceIntervals(liveExistenceIndex(root, calendar), intent.featureId)) {
    const overlaps =
      compareTime(iv.start, windowEnd, calendar) < 0 &&
      (iv.end === null || compareTime(iv.end, entry.start, calendar) > 0);
    if (overlaps) return compareTime(iv.start, entry.start, calendar) > 0 ? iv.start : entry.start;
  }
  // 延ばした先で、下位領域がある年に初めて存在する形もある。次の歴史の錨が元の終わりより後に
  // 始まるなら、元の終わりの時点で調べる。
  const next = entries[index + 1];
  return next === undefined || compareTime(next.start, endedAt, calendar) > 0
    ? endedAt
    : undefined;
}

/** 存続期間の編集の案。結果の記録は、先に組み立ててある。断られた理由を、型のまま返すため。 */
export interface IntervalSnapshot {
  /**
   * 順に当てる操作。右サイドバーの［保存］は、開始・終了と名前などを、取り消しの
   * 1 回分にまとめる。
   */
  readonly steps: readonly RecordEditStep[];
  /** 組み立てた時の根と、その結果。重なりの解決の［適用］のときに根が変わっていれば組み立て直す。 */
  readonly base: DomainRoot;
  readonly edited: EditedSteps;
}

/** 確定の手続きに渡す前の組み立て。断られたら、その理由を返す。 */
export type IntervalPreparation =
  | {
      readonly ok: false;
      readonly reason: IntervalRejectReason;
      /**
       * 名前などと一緒には保存できないときの、存続期間だけの案。拒否時のメッセージで「片方ずつなら
       * 保存できる」と案内するため、呼び出し元はこの案を処理に渡し、それも拒否された場合はその
       * 理由を表示する。
       */
      readonly alone?: EditProposal<IntervalSnapshot>;
    }
  | {
      readonly ok: true;
      /**
       * 手続き（{@link LiveIntervalBinding.startProcessWithProgress}）と、重なりの解決の
       * ［適用］に渡す案。
       */
      readonly proposal: EditProposal<IntervalSnapshot>;
      readonly cascaded: readonly CascadedEnd[];
      /** 終わりを外す・後ろへ延ばした期間で元の所属へ戻した下位領域。 */
      readonly restored: readonly RestoredChild[];
      /**
       * 集約地物を延ばした期間のうち、下位領域が無いので末端地物にした期間（古い順）。
       * ステータスバーに出す。
       */
      readonly leafPeriods: readonly LeafPeriod[];
      /** 自動配色まで済ませてあるか（操作が 2 つ以上のとき）。真なら、記録する側では行わない。 */
      readonly recolored: boolean;
      /** 記録するときに自動配色を合わせる時点と、元に戻す枠の名前を引く時点。 */
      readonly recolorAt: TimePoint;
      readonly undoLabelAt: TimePoint;
    };

/** 確定の手続きの結果。断りの `message` は、そのままステータスバーに出せる。 */
export type IntervalProcessStart =
  | { readonly ok: false; readonly reason: IntervalRejectReason }
  | (Extract<IntervalPreparation, { readonly ok: true }> & { readonly result: ProcessResult<DomainRoot> });

export interface LiveIntervalBinding {
  /**
   * 操作を順に適用して、取り消し 1 回分の案にする。どれか 1 つでも拒否されれば、全体を拒否する。
   * `edited` は、いまの記録に同じ操作を適用した結果がすでにあるときに渡す。大きな地図では、1 回に約
   * 0.1 秒かかる。
   */
  readonly prepare: (steps: readonly RecordEditStep[], edited?: ReturnType<typeof editRecordSteps>) => IntervalPreparation;
  /** 組み立てた提案を、画面へ譲りながら確定の手続きに掛ける。画面からの確定はこれで進む。 */
  readonly startProcessWithProgress: (
    proposal: EditProposal<IntervalSnapshot>,
    request: ProgressRequest<DomainRoot>,
  ) => void;
  /** 組み立てと手続きを、譲らずに最後まで進める。 */
  readonly start: (...steps: RecordEditStep[]) => IntervalProcessStart;
  /** 重なりの解決の［適用］。進んでいる間も、［キャンセル］と Escape でやめられる。 */
  readonly applyResolutionsWithProgressFor: (
    proposal: EditProposal<IntervalSnapshot>,
  ) => (resolutions: readonly Resolution[], request: ProgressRequest<DomainRoot>) => void;
}

/**
 * 存続期間の編集で、地図が変わり始める最初の年。確定の手続きはこの年から後を調べ、自動配色もこの
 * 年の隣で決める。
 *
 * 編集の前と後の、開始か終わりの早いほうになる。終わりを外すか延ばすなら元の終わり、
 * 開始を動かすなら新旧の早いほう、歴史の錨を消すならその開始、終わらせるならその年。
 */
export function intervalEffectTime(root: DomainRoot, intent: AnchorIntervalEditIntent): TimePoint {
  if (intent.op === ANCHOR_INTERVAL_OP.EndHere) return intent.at;
  const entries = root.histories.find((h) => h.featureId === intent.featureId)?.series.entries ?? [];
  const i = entries.findIndex((e) => e.anchor.id === intent.anchorId);
  const entry = entries[i];
  // 錨が見つからなければ組み立てが断っているので、使われない。
  if (entry === undefined) return timePointYear(0);
  const earlier = (a: TimePoint, b: TimePoint): TimePoint => (compareTime(a, b, calendar) <= 0 ? a : b);
  switch (intent.op) {
    case ANCHOR_INTERVAL_OP.ChangeStart:
      return earlier(entry.start, intent.newStart);
    case ANCHOR_INTERVAL_OP.SetEnd: {
      const before = effectiveEnd(entries, i, calendar);
      const after = intent.newEnd ?? entries[i + 1]?.start ?? null;
      if (before === null) return after ?? entry.start;
      return after === null ? before : earlier(before, after);
    }
    case ANCHOR_INTERVAL_OP.Delete:
    default:
      return entry.start;
  }
}

/** 終わりを外すか後ろへ動かして、地物の効く期間が延びる操作か。 */
function extendsEnd(root: DomainRoot, intent: AnchorIntervalEditIntent): boolean {
  if (intent.op !== ANCHOR_INTERVAL_OP.SetEnd) return false;
  const entries = root.histories.find((h) => h.featureId === intent.featureId)?.series.entries ?? [];
  const i = entries.findIndex((e) => e.anchor.id === intent.anchorId);
  return extendedIntervalOf(entries, i, intent.newEnd, calendar) !== null;
}

/** 確定の手続きに順に当てる操作（存続期間の操作か、名前・見た目などを書く操作）。 */
export type RecordEditStep = AnchorIntervalEditIntent | PropertySaveStep;

interface MovedInterval {
  readonly before: DomainRoot;
  readonly after: DomainRoot;
}

/**
 * 操作名。歴史の錨の削除と、存続期間の保存を分ける。名前なども一緒に保存したら「基本情報の
 * 変更」。
 */
export function recordEditCommandLabel(steps: readonly RecordEditStep[]): UiCommandLabel {
  const [first] = steps;
  if (steps.length === 1 && first !== undefined && 'op' in first && first.op === ANCHOR_INTERVAL_OP.Delete) {
    return UI_COMMAND_LABEL.DeleteAnchor;
  }
  return steps.every((s) => 'op' in s) ? UI_COMMAND_LABEL.Interval : UI_COMMAND_LABEL.Edit;
}

/** 操作を順に当てた結果。 */
interface EditedSteps {
  /** 最後の操作より前の操作を、自動配色まで合わせて 1 つずつ確定する命令（当てる順）。 */
  readonly earlier: readonly Command<DomainRoot>[];
  /** 最後の操作の直前の根。 */
  readonly beforeLast: DomainRoot;
  /**
   * 最後の操作を適用した記録。重なりの解決で形が変わることがあるため、自動配色はまだ行っていない。
   */
  readonly finalState: DomainRoot;
  /** 確定で生き残りとして言う地物（対象と、最上位になった子・上位領域の下へ戻った子）。 */
  readonly touched: readonly FeatureId[];
  readonly cascaded: readonly CascadedEnd[];
  readonly restored: readonly RestoredChild[];
  readonly leafPeriods: readonly LeafPeriod[];
  /**
   * 存続期間の操作ごとの、前と後の記録。新しく存在するようになった期間を求めるのに使う。
   * 後の記録は、頂点を隣と揃える前のもの。
   */
  readonly moved: readonly MovedInterval[];
  /** 編集が効き始める最初の年。 */
  readonly effectAt: TimePoint;
  /** 最後の操作の自動配色を合わせる時点。 */
  readonly recolorAt: TimePoint;
  /** 最後以外の操作ごとの、自動配色を合わせた時点と、合わせた後の根。 */
  readonly settled: readonly { readonly at: TimePoint; readonly root: DomainRoot }[];
  /**
   * 最後の操作より前に終わりを延ばしたとき、延ばした期間の自動配色を行う時点。全部の操作の後に
   * 行う。すぐに行うと、色の変わる年に歴史の錨ができて期間が 2 つに分かれ、続く操作がその先に
   * 届かない。
   */
  readonly extensionRecolorAt: TimePoint | null;
  readonly undoLabelAt: TimePoint;
}

/** 開始を動かす操作。 */
type ChangeStartIntent = Extract<AnchorIntervalEditIntent, { op: typeof ANCHOR_INTERVAL_OP.ChangeStart }>;

/**
 * `steps[k]` を、直前の記録 `before` に適用できる形にしたもの。前の操作で動かした歴史の錨が、1 つ
 * 古い歴史の錨と同じ内容になって消えていたら、移動先の時点の歴史の錨に適用する。
 */
export function stepOnAnchorAt(
  before: DomainRoot,
  steps: readonly RecordEditStep[],
  k: number,
): RecordEditStep {
  const step = steps[k]!;
  if (!('op' in step)) return step;
  const series = before.histories.find((h) => h.featureId === step.featureId)?.series;
  if (series === undefined || series.entries.some((e) => e.anchor.id === step.anchorId)) return step;
  const moved = steps.slice(0, k).find(
    (s): s is ChangeStartIntent => 'op' in s && s.op === ANCHOR_INTERVAL_OP.ChangeStart && s.anchorId === step.anchorId,
  );
  const now = moved === undefined ? undefined : resolveAt(series, moved.newStart, calendar);
  return now?.kind === 'present' ? { ...step, anchorId: now.entry.anchor.id } : step;
}

/**
 * 名前などと存続期間を一緒に保存できなければ、その理由。名前などは見ている年の歴史の錨に、
 * 存続期間は選んでいる歴史の錨に当たる。2 つが別だと、入力が消えたり、触っていない歴史の錨に
 * 書いたりする。
 */
function mixedAnchorRefusal(root: DomainRoot, steps: readonly RecordEditStep[]): IntervalRejectReason | null {
  for (const save of steps) {
    if ('op' in save) continue;
    const series = root.histories.find((h) => h.featureId === save.featureId)?.series;
    if (series === undefined) continue;
    const effective = resolveAt(series, save.editTime, calendar);
    if (effective.kind !== 'present') continue;
    for (const step of steps) {
      if (!('op' in step) || step.anchorId === effective.entry.anchor.id) continue;
      const selected = series.entries.find((e) => e.anchor.id === step.anchorId);
      if (selected !== undefined) {
        return { code: 'intervalOfOtherAnchor', savedAt: save.editTime, anchorStart: selected.start };
      }
    }
  }
  return null;
}

/**
 * 操作を順に当てた結果。次の操作は、前の操作の自動配色まで済ませた記録に当てる。
 * 1 つずつ保存したときと同じ記録になる。例外は {@link EditedSteps.extensionRecolorAt}。
 * どれかが断られたら、全体を断る。
 *
 * `outlinesAt` は、途中の自動配色で隣を調べるときの形（{@link resolvedOutlines}）。
 */
export function editRecordSteps(
  root: DomainRoot,
  steps: readonly RecordEditStep[],
  outlinesAt?: OutlinesAt,
): (EditedSteps & { readonly ok: true }) | { readonly ok: false; readonly reason: IntervalRejectReason } {
  const intervals = steps.filter((s) => 'op' in s);
  const mixed = mixedAnchorRefusal(root, steps);
  if (mixed !== null) return { ok: false, reason: mixed };
  let state = root;
  let beforeLast = root;
  const earlier: Command<DomainRoot>[] = [];
  const touched = new Set<FeatureId>();
  const cascaded: CascadedEnd[] = [];
  const restored: RestoredChild[] = [];
  const leafPeriods: LeafPeriod[] = [];
  const moved: MovedInterval[] = [];
  const effects: TimePoint[] = [];
  const settled: { at: TimePoint; root: DomainRoot }[] = [];
  let recolorAt = timePointYear(0);
  let extensionRecolorAt: TimePoint | null = null;
  let savedAt: TimePoint | undefined;
  let extendedAt: TimePoint | undefined;
  let startedAt: TimePoint | undefined;
  for (const i of steps.keys()) {
    const before = state;
    beforeLast = before;
    const step = stepOnAnchorAt(before, steps, i);
    let changed: readonly FeatureId[] = [step.featureId];
    let extended = false;
    if ('op' in step) {
      // 名前などの保存で見ている年に歴史の錨ができるなら、先に終わりを外すときに、その年の写しを
      // 消さない。
      const pending = step.op === ANCHOR_INTERVAL_OP.SetEnd && step.newEnd === null
        ? steps.slice(i + 1).find((later) => {
          if ('op' in later || later.featureId !== step.featureId) return false;
          const shown = featureByIdAt(root, later.editTime, later.featureId);
          return shown !== undefined && !propertyValuesEqual(later.attributes, valuesFromFeature(shown));
        })
        : undefined;
      const edited = editIntervalState(before, step, pending !== undefined && !('op' in pending) ? pending.editTime : undefined);
      if (!edited.ok) return edited;
      state = edited.finalState;
      moved.push({ before, after: edited.movedState });
      changed = edited.touched;
      cascaded.push(...edited.cascaded);
      restored.push(...edited.restored);
      leafPeriods.push(...edited.leafPeriods);
      const effectAt = intervalEffectTime(before, step);
      // 終わりを外した集約地物は、最後に存在した年から、1 枚の面か、直轄領を持つ集約地物として
      // 続く。自動配色も、その年の隣で決める。
      const stepEffectAt = edited.landGained
        .map((interval) => interval.start)
        .reduce((a, b) => (compareTime(a, b, calendar) <= 0 ? a : b), effectAt);
      effects.push(stepEffectAt);
      recolorAt = stepEffectAt;
      extended = extendsEnd(before, step);
      extendedAt ??= anchorIntervalUndoLabelTime(before, step);
      if (step.op === ANCHOR_INTERVAL_OP.ChangeStart) {
        startedAt = step.newStart;
        if (extensionRecolorAt !== null && compareTime(step.newStart, extensionRecolorAt, calendar) > 0) {
          extensionRecolorAt = step.newStart;
        }
      }
    } else {
      const feature = featureByIdAt(before, step.editTime, step.featureId);
      if (feature === undefined) return { ok: false, reason: { code: 'absentAtSaveTime', at: step.editTime } };
      // 名前などを先に保存する順でも、開始年を表示している年より新しい年へ動かすと、書き込んだ
      // 歴史の錨がその年から外れる。
      if (intervals.some((s) => s.op === ANCHOR_INTERVAL_OP.ChangeStart && compareTime(s.newStart, step.editTime, calendar) > 0)) {
        return { ok: false, reason: { code: 'startPassesSaveTime', at: step.editTime } };
      }
      // 前の操作の自動配色で色が変わっていれば、利用者が変えていない項目は、その色に合わせる。
      // 1 つずつ保存したときと同じ結果にするため。
      const shown = featureByIdAt(root, step.editTime, step.featureId);
      const rebased = shown === undefined
        ? step.attributes
        : rebasePropertyValues(step.attributes, valuesFromFeature(shown), valuesFromFeature(feature));
      // 自動配色を無効にして保存するときは、無効にした時点で表示されていた色を残す。前の操作で塗り
      // 直された色に合わせると、その色が手動で設定した色になってしまう。
      const { fillColor, fillOpacity, selectedColor, selectedOpacity } = step.attributes;
      const attributes = shown?.color.autoColorEnabled === true && step.attributes.autoColorEnabled === false
        ? { ...rebased, fillColor, fillOpacity, selectedColor, selectedOpacity }
        : rebased;
      state = applyEditProposal(
        before,
        createEditProposal(step.featureId, step.editTime, {
          feature: featureWithEditValues(feature, attributes),
          vertices: [],
        }),
        calendar,
      );
      effects.push(step.editTime);
      recolorAt = step.editTime;
      savedAt = step.editTime;
    }
    for (const id of changed) touched.add(id);
    if (i < steps.length - 1) {
      const swap = intervalSwapCommand(before, state, changed);
      if (extended) {
        extensionRecolorAt = recolorAt;
        earlier.push(swap);
        continue;
      }
      const command = maybeComposeAutoRecolor(swap, before, recolorAt, outlinesAt?.(recolorAt));
      earlier.push(command);
      state = command.execute(before).state;
      settled.push({ at: recolorAt, root: state });
    }
  }
  // 名前などを先に保存し、開始をより古い年へ動かし、終わりを見ている年以前にした形。
  if (savedAt !== undefined && featureByIdAt(state, savedAt, steps[0]!.featureId) === undefined) {
    return { ok: false, reason: { code: 'absentAtSaveTime', at: savedAt } };
  }
  return {
    ok: true,
    earlier,
    beforeLast,
    finalState: state,
    touched: [...touched],
    cascaded,
    restored,
    leafPeriods,
    moved,
    effectAt: effects.reduce((a, b) => (compareTime(a, b, calendar) <= 0 ? a : b)),
    recolorAt,
    settled,
    extensionRecolorAt,
    undoLabelAt: savedAt ?? extendedAt ?? startedAt ?? recolorAt,
  };
}

/** ある時点で、自動配色の隣り合いを見る形へ読み替える口。 */
type OutlinesAt = (at: TimePoint) => (features: readonly Feature[]) => readonly Feature[];

/**
 * 重なりの解決で変わった形を、途中の記録に当てはめて読む関数。途中の自動配色は重なったままの形で
 * 決めるため、解決後に隣り合う面が同じ色になりうる。読み替えるのは、`featureId` の形が最終の記録と
 * 同じものだけ。
 */
function resolvedOutlines(trial: DomainRoot, final: DomainRoot, featureId: FeatureId): OutlinesAt {
  const ringsOf = (f: Feature | undefined) => (f?.kind === FEATURE_KIND.Leaf ? f.shape.rings : undefined);
  const sameRings = (a: Feature | undefined, b: Feature | undefined): boolean => {
    const [x, y] = [ringsOf(a), ringsOf(b)];
    if (x === undefined || y === undefined) return a?.kind === b?.kind;
    return sameRingOutlines(x, y);
  };
  return (at) => {
    const was = new Map(featuresAt(trial, at).map((f) => [f.id, f]));
    const now = new Map(featuresAt(final, at).map((f) => [f.id, f]));
    return (features) =>
      !sameRings(features.find((f) => f.id === featureId), was.get(featureId))
        ? features
        : features.flatMap((f) => {
            const before = was.get(f.id);
            const after = now.get(f.id);
            if (f.kind !== FEATURE_KIND.Leaf || before === undefined || !sameRings(f, before)) return [f];
            if (after === undefined) return [];
            return after.kind === FEATURE_KIND.Leaf ? [{ ...f, shape: after.shape }] : [f];
          });
  };
}

/** 2 つの組み立てで、途中の自動配色が同じ色になったか。 */
function sameSettledColors(a: EditedSteps, b: EditedSteps): boolean {
  return a.settled.every(({ at, root }, i) => {
    const colors = new Map(featuresAt(root, at).map((f) => [f.id, f.color]));
    const others = featuresAt(b.settled[i]!.root, at);
    return others.length === colors.size && others.every((f) => colors.get(f.id)?.fillColor === f.color.fillColor);
  });
}

/**
 * 操作を順に適用した結果を記録するコマンド。操作が 2 つ以上なら、最後の操作の自動配色も直前の記録と
 * 比べてここで行う。記録する側は保存前の記録と比べるので、1 つずつ保存したときと違う色になる。
 * 操作が 1 つなら、記録する側に任せる。`base` は保存前の記録。
 */
function recordStepsCommand(
  base: DomainRoot,
  { earlier, beforeLast, finalState: trial, touched, recolorAt, extensionRecolorAt }: EditedSteps,
  finalState: DomainRoot,
  featureId: FeatureId,
  label: UiCommandLabel,
  alsoTouched: readonly DomainId[] = [],
): Command<DomainRoot> {
  const last = intervalSwapCommand(beforeLast, finalState, [...touched, ...alsoTouched], label);
  if (earlier.length === 0) return last;
  const outlines = finalState === trial ? undefined : resolvedOutlines(trial, finalState, featureId)(recolorAt);
  const whole = createCompositeCommand(
    label, [...earlier, maybeComposeAutoRecolor(last, beforeLast, recolorAt, outlines)],
  );
  return extensionRecolorAt === null ? whole : maybeComposeAutoRecolor(whole, base, extensionRecolorAt);
}

/**
 * 右サイドバーの［保存］の横に表示する、存続期間の変更内容の 1 行。確定時と同じ組み立てを試して
 * 求める。却下されるときと、変更がないときは null。
 */
export function intervalChangeOf(
  root: DomainRoot,
  intents: readonly IntervalBoundaryIntent[],
): { readonly before: TimeInterval; readonly after: TimeInterval; readonly series: AnchorSeries } | null {
  const [first] = intents;
  const edited = first === undefined ? null : editRecordSteps(root, intents);
  if (first === undefined || edited === null || !edited.ok) return null;
  const spanIn = (series: AnchorSeries | undefined, anchorId: AnchorId): TimeInterval | null => {
    const entries = series?.entries ?? [];
    const i = entries.findIndex((e) => e.anchor.id === anchorId);
    return i < 0 ? null : { start: entries[i]!.start, end: effectiveEnd(entries, i, calendar) };
  };
  const before = spanIn(root.histories.find((h) => h.featureId === first.featureId)?.series, first.anchorId);
  // 動かした歴史の錨が残っていなければ、その期間を受け持つ歴史の錨を読む
  // （{@link stepOnAnchorAt}）。
  const probe = stepOnAnchorAt(edited.finalState, [...intents, first], intents.length);
  const series = edited.finalState.histories.find((h) => h.featureId === first.featureId)?.series;
  const after = 'op' in probe ? spanIn(series, probe.anchorId) : null;
  if (before === null || after === null || series === undefined) return null;
  return sameTimePoint(before.start, after.start) && sameTimePoint(before.end, after.end) ? null : { before, after, series };
}

/** 操作を順に確定した後の根（自動配色まで。記録はしない）。 */
export function rootAfterSteps(
  root: DomainRoot,
  steps: readonly RecordEditStep[],
): { readonly ok: true; readonly root: DomainRoot } | { readonly ok: false; readonly reason: IntervalRejectReason } {
  const edited = editRecordSteps(root, steps);
  if (!edited.ok) return edited;
  const command = recordStepsCommand(root, edited, edited.finalState, edited.touched[0]!, recordEditCommandLabel(steps));
  const colored = edited.earlier.length > 0 ? command : maybeComposeAutoRecolor(command, root, edited.recolorAt);
  return { ok: true, root: colored.execute(root).state };
}

/**
 * 編集で新しく有効になった期間。編集の前後で、その系列の歴史の錨が変わった期間のうち、編集後に
 * 存在する期間。
 */
function newlyEffectiveSpans(before: FeatureHistory | undefined, after: FeatureHistory): readonly TimeInterval[] {
  const cuts = distinctAnchorTimes(before === undefined ? [after] : [before, after], calendar);
  const spans: { start: TimePoint; end: TimePoint | null }[] = [];
  cuts.forEach((at, i) => {
    const now = resolveAt(after.series, at, calendar);
    if (now.kind !== 'present') return;
    const was = before === undefined ? undefined : resolveAt(before.series, at, calendar);
    if (was?.kind === 'present' && was.entry.anchor === now.entry.anchor) return;
    const end = cuts[i + 1] ?? null;
    const last = spans[spans.length - 1];
    if (last !== undefined && last.end !== null && compareTime(last.end, at, calendar) === 0) last.end = end;
    else spans.push({ start: at, end });
  });
  return spans;
}

/**
 * 開始年を動かして座標が食い違った年 `at` に、地物がもとから存在していた場合、どちらの形になるかを
 * 返す。`previous` は 1 つ前の記録の形、`own` は動かした歴史の錨の形。もとから存在しない年や、形が
 * 変わらない年、ほかの操作では null。
 */
function startMoveShapeAt(
  base: DomainRoot,
  intent: AnchorIntervalEditIntent | undefined,
  at: TimePoint,
): { readonly shape: 'previous' | 'own'; readonly oldStart: TimePoint; readonly newStart: TimePoint } | null {
  if (intent?.op !== ANCHOR_INTERVAL_OP.ChangeStart) return null;
  const series = base.histories.find((h) => h.featureId === intent.featureId)?.series;
  const target = series?.entries.find((e) => e.anchor.id === intent.anchorId);
  if (series === undefined || target === undefined || featureByIdAt(base, at, intent.featureId) === undefined) return null;
  const moved = changeStart(series, intent.anchorId, intent.newStart, calendar);
  if (!moved.ok) return null;
  const was = resolveAt(series, at, calendar);
  const now = resolveAt(moved.series, at, calendar);
  if (was.kind === 'present' && now.kind === 'present' && was.entry.anchor.id === now.entry.anchor.id) return null;
  const own = now.kind === 'present' && now.entry.anchor.id === intent.anchorId;
  return { shape: own ? 'own' : 'previous', oldStart: target.start, newStart: intent.newStart };
}

/**
 * 拒否メッセージ。座標の食い違いなら、どの地物のどの年かを示す。ほかは `editRejectionMessage` と
 * 同じ文。`base` は編集前の記録。
 */
function intervalRejectionText(
  rejected: RejectedResult,
  intent: AnchorIntervalEditIntent | undefined,
  base: DomainRoot,
): string {
  const detail = rejected.detail;
  const divergence = Array.isArray(detail) ? detail.find(isVertexDivergence) : undefined;
  if (divergence === undefined) return editRejectionMessage(tagRejectionOperation(rejected, EDIT_OPERATION.ResolveInterval));
  const year = formatTimePoint(divergence.at);
  // 歴史の錨を消すときは、「○年にも存在するようにすると」とは言わない。
  if (intent?.op === ANCHOR_INTERVAL_OP.Delete) {
    return divergence.partName === null
      ? CONSISTENCY_BINDING_TEXT.anchorDeleteVertexDivergence(divergence.featureName, divergence.otherName, year)
      : CONSISTENCY_BINDING_TEXT.anchorDeleteVertexDivergenceOfPart(
          divergence.featureName,
          divergence.partName,
          divergence.otherName,
          year,
        );
  }
  // もとから存在していた年の形が変わって食い違うときも、「○年にも存在するようにすると」とは
  // 表示しない。
  const change = startMoveShapeAt(base, intent, divergence.at);
  if (change !== null) {
    const { featureName, partName, otherName } = divergence;
    const newStart = formatTimePoint(change.newStart);
    const oldStart = formatTimePoint(change.oldStart);
    return change.shape === 'previous'
      ? CONSISTENCY_BINDING_TEXT.startMovePreviousShapeDivergence(featureName, partName, otherName, year, newStart, oldStart)
      : CONSISTENCY_BINDING_TEXT.startMoveOwnShapeDivergence(featureName, partName, otherName, year, newStart, oldStart);
  }
  return divergence.partName === null
    ? CONSISTENCY_BINDING_TEXT.intervalVertexDivergence(divergence.featureName, divergence.otherName, year)
    : CONSISTENCY_BINDING_TEXT.intervalVertexDivergenceOfPart(
        divergence.featureName,
        divergence.partName,
        divergence.otherName,
        year,
      );
}

function withIntervalText(
  result: ProcessResult<DomainRoot>,
  { steps, base, edited }: IntervalSnapshot,
): ProcessResult<DomainRoot> {
  if (result.status !== PROCESS_STATUS.Rejected) return result;
  // 終わりと一緒に保存したときも、開始を動かす直前の記録から文を決める。
  const intents = steps.filter((s) => 'op' in s);
  const k = Math.max(0, intents.findIndex((s) => s.op === ANCHOR_INTERVAL_OP.ChangeStart));
  return { ...result, message: intervalRejectionText(result, intents[k], edited.moved[k]?.before ?? base) };
}

/**
 * 存続期間の編集の確定の口。右サイドバー・「この年で終了する」・時間軸の右クリックの、
 * どれもここを通る。
 *
 * - 存在する年が増えると、ほかの面と重なることがある。ほかの編集と同じように、増えた重なりだけを
 *   調べて、解決の画面を出す。延ばした地物の、前から存在する年の形は変わらない。
 * - 同じ頂点を別の座標で持つ地物と食い違うときは、断る。どちらの座標にしても、触っていない年の
 *   形が変わるためである。
 *
 * 時点は、暦の上で正しいかだけを調べる。延ばした年には、地物はまだ存在しない。
 */
export function createLiveIntervalBinding(access: DomainRootAccess): LiveIntervalBinding {
  const editedFrom = (root: DomainRoot, { steps, base, edited }: IntervalSnapshot): EditedSteps => {
    if (root === base) return edited;
    const again = editRecordSteps(root, steps);
    // 例外を投げると、手続き側で内部エラーとして却下する。重なりの解決中は記録が変わらないため、
    // 通常は起きない。
    if (!again.ok) throw new Error(`interval edit rejected on re-apply: ${again.reason.code}`);
    return again;
  };
  // 重なりの検出は、世界を一周する輪を持つ面を計算できない。調べられないまま確定しない。
  const circlingViolations = (finalState: DomainRoot): readonly RingHierarchyGateViolation[] =>
    worldCirclingViolationsIntroduced(access.getRoot(), finalState).map((violation) => ({
      ...violation, operation: EDIT_OPERATION.ResolveInterval,
    }));
  const portsFor = (proposal: EditProposal<IntervalSnapshot>): UnboundConsistencyPorts<IntervalSnapshot> => ({
    applyProposal: (current, p) => editedFrom(current, p.snapshot).finalState,
    checkTime: checkTimeOver,
    checkConstraints: (resultState) =>
      vertexDivergencesIntroduced(access.getRoot(), resultState, proposal.anchorTime, proposal.featureId),
    detectSpatial: () => [],
    checkBeforeCommit: circlingViolations,
    makeCommand: (baseline, finalState, touched) =>
      recordStepsCommand(
        baseline, editedFrom(baseline, proposal.snapshot), finalState, proposal.featureId,
        recordEditCommandLabel(proposal.snapshot.steps), touched,
      ),
  });
  const spatialCache = createTerminalShapeCache();
  const detector = introducedOverlapsDetector(createTerminalShapeCache());
  /**
   * 重なりの解決で削るのは、この編集で新しく効くようになった期間だけ。止めないと、
   * 前からあったより新しい年の形まで削れる。
   *
   * 期間は、編集の前後で変わった歴史の錨と、存在の違いから求める。重なりの終わる年のほうが
   * 早ければ、そこで止める。期間に終わりが無ければ、重なりの終わる年だけで止める。
   */
  const stopFor = (proposal: EditProposal<IntervalSnapshot>): StopOf => {
    const sideOf = (root: DomainRoot) => ({
      histories: new Map(root.histories.map((h) => [h.featureId, h])),
      existence: () => liveExistenceIndex(root, calendar),
    });
    const moved = proposal.snapshot.edited.moved.map(({ before, after }) => ({ before: sideOf(before), after: sideOf(after) }));
    const memo = new Map<FeatureId, readonly TimeInterval[]>();
    const spansOf = (historyId: FeatureId): readonly TimeInterval[] => {
      const known = memo.get(historyId);
      if (known !== undefined) return known;
      const spans = moved.flatMap(({ before, after }) => {
        const now = after.histories.get(historyId);
        const was = before.histories.get(historyId);
        if (now === undefined) return [];
        // 直轄領は、自分の記録が同じままでも、上位領域が戻る年に存在し始める。
        const gained = existenceDiff(before.existence(), after.existence(), [historyId]).flatMap((c) => c.gained);
        return now === was ? gained : [...newlyEffectiveSpans(was, now), ...gained];
      });
      memo.set(historyId, spans);
      return spans;
    };
    return (historyId, time) =>
      spansOf(historyId).find(
        (sp) => compareTime(sp.start, time, calendar) <= 0 && (sp.end === null || compareTime(time, sp.end, calendar) < 0),
      )?.end ?? null;
  };
  /** 重なりの解決の［適用］が確定に使う処理。 */
  const resolvePortsFor = (proposal: EditProposal<IntervalSnapshot>): UnboundConsistencyPorts<IntervalSnapshot> => ({
    ...portsFor(proposal),
    // 前の記録から引き継いだだけの形は、期間を動かした直後の形と比べる。編集で作った形は、
    // 編集の前と比べる。
    checkBeforeCommit: (finalState, trialState) => [
      ...ringShapeViolationsIntroduced(access.getRoot(), finalState, trialState).map((violation) => ({
        ...violation, operation: EDIT_OPERATION.ResolveInterval,
      })),
      ...circlingViolations(finalState),
    ],
  });
  /** 重なりを解いた後の形で、途中の自動配色をやり直した案。色が変わらなければ null。 */
  const recoloredProposal = (
    proposal: EditProposal<IntervalSnapshot>,
    result: ProcessResult<DomainRoot>,
  ): EditProposal<IntervalSnapshot> | null => {
    if (result.status !== PROCESS_STATUS.Committed) return null;
    const { featureId, anchorTime, snapshot } = proposal;
    const root = access.getRoot();
    const edited = editedFrom(root, snapshot);
    if (edited.earlier.length === 0) return null;
    const again = editRecordSteps(
      root, snapshot.steps, resolvedOutlines(edited.finalState, result.state, featureId),
    );
    if (!again.ok || sameSettledColors(edited, again)) return null;
    return createEditProposal(featureId, anchorTime, { steps: snapshot.steps, base: root, edited: again });
  };
  const prepare: LiveIntervalBinding['prepare'] = (steps, known) => {
    const root = access.getRoot();
    const edited = known ?? editRecordSteps(root, steps);
    if (!edited.ok) {
      const intervals = steps.filter((s) => 'op' in s);
      if (intervals.length === 0 || !refusesSavingTogether(edited.reason)) return edited;
      const alone = prepare(intervals);
      return alone.ok ? { ...edited, alone: alone.proposal } : alone;
    }
    return {
      ok: true,
      proposal: createEditProposal<IntervalSnapshot>(steps[0]!.featureId, edited.effectAt, { steps, base: root, edited }),
      cascaded: edited.cascaded,
      restored: edited.restored,
      leafPeriods: edited.leafPeriods,
      recolored: edited.earlier.length > 0,
      recolorAt: edited.recolorAt,
      undoLabelAt: edited.undoLabelAt,
    };
  };
  const startPortsFor = (proposal: EditProposal<IntervalSnapshot>): ConsistencyPorts<DomainRoot, IntervalSnapshot> =>
    bindPortsToProposal(access, portsFor(proposal), proposal, spatialCache, detector, stopFor(proposal));
  const startProcess = (proposal: EditProposal<IntervalSnapshot>): ProcessResult<DomainRoot> =>
    withIntervalText(runGuarded(access.getRoot(), proposal, startPortsFor(proposal)), proposal.snapshot);
  const start = (...steps: readonly RecordEditStep[]): IntervalProcessStart => {
    const prepared = prepare(steps);
    if (prepared.ok) return { ...prepared, result: startProcess(prepared.proposal) };
    const alone = prepared.alone === undefined ? undefined : start(...prepared.alone.snapshot.steps);
    return alone?.ok === true && alone.result.status === PROCESS_STATUS.Rejected
      ? alone
      : { ok: false, reason: prepared.reason };
  };
  const applyFor = (proposal: EditProposal<IntervalSnapshot>) =>
    createAccumulatingApplyWithProgress(
      access, resolvePortsFor(proposal), proposal, spatialCache, detector, stopFor(proposal),
      (result) => withIntervalText(result, proposal.snapshot),
    );
  return {
    prepare,
    startProcessWithProgress: (proposal, request) =>
      runStepped(access, (root) => startProcessSteps(root, proposal, startPortsFor(proposal)), request,
        (result) => withIntervalText(result, proposal.snapshot)),
    start,
    // 途中の自動配色が変わるなら、やり直した案に、同じ解決の方針を当てて確定する。
    applyResolutionsWithProgressFor: (proposal) => {
      const apply = applyFor(proposal);
      const chosen = new Map<string, Resolution>();
      return (resolutions, request) => {
        const proposed = new Map(chosen);
        for (const r of resolutions) proposed.set(r.conflictId, r);
        apply(resolutions, {
          ...request,
          onFinished: (result) => {
            if (result !== undefined) for (const [id, r] of proposed) chosen.set(id, r);
            const again = result === undefined ? null : recoloredProposal(proposal, result);
            if (again === null) request.onFinished(result);
            else applyFor(again)([...proposed.values()], request);
          },
        });
      };
    },
  };
}
