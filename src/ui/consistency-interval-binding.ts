// 存続期間の編集（開始・終わり・ここで終わり・錨の削除）の空打ち・組み立てと、ほかの編集と同じ確定の手続き
// （重なりの検出・解決・共有頂点の座標の食い違いの断り）に通す束ね（B131）。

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
  defineCommandKind,
  type Command,
} from '../domain/command/index';
import { createCommandResult, type CommandResult } from '../domain/command/result';
import { sameStringList, type AnchorId, type DomainId, type FeatureId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/index';
import { createAnchorSnapshot } from '../domain/anchor';
import {
  changeStart,
  setEnd,
  deleteAnchor,
  effectiveEnd,
  type AnchorSeries,
  type SeriesResult,
  normalizeSeries,
  resolveAt,
  withEntrySnapshot,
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
import { splitSeriesAt, type TimeInterval } from '../domain/affiliation/series-intervals';
import { endHereAt } from '../domain/affiliation/dissolved-direct-domain';
import type { LeafPeriod } from '../domain/affiliation/aggregate-leaf-period';
import { existenceDiff, existenceIntervals } from '../domain/hierarchy/existence';
import { featureByIdAt, featuresAt, liveExistenceIndex } from './live-lookup';
import { UI_COMMAND_LABEL, type UiCommandLabel } from './shell/command-result';
import { createTerminalShapeCache } from '../domain/spatial/index';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import {
  FEATURE_KIND,
  isDirectDomainLeaf,
  withChosenParentId,
  withoutDirectDomainMark,
  type Feature,
} from '../domain/feature';
import { compare as compareTime } from '../domain/time/normalized';
import { timePointYear, type TimePoint } from '../domain/time/time-point';
import { distinctAnchorTimes } from '../domain/persistence/consistency';
import {
  EDIT_OPERATION,
  editRejectionMessage,
  ringShapeViolationsIntroduced,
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
  createAccumulatingApplyWithProgress,
} from './consistency-binding';
import type { ProgressRequest } from './shell/process-progress';
import { sameRecords } from './same-records';
import { isVertexDivergence, vertexDivergencesIntroduced } from './vertex-divergence-gate';
import { worldCirclingViolationsIntroduced } from './world-circling-gate';

const INTERVAL_COMMIT_KIND = defineCommandKind('u44-interval-commit');

// --- HB3-12 存続期間編集 → DomainRoot whole-state-swap (FR-54〜FR-59 / FR-73) -----
//
// WHY THIS EXISTS (integration honesty, 教訓 5.7「ロジックがあっても UI から呼ばれず
// 機能しない状態を作らない」): U09 (src/domain/anchor-series) implements changeStart /
// setEnd / deleteAnchor — moving WHEN a feature appears / disappears on the time axis —
// as pure, unit-tested ops, but NOTHING called them. The property panel showed存続期間
// bars (FR-84) read-only; editing 開始年/終了年 in 基本情報 only stored cosmetic
// attributes and never drove the actual anchor interval (the BasicAttributes are part of
// the SNAPSHOT, which applyEditProposal rewrites; the existence interval is the
// AnchorEntry start/end, which only these three U09 ops touch). This adapter is the ONE
// place that maps a UI {@link AnchorIntervalEditIntent} onto the right U09 op over the
// LIVE root, mirroring {@link createDeleteFeatureCommandForRoot}: a whole-state-swap
// command recorded as ONE undo unit whose CommandResult drives selection re-resolution.

/** The outcome of building an存続期間 command: a swap command, or a typed rejection. */
export type AnchorIntervalCommandResult =
  | {
      readonly ok: true;
      readonly command: Command<DomainRoot>;
      /**
       * 下位領域を全て失ったので、その年から一緒に終わった集約地物（手直し 3 回目 1-1）。
       * 呼び手は黙らずに状態行へ出す（締め D）。
       */
      readonly cascaded: readonly CascadedEnd[];
      /** 終わりを外す・後ろへ延ばした期間で元の所属へ戻した下位領域（5 回目の 1-1）。 */
      readonly restored: readonly RestoredChild[];
    }
  | { readonly ok: false; readonly reason: IntervalRejectReason };

/**
 * 開始・終了を **今と同じ値に置き直す**編集か（バグ狩り 2026-11-08-5 の 1-2）。もう継続中の錨で
 * 終わりを外す、開始を同じ年に置き直す、が当たる。何も変わらない手を取り消しの
 * 1 手として積まず、未保存の印も付けない（教訓 5.24。素性欄の保存の `isNoOpEdit` と同じ関門）。
 * 錨が見つからなければ false（組み立てが `anchorNotFound` で断る）。
 */
function intervalIntentChangesNothing(root: DomainRoot, intent: AnchorIntervalEditIntent): boolean {
  if (intent.op !== ANCHOR_INTERVAL_OP.SetEnd && intent.op !== ANCHOR_INTERVAL_OP.ChangeStart) return false;
  const entry = root.histories
    .find((h) => h.featureId === intent.featureId)
    ?.series.entries.find((e) => e.anchor.id === intent.anchorId);
  if (entry === undefined) return false;
  return intent.op === ANCHOR_INTERVAL_OP.SetEnd
    ? sameTimePoint(entry.end, intent.newEnd)
    : sameTimePoint(entry.start, intent.newStart);
}

/**
 * Run the U09 op named by `intent` against `series`, returning the new series or the
 * U09 rejection reason verbatim (so the UI surfaces the domain's own testable reason —
 * 教訓 5.26 — rather than a generic failure). The anchor id is the routing key; an
 * unknown id yields U09's `anchorNotFound`.
 */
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
      return setEnd(series, anchorId, intent.newEnd, calendar);
    case ANCHOR_INTERVAL_OP.EndHere:
      // その年から先の、途切れずに続いている記録をまとめて終わらせる（手直し 3 回目）。
      return endHereAt(root.histories, series, intent.featureId, anchorId, intent.at, calendar);
    case ANCHOR_INTERVAL_OP.Delete:
    default:
      // 以前の三項の連鎖と同じく、知らない操作は錨を消す側へ落とす（型の上では起きない）。
      return deleteAnchor(series, anchorId, calendar);
  }
}

/**
 * 終わりを延ばすときの所属の選び方（復活裁定 4）を、`setEnd` の結果へ当てる。
 * `later`（後の記録の所属へ早める）のときだけ、結果の系列を元の終わりの年で割り、
 * 後ろ側（延ばした期間）の錨の自分の所属を後の記録の所属へ書き換える。
 * 元の終わりと後の所属は、編集の前の根から引く（板が出した材料と同じ引き方）。
 * 空打ちも確定も {@link editIntervalState} のこの 1 本を通る。
 */
function runSetEndWithRestoreChoice(
  root: DomainRoot,
  series: AnchorSeries,
  intent: Extract<AnchorIntervalEditIntent, { op: typeof ANCHOR_INTERVAL_OP.SetEnd }>,
): SeriesResult {
  const result = setEnd(series, intent.anchorId, intent.newEnd, calendar);
  if (!result.ok || intent.restoreParentChoice !== RESTORE_PARENT_CHOICE.Later) return result;
  const entries = root.histories.find((h) => h.featureId === intent.featureId)?.series.entries;
  if (entries === undefined) return result;
  const index = entries.findIndex((e) => e.anchor.id === intent.anchorId);
  const extended = extendedIntervalOf(entries, index, intent.newEnd, calendar);
  if (extended === null) return result;
  const later = laterDifferentParentOf(entries, index, intent.featureId, extended, calendar);
  if (later === null) return result;
  const split = splitSeriesAt(result.series, intent.featureId, extended.start, calendar);
  const rewritten = split.entries.map((entry) => {
    if (compareTime(entry.start, extended.start, calendar) !== 0) return entry;
    if (!entry.anchor.snapshot.features.some((f) => f.id === intent.featureId)) return entry;
    return withEntrySnapshot(
      entry,
      createAnchorSnapshot(
        entry.anchor.snapshot.features.map((f) => {
          if (f.id !== intent.featureId) return f;
          // 直轄領の印は元の上位領域の分け残しの印なので、所属を変えるなら外す。
          const base = isDirectDomainLeaf(f) ? withoutDirectDomainMark(f) : f;
          // 「後の記録の所属へ早める（最上位）」は板で明示的に選んだ最上位なので、
          // 後の記録の印の有無によらず印を立てる（後の記録が印なし最上位でも、
          // 元の上位領域の終わりを外したときに確認なしで書き戻らないように）。
          return withChosenParentId(base, later.parentId);
        }),
        entry.anchor.snapshot.vertices,
      ),
    );
  });
  return { ok: true, series: normalizeSeries(rewritten, calendar) };
}

/**
 * 存続期間の編集を当てた根の空打ち（記録はしない。押す前の板が使う）。確定と同じ 1 本
 * （{@link editIntervalState}）を通すので、板の文と確定の結果が食い違わない（1-3・B78）。
 */
export function previewAnchorIntervalForRoot(
  root: DomainRoot,
  intent: AnchorIntervalEditIntent,
): ReturnType<typeof editIntervalState> {
  return editIntervalState(root, intent);
}

/** 存続期間の編集を当てた根（記録はしない）。組み立てと確定の手続きが同じ 1 本を通る。 */
function editIntervalState(
  root: DomainRoot,
  intent: AnchorIntervalEditIntent,
):
  | {
      readonly ok: true;
      readonly finalState: DomainRoot;
      /**
       * 存続期間だけを動かした根（延びた期間の角を隣と揃える前）。効く期間が変わった区間を数える側が使う
       * （`newlyEffectiveSpans`）。角を揃えると、頂点の id を付け替えた隣の歴史の錨が別のオブジェクトになり、効く期間の
       * 変わっていない隣の歴史の錨まで、新しく効くようになった区間に数えられる。
       */
      readonly movedState: DomainRoot;
      /** 書き換えた地物の一覧（確定のコマンドが言う）。編集した地物・所属を外した／戻した下位領域・土地の変わった上位領域と直轄領。 */
      readonly touched: readonly FeatureId[];
      readonly promoted: readonly FeatureId[];
      readonly cascaded: readonly CascadedEnd[];
      readonly restored: readonly RestoredChild[];
      readonly leafPeriods: readonly LeafPeriod[];
      readonly landGained: readonly TimeInterval[];
    }
  | { readonly ok: false; readonly reason: IntervalRejectReason } {
  if (intervalIntentChangesNothing(root, intent)) return { ok: false, reason: { code: 'noChange' } };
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
    // 延ばした期間を末端地物にするときの頂点・輪の採番で、吸着の書き置きが指す頂点 id も避ける（記録には無い id。
    // 同じ id を別の頂点に振ると、書き置きがその頂点を指してしまう。B213。B74 の審査）。
    { avoidIds: collectRawIds(root) },
  );
  if (!edited.ok) {
    return { ok: false, reason: edited.reason ?? { code: 'anchorNotFound', id: intent.anchorId } };
  }
  // **編集の結果の記録が、編集の前と同じなら断る**（教訓 5.24。何も変わらない手を取り消しの 1 手として積まない）。
  // 集約地物の、下位領域の一覧だけが 1 つ前と違う歴史の錨（所属変更が一覧を変えるために作った歴史の錨）を消すと、
  // 1 つ前の歴史の錨が延びるが、その年からの一覧を実際の所属に揃える（B255）ので、同じ年に同じ中身の歴史の錨が
  // またでき、記録は消す前と同じになる。押す前の空打ちも確定もこの 1 本を通るので、予告と確定が同じ答えを出す。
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
  // 延びた期間の角を、隣の面情報と同じ頂点にする（B673）。空打ちも確定もこの 1 本を通る。
  const movedState: DomainRoot = { ...root, histories: edited.histories };
  const shared = shareCornersInExtendedSpans(root.histories, edited.histories, root.snapMarks, calendar);
  const written: DomainRoot =
    shared.histories === edited.histories
      ? movedState
      : shared.snapMarks === root.snapMarks || shared.snapMarks === undefined
        ? { ...root, histories: shared.histories }
        : { ...root, histories: shared.histories, snapMarks: shared.snapMarks };
  return {
    ok: true,
    finalState: intent.op === ANCHOR_INTERVAL_OP.Delete ? pruneSelectionRenames(written) : written,
    movedState,
    touched: [intent.featureId, ...edited.promoted, ...edited.restored.map((r) => r.featureId), ...edited.landRewritten],
    promoted: edited.promoted,
    cascaded: edited.cascaded,
    restored: edited.restored,
    leafPeriods: edited.leafPeriods,
    landGained: edited.landGained,
  };
}

/**
 * Build the存続期間編集 command for `intent` over the live root, or a typed rejection
 * (HB3-12). **記録はこれでなく {@link createLiveIntervalBinding} を通す**（B131）: これは組み立てだけで、
 * 後の年の重なりも頂点の座標の食い違いも見ない。押す前の影響の数え上げ（空打ち）と単体の検査が使う。 The target feature's OWN {@link FeatureHistory} carries its anchor series
 * (U09); we run the matching U09 op (changeStart / setEnd / deleteAnchor) on it and swap
 * the project's histories with the updated series. The feature SURVIVES (its identity is
 * unchanged — only its existence interval moved), so the command reports it as survived,
 * which re-resolves selection without dropping it (教訓 5.11). Recorded as ONE undo unit
 * via the SAME whole-state-swap shape add / knife / edit / delete commits use.
 *
 * A feature whose own history is not found, or whose U09 op is rejected (the sole-anchor
 * delete guard INV-5, start≥end, out-of-range time, …) returns `{ ok: false, reason }`
 * so the host surfaces an honest message and pushes NO command (no幽霊 undo entry,
 * 教訓 5.24). Pure with respect to the root (returns a NEW project).
 */
export function createAnchorIntervalCommandForRoot(
  root: DomainRoot,
  intent: AnchorIntervalEditIntent,
): AnchorIntervalCommandResult {
  // 記録の置き場（司令塔の決定 (2)）と所属の記録（増分 7 の手直し 2 回目）:
  // 存続期間を動かして地物が **居なくなる区間**では、
  //   - その区間の中だけ、この地物を指している直接の子の親を外す（区間の外・別の親を指す
  //     錨は触らない。孫は外さない）、
  //   - この地物の親の子の並びを時刻ごとの実際の所属に揃える（揃えないと、アプリが
  //     書いたファイルを開き直すと `child-parent-mismatch` で修復を聞かれていた）。
  // 押す前の影響の板（`App.endFeatureHere`）も同じ `editFeatureInterval` で数える。
  const edited = editIntervalState(root, intent);
  if (!edited.ok) return edited;

  // The feature's identity is unchanged — only its existence interval moved — so it
  // SURVIVES; report it touched so selection re-resolves against the new interval (a
  // feature whose start moved past the current time will be dropped by the existence
  // re-validation funnel, exactly as a time move would, 教訓 5.11). Symmetric execute /
  // undo (教訓 5.23): the root is immutable so the swap replays deterministically.
  return {
    ok: true,
    command: intervalSwapCommand(root, edited.finalState, edited.touched),
    cascaded: edited.cascaded,
    restored: edited.restored,
  };
}

/**
 * 存続期間の編集の取り消し単位（根を丸ごと入れ替える）。触った地物を生き残りとして言う（選択はその地物の新しい区間で
 * 洗い直す。教訓 5.11）。上位領域の作り替えで生まれる・無くなる直轄領は、生まれた・消えた地物として言い、取り消しでは
 * 逆にする。触った地物が 1 つなら、元に戻す枠がその地物の名前を言える（`soleTouchedFeatureName`）。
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
  // 子の錨を消したとき、連鎖で消える上位領域は編集の touched に載らないことがある（B269）。
  // 見ている年から消えるだけの地物とは区別し、歴史そのものがなくなった地物を通知する。
  const deleted = [...before].filter((id) => !after.has(id));
  const survived = touched.filter((id) => before.has(id) && after.has(id));
  const forward: CommandResult = createCommandResult({ survived, created, deleted });
  return createStateSwapCommand(INTERVAL_COMMIT_KIND, label, root, finalState, forward);
}

/**
 * 錨の終了を延ばすとき、元に戻す枠の名前を引く時点（B392）。新しい終了時点では地物が居ないか、
 * 後の錨の名前になるので、そこでは引かない。
 * - 末端地物: 延ばした区間の始まり（元の終了時点）。延ばした先でもこの錨の姿で存在する。
 * - 集約地物: この錨が効く区間の中で、実際に存在していた区間の始まり。下位領域も元の終了時点で
 *   終わっていると、元の終了時点でも存在しないため、そのままでは名前が引けない。
 * どちらでも引けなければ undefined（枠は操作名だけを言う）。
 * 終了を外すときは、この錨の開始時点（延ばした先は後の錨の名前になりうる）。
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
  if (record.kind === FEATURE_KIND.Leaf) return entry.end;
  const windowEnd = effectiveEnd(entries, index, calendar) ?? entry.end;
  if (compareTime(entry.start, windowEnd, calendar) >= 0) return undefined;
  for (const iv of existenceIntervals(liveExistenceIndex(root, calendar), intent.featureId)) {
    const overlaps =
      compareTime(iv.start, windowEnd, calendar) < 0 &&
      (iv.end === null || compareTime(iv.end, entry.start, calendar) > 0);
    if (overlaps) return compareTime(iv.start, entry.start, calendar) > 0 ? iv.start : entry.start;
  }
  // この錨の区間では存在しなくても、延ばした先で下位領域と重なって存在する形がある。
  // 次の錨が元の終了時点より後に始まるなら、元の終了時点の記録は延ばしたこの錨なので、
  // そこで引く（存在しなければ名前は引けず、枠は操作名だけを言う）。
  const next = entries[index + 1];
  return next === undefined || compareTime(next.start, entry.end, calendar) > 0
    ? entry.end
    : undefined;
}

// --- B131 存続期間の編集を、ほかの編集と同じ確定の手続きに通す ------------------------
//
// 存続期間の編集は形を書き換えないが、地物が居る年が変わる。居るようになった年に別の面と重なることも、
// 同じ頂点 id を別の座標で持つ地物と並ぶこともある。以前は組み立て（`createAnchorIntervalCommandForRoot`）を
// そのまま記録していたので、どちらも確定して、開き直すと読み込みの検査が言っていた。
//
// - 重なりは、形を変える編集と同じ検出（`introducedOverlapsDetector`。増えた重なりだけを、その編集が効く
//   後の年まで）で板を出す。解決の削りは、ほかの編集と同じく重なりを見つけた切れ目の年に掛ける
//   （`applyResolutionAt`。その年に錨が無ければ錨を作り、重なりの終わる年で錨を割って止める）。伸ばした地物の
//   前の年の形は変わらない。
// - 座標の食い違いは板では解けない（どちらの座標を正とするかは重なりの優先と別の話で、片方を書き換えると
//   利用者が触っていない年の形が変わる）。ほかの確定は書き込むときに食い違いを作らない作りで避けているが
//   （吸着と板の溶接の後追い `followCitedVerticesAt`・座標の引き継ぎ）、存続期間の編集は形を書かないので
//   避けようが無い。
//   だから断って、どの地物のどの年かを状態行で言う。

/** 存続期間の編集の提案の中身。組み立ては先に済ませ（U09 の断りを型のまま返すため）、結果の根を運ぶ。 */
export interface IntervalSnapshot {
  /** 順に当てる操作（右サイドバーの［保存］は、開始・終了と名前などを 1 つの取り消し単位にまとめる。B29）。 */
  readonly steps: readonly RecordEditStep[];
  /** 組み立てた時の根と、その結果。板の適用のときに根が変わっていれば組み立て直す。 */
  readonly base: DomainRoot;
  readonly edited: EditedSteps;
}

/** 確定の手続きに掛ける前の組み立て。組み立てが断ったら U09 の理由をそのまま返す。 */
export type IntervalPreparation =
  | {
      readonly ok: false;
      readonly reason: IntervalRejectReason;
      /**
       * 名前などと一緒には保存できないと断るときの、存続期間だけの提案。断りの文は「片方ずつなら保存できる」と言うので、
       * 呼び手はこれを手続きに掛け、断られたら `reason` でなくその断りを言う。
       */
      readonly alone?: EditProposal<IntervalSnapshot>;
    }
  | {
      readonly ok: true;
      /** 手続き（{@link LiveIntervalBinding.startProcessWithProgress}）と、止まったときの板の適用の口へ渡す提案。 */
      readonly proposal: EditProposal<IntervalSnapshot>;
      readonly cascaded: readonly CascadedEnd[];
      /** 終わりを外す・後ろへ延ばした期間で元の所属へ戻した下位領域（5 回目の 1-1）。 */
      readonly restored: readonly RestoredChild[];
      /**
       * 編集した集約地物の、延ばした期間のうち下位領域の居ない区間を末端地物にしたもの（B74。古い順）。画面の一番下の
       * 行が言う。
       */
      readonly leafPeriods: readonly LeafPeriod[];
      /** 確定した命令がもう自動配色を含むか（操作が 2 つ以上のとき。記録する側は合わせ直さない）。 */
      readonly recolored: boolean;
      /** 記録するときに自動配色を合わせる時点と、元に戻す枠の名前を引く時点。 */
      readonly recolorAt: TimePoint;
      readonly undoLabelAt: TimePoint;
    };

/** 存続期間の編集を確定の手続きに掛けた結果（断りの `message` はそのまま状態行へ出せる文）。 */
export type IntervalProcessStart =
  | { readonly ok: false; readonly reason: IntervalRejectReason }
  | (Extract<IntervalPreparation, { readonly ok: true }> & { readonly result: ProcessResult<DomainRoot> });

export interface LiveIntervalBinding {
  /**
   * 操作を順に当てて、1 つの取り消し単位の提案にする。どれか 1 つでも断られれば全体を断る。`edited` は、いまの根に
   * 同じ操作を当てた結果が手元にあるときに渡す（大きな地図では 1 回に約 0.1 秒かかる）。
   */
  readonly prepare: (steps: readonly RecordEditStep[], edited?: ReturnType<typeof editRecordSteps>) => IntervalPreparation;
  /** 組み立てた提案を、画面へ譲りながら確定の手続きに掛ける（B490）。画面からの確定はこれで進む。 */
  readonly startProcessWithProgress: (
    proposal: EditProposal<IntervalSnapshot>,
    request: ProgressRequest<DomainRoot>,
  ) => void;
  /** 組み立てと手続きを、譲らずに最後まで進める。 */
  readonly start: (...steps: RecordEditStep[]) => IntervalProcessStart;
  /** 重なりで止まった 1 つの提案の［適用］を、区切って進める口。進んでいる間も［キャンセル］と Esc で取りやめられる（B490）。 */
  readonly applyResolutionsWithProgressFor: (
    proposal: EditProposal<IntervalSnapshot>,
  ) => (resolutions: readonly Resolution[], request: ProgressRequest<DomainRoot>) => void;
}

/**
 * 存続期間の編集が地図に効き始める最初の年。確定の手続きはこの年から後ろの切れ目を見て、自動配色はこの年の
 * 隣り合いで合わせる（FR-100）。編集の前の根で、開始・終わりのうち早いほうを取る。終わりを外す・後ろへ延ばすなら
 * 元の終わり（そこから居るようになる）、開始を前へ動かすなら新しい開始、後ろへ動かすなら元の開始（そこから居なくなるか、
 * 1 つ古い錨が続く）、錨を消すならその錨の開始、終わらせるならその年。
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

/** 操作名。名前などと存続期間を一緒に保存したら「基本情報の変更」。 */
function commandLabelOf(steps: readonly RecordEditStep[]): UiCommandLabel {
  return steps.every((s) => 'op' in s) ? UI_COMMAND_LABEL.Interval : UI_COMMAND_LABEL.Edit;
}

/** 操作を順に当てた結果。 */
interface EditedSteps {
  /** 最後の操作より前の操作を、自動配色まで合わせて 1 つずつ確定する命令（当てる順）。 */
  readonly earlier: readonly Command<DomainRoot>[];
  /** 最後の操作の直前の根。 */
  readonly beforeLast: DomainRoot;
  /** 最後の操作を当てた根。自動配色はまだ合わせていない（重なりの解決が形を変えた後に合わせる）。 */
  readonly finalState: DomainRoot;
  /** 確定で生き残りとして言う地物（対象と、最上位になった子・上位領域の下へ戻った子）。 */
  readonly touched: readonly FeatureId[];
  readonly cascaded: readonly CascadedEnd[];
  readonly restored: readonly RestoredChild[];
  readonly leafPeriods: readonly LeafPeriod[];
  /**
   * 存続期間の操作ごとの前後の根（新しく効くようになった区間を求める。名前などと自動配色で変わった所は入れない。
   * 後は、延びた期間の角を隣と揃える前の根）。
   */
  readonly moved: readonly MovedInterval[];
  /** 編集が効き始める最初の年。 */
  readonly effectAt: TimePoint;
  /** 最後の操作の自動配色を合わせる時点。 */
  readonly recolorAt: TimePoint;
  /** 最後以外の操作ごとの、自動配色を合わせた時点と、合わせた後の根。 */
  readonly settled: readonly { readonly at: TimePoint; readonly root: DomainRoot }[];
  /**
   * 最後の操作より前に終わりを延ばしたとき、延ばした期間の自動配色を、全部の操作を当てた後で合わせる時点。
   * 延ばした直後に合わせると、色の変わる年に歴史の錨ができて延ばした期間が 2 つに切れ、続けて動かす開始や
   * 続けて変える名前が、その歴史の錨の先に届かない。
   */
  readonly extensionRecolorAt: TimePoint | null;
  readonly undoLabelAt: TimePoint;
}

/** 開始を動かす操作。 */
type ChangeStartIntent = Extract<AnchorIntervalEditIntent, { op: typeof ANCHOR_INTERVAL_OP.ChangeStart }>;

/**
 * `steps[k]` を、その直前の根 `before` に当てる形にしたもの。手前で開始を動かした歴史の錨が `before` に無ければ、
 * 動かした先の時点に効いている歴史の錨へ当てる。無くなるのは、下位領域の一覧がそろっていない集約地物で、動かした後に
 * 一覧をそろえると、1 つ古い歴史の錨と同じ中身になってまとまるとき。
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
 * 名前などと存続期間を一緒に保存できない組み合わせなら、その理由。名前などは見ている年に効いている歴史の錨に、
 * 存続期間は選んでいる歴史の錨に効く。2 つが別だと、片方がもう片方を置き換えて入力が消えたり、触っていない
 * 歴史の錨へ見ている年の値が書かれたりする。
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
 * 操作を順に当てた結果（記録はしない）。次の操作は、前の操作を自動配色まで合わせた根の上に当てるので、1 つずつ
 * 確定したのと同じ記録になる。例外は、最後の操作より前に終わりを延ばすとき（{@link EditedSteps.extensionRecolorAt}）。開始と終了を 1 つの編集に混ぜて当てると、延ばした期間で下位領域を元の所属へ戻す
 * 判定（同じ開始の錨だけを見る）が効かない。どれかが断られたら、そこで全体を断る。
 *
 * `outlinesAt` は、途中の自動配色で隣り合いを見る形（{@link resolvedOutlines}）。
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
      const edited = editIntervalState(before, step);
      if (!edited.ok) return edited;
      state = edited.finalState;
      moved.push({ before, after: edited.movedState });
      changed = edited.touched;
      cascaded.push(...edited.cascaded);
      restored.push(...edited.restored);
      leafPeriods.push(...edited.leafPeriods);
      const effectAt = intervalEffectTime(before, step);
      // 終了年を書いた集約地物は、最後に存在した年（書いた歴史の錨の終わりより古いことがある）から、1 枚の面か、直轄領を
      // 束ねる集約地物として続く。自動配色も、その年の隣り合いから合わせる。知らせに出す区間（`leafPeriods`。処理後も
      // 1 枚の面のままの分だけ）でなく、形を持つようにした区間で数える。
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
      // 名前などを先に当てる並び（見ている年の歴史の錨の上書き）でも、開始を見ている年より
      // 新しい年へ動かせば、書いた歴史の錨ごと見ている年から外れる。
      if (intervals.some((s) => s.op === ANCHOR_INTERVAL_OP.ChangeStart && compareTime(s.newStart, step.editTime, calendar) > 0)) {
        return { ok: false, reason: { code: 'startPassesSaveTime', at: step.editTime } };
      }
      // 手前の操作の自動配色で色が変わっていれば、触っていない項目はその値に合わせる（1 つずつ保存すれば、欄が
      // 新しい色を出した後の保存になる）。
      const shown = featureByIdAt(root, step.editTime, step.featureId);
      const rebased = shown === undefined
        ? step.attributes
        : rebasePropertyValues(step.attributes, valuesFromFeature(shown), valuesFromFeature(feature));
      // 自動配色の許可を切った保存では、切ったときに見えていた色を残す（FR-100）。見えていた色は保存の前の自動の色と
      // 同じ値なので、触っていない項目と区別できず、付け替えると、手前の操作で塗り直された色が手動の色になる。
      const { fillColor, fillOpacity, selectedColor, selectedOpacity } = step.attributes;
      const attributes = shown?.color.autoColorEnabled === true && !step.attributes.autoColorEnabled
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
  // 名前などを先に当てた並びで、開始をより古い年へ動かし、終了を見ている年以前にした形。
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
 * 重なりの解決（`trial` から `final` へ）で変わった形を、操作の途中の記録に当てて読む口。途中の自動配色は重なったままの
 * 形で合わせるので、解決の後に隣り合う面どうしが同じ色のまま残りうる。1 つずつ保存すれば、重なりを解いてから色を
 * 合わせる。`featureId` が最後の姿と同じ形で居る記録だけを読み替える（居なければ、まだ重なっていない）。
 */
function resolvedOutlines(trial: DomainRoot, final: DomainRoot, featureId: FeatureId): OutlinesAt {
  const ringsOf = (f: Feature | undefined) => (f?.kind === FEATURE_KIND.Leaf ? f.shape.rings : undefined);
  const sameRings = (a: Feature | undefined, b: Feature | undefined): boolean => {
    const [x, y] = [ringsOf(a), ringsOf(b)];
    if (x === undefined || y === undefined) return a?.kind === b?.kind;
    return x === y || (x.length === y.length && x.every((r, i) => sameStringList(r.vertexIds, y[i]!.vertexIds)));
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
 * 操作を順に当てた結果を記録する命令（取り消しは 1 回）。操作が 2 つ以上なら、最後の操作の自動配色も、その操作の
 * 直前の根と比べてここで合わせる（記録する側は保存の前の根と比べるので、1 つずつ確定したのと違う色になる）。
 * 操作が 1 つなら、直前の根が保存の前の根なので、ほかの確定と同じく記録する側に任せる。`finalState` は、重なりの
 * 解決で形が変わっていればその後の根。`base` は保存の前の根で、最後の操作より前に延ばした期間の自動配色はこれと比べる。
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
 * 右サイドバーの［保存］で、選んでいる歴史の錨の効く期間がどう変わるか（［保存］の横の 1 行）。確定と同じ組み立ての
 * 空打ちから読む。断られるとき・効く期間が変わらないときは null。
 */
export function intervalChangeOf(
  root: DomainRoot,
  intents: readonly IntervalBoundaryIntent[],
): { readonly before: TimeInterval; readonly after: TimeInterval } | null {
  const [first] = intents;
  const edited = first === undefined ? null : editRecordSteps(root, intents);
  if (first === undefined || edited === null || !edited.ok) return null;
  const spanIn = (state: DomainRoot, anchorId: AnchorId): TimeInterval | null => {
    const entries = state.histories.find((h) => h.featureId === first.featureId)?.series.entries ?? [];
    const i = entries.findIndex((e) => e.anchor.id === anchorId);
    return i < 0 ? null : { start: entries[i]!.start, end: effectiveEnd(entries, i, calendar) };
  };
  const before = spanIn(root, first.anchorId);
  // 動かした歴史の錨が残っていなければ、その期間を受け持つ歴史の錨を読む（{@link stepOnAnchorAt}）。
  const probe = stepOnAnchorAt(edited.finalState, [...intents, first], intents.length);
  const after = 'op' in probe ? spanIn(edited.finalState, probe.anchorId) : null;
  if (before === null || after === null) return null;
  return sameTimePoint(before.start, after.start) && sameTimePoint(before.end, after.end) ? null : { before, after };
}

/** 操作を順に確定した後の根（自動配色まで。記録はしない）。 */
export function rootAfterSteps(
  root: DomainRoot,
  steps: readonly RecordEditStep[],
): { readonly ok: true; readonly root: DomainRoot } | { readonly ok: false; readonly reason: IntervalRejectReason } {
  const edited = editRecordSteps(root, steps);
  if (!edited.ok) return edited;
  const command = recordStepsCommand(root, edited, edited.finalState, edited.touched[0]!, commandLabelOf(steps));
  const colored = edited.earlier.length > 0 ? command : maybeComposeAutoRecolor(command, root, edited.recolorAt);
  return { ok: true, root: colored.execute(root).state };
}

/**
 * 編集の前（`before`）と後（`after`）で、その系列の効いている錨が変わった区間（後で存在する所だけ）。
 * 存続期間の編集で **新しく効くようになった区間**（前へ動かした分・伸ばした分・消した錨の後を前の錨が
 * 埋める分）にあたる。両方の境目で区切った区間ごとに、効いている錨（同じオブジェクトか）を比べる。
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
 * 開始年の移動で食い違う `at` に地物がもともと存在していたなら、その年が移動でどちらの形になるか。`previous` は動かした跡に
 * 続く 1 つ前の記録の形、`own` は動かした歴史の錨の形。もともと存在しない年へ広げたのなら null。移動で形が替わらない年
 * （食い違いは、一緒に延ばした終了のせい）と、ほかの操作でも null。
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
 * 存続期間の編集の断りを、状態行に出す文にする。座標の食い違いならどの地物のどの年かを言い、それ以外は
 * ほかの確定と同じ文（`editRejectionMessage`）。`base` は編集の前の根。
 */
function intervalRejectionText(
  rejected: RejectedResult,
  intent: AnchorIntervalEditIntent | undefined,
  base: DomainRoot,
): string {
  const detail = rejected.detail;
  const divergence = Array.isArray(detail) ? detail.find(isVertexDivergence) : undefined;
  if (divergence === undefined) return editRejectionMessage(rejected);
  const year = formatTimePoint(divergence.at);
  // 錨を消すのを断るときは、存在する年を変えたときの文（「○年にも存在するようにすると」）と言い分ける
  // （バグ狩り 2026-11-08 の 2 回目 1-4）。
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
  // 開始年の移動で、もともと存在していた年の形が替わって食い違うなら、「○年にも存在するようにすると」は事実と違う。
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
  // 終了と一緒に保存したときも、開始年の移動の文は、開始を動かす直前の根から決める（`moved` は存続期間の操作と同じ並び）。
  const intents = steps.filter((s) => 'op' in s);
  const k = Math.max(0, intents.findIndex((s) => s.op === ANCHOR_INTERVAL_OP.ChangeStart));
  return { ...result, message: intervalRejectionText(result, intents[k], edited.moved[k]?.before ?? base) };
}

/**
 * 存続期間の編集の確定の手続き（B131）。素性欄の存続期間の欄・「この年で終了する」・時刻レールの
 * 右クリック（終わらせる・錨を消す）が、記録する前に全部これを通る。組み立ては
 * {@link createAnchorIntervalCommandForRoot} と同じ 1 本（`editIntervalState`）。右サイドバーの［保存］は、開始・
 * 終了と名前などを順に当てて 1 つの取り消し単位にする（{@link editRecordSteps}）。
 *
 * 時間の関門は暦の正しさだけ（{@link checkTimeOver}）: 伸ばした年には、確定済みの根ではその地物がまだ
 * 存在しないので、存在することを求める関門は通らない。
 */
export function createLiveIntervalBinding(access: DomainRootAccess): LiveIntervalBinding {
  const editedFrom = (root: DomainRoot, { steps, base, edited }: IntervalSnapshot): EditedSteps => {
    if (root === base) return edited;
    const again = editRecordSteps(root, steps);
    // 投げれば手続きの内部の断りになる（`runGuarded`）。板は本物のモーダルなので、普通は起きない。
    if (!again.ok) throw new Error(`interval edit rejected on re-apply: ${again.reason.code}`);
    return again;
  };
  // 重なりの検出と土地の返しは、世界を一周する輪を持つ面を計算できない。抜けたまま確定しない（技術方針 §6.27）。
  const circlingViolations = (finalState: DomainRoot): readonly RingHierarchyGateViolation[] =>
    worldCirclingViolationsIntroduced(access.getRoot(), finalState).map((violation) => ({
      ...violation, operation: EDIT_OPERATION.ResolveInterval,
    }));
  const portsFor = (proposal: EditProposal<IntervalSnapshot>): ConsistencyPorts<DomainRoot, IntervalSnapshot> => ({
    applyProposal: (current, p) => editedFrom(current, p.snapshot).finalState,
    checkTime: checkTimeOver,
    checkConstraints: (resultState) =>
      vertexDivergencesIntroduced(access.getRoot(), resultState, proposal.anchorTime, proposal.featureId),
    detectSpatial: () => [],
    checkBeforeCommit: circlingViolations,
    applyResolution: () => undefined,
    makeCommand: (baseline, finalState, touched) =>
      recordStepsCommand(
        baseline, editedFrom(baseline, proposal.snapshot), finalState, proposal.featureId,
        commandLabelOf(proposal.snapshot.steps), touched,
      ),
  });
  const spatialCache = createTerminalShapeCache();
  const detector = introducedOverlapsDetector(createTerminalShapeCache());
  /**
   * 削りを、その編集で新しく効くようになった区間だけに効かせる（B131 の審査 1）。削りは「その年にちょうど始まる
   * 錨があればその錨を書き換える」ので、開始を前へ動かした錨を削ると、区間の終わりで止めなければ編集の前から
   * あった後の年の形まで削れる。区間は編集の前後の根で系列ごとに、効く歴史の錨の差と存在の差から求める（板の何回目の
   * 適用でも同じ）。削る年は、ほかの編集と同じく重なりを見つけた切れ目の年で、重なりの終わる年が先に来れば
   * そこで止める（B153。`applyResolutionAt`）。区間が終わらない（伸ばした先が最後まで続く）なら、重なりの終わりだけで止める。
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
  /** 重なりの解決の［適用］が確定に使う口。 */
  const resolvePortsFor = (proposal: EditProposal<IntervalSnapshot>): ConsistencyPorts<DomainRoot, IntervalSnapshot> => ({
    ...portsFor(proposal),
    // B322: 元の記録からそのまま運んだ形だけは、期間を動かした直後と比べる。
    // 期間の編集で作った形には、従来どおり編集の前から傷が増えていないかも問う。
    checkBeforeCommit: (finalState, trialState) => [
      ...ringShapeViolationsIntroduced(access.getRoot(), finalState, trialState).map((violation) => ({
        ...violation, operation: EDIT_OPERATION.ResolveInterval,
      })),
      ...circlingViolations(finalState),
    ],
  });
  /** 重なりを解いた後の形で途中の自動配色を合わせ直した提案。色が変わらない（合わせ直しが要らない）なら null。 */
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
    // 重なりを解いた形で途中の自動配色が変わるなら、合わせ直した提案に同じ答えを当て直して、それを確定する。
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
