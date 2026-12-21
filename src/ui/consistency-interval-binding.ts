// 存続期間の編集（開始・終わり・ここで終わり・錨の削除）の空打ち・組み立てと、ほかの編集と同じ確定の手続き
// （重なりの検出・解決・共有頂点の座標の食い違いの断り）に通す束ね（B131）。

import {
  PROCESS_STATUS,
  REJECTION_KIND,
  type ConsistencyPorts,
  type EditProposal,
  type ProcessResult,
  type RejectedResult,
  type Resolution,
  createEditProposal,
} from '../domain/consistency/index';
import { createStateSwapCommand, defineCommandKind, type Command } from '../domain/command/index';
import { createCommandResult, type CommandResult } from '../domain/command/result';
import type { AnchorId, DomainId, FeatureId, VertexId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/index';
import { createAnchor, createAnchorSnapshot, type Anchor } from '../domain/anchor';
import {
  changeStart,
  setEnd,
  deleteAnchor,
  effectiveEnd,
  type AnchorSeries,
  type AnchorEntry,
  type SeriesResult,
  resolveAt,
} from '../domain/anchor-series';
import type { AnchorIntervalEditIntent, IntervalRejectReason } from './property/index';
import { ANCHOR_INTERVAL_OP, PROPERTY_STRINGS } from './property/index';
import {
  editFeatureInterval,
  endRunAt,
  endHereSurvivalRefusal,
  type CascadedEnd,
  type RestoredChild,
  type TimeInterval,
} from '../domain/affiliation/interval-edit';
import type { LeafPeriod } from '../domain/affiliation/aggregate-leaf-period';
import { featureByIdAt, liveExistenceIndex } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { createTerminalShapeCache } from '../domain/spatial/index';
import { quantizedEqual } from '../domain/geometry/index';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import {
  FEATURE_KIND,
  isDirectDomainLeaf,
  referencedVertexIds,
  withAggregateChildIds,
  type Feature,
} from '../domain/feature';
import { getVertex, type Vertex } from '../domain/vertex';
import { compare as compareTime, isWithin } from '../domain/time/normalized';
import { existenceDiff, existingSliceAt } from '../domain/hierarchy/existence';
import { timePointYear, type TimePoint } from '../domain/time/time-point';
import { distinctAnchorTimes } from '../domain/persistence/consistency';
import { projectsEqual } from '../domain/persistence/serialize';
import { EDIT_OPERATION, editRejectionMessage, ringShapeViolationsIntroduced } from './ring-hierarchy-gate';
import { CONSISTENCY_BINDING_TEXT } from './strings';
import { formatTimePoint } from './timeline/time-display';
import { type DomainRoot, type DomainRootAccess, calendar } from './consistency-context';
import { introducedOverlapsDetector } from './consistency-overlap-detector';
import type { StopOf } from './consistency-resolution';
import { runGuarded, checkTimeOver, bindPortsToProposal, createAccumulatingApply } from './consistency-binding';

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

/** 同じ時刻か（粒度まで同じ。500年 と 500年1月 は別の値として扱う＝粒度を落とす・上げる編集は変更）。 */
function sameTimePoint(a: TimePoint | null, b: TimePoint | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.granularity !== b.granularity || a.year !== b.year) return false;
  if (a.granularity === 'year' || b.granularity === 'year') return true;
  if (a.month !== b.month) return false;
  return a.granularity !== 'yearMonthDay' || b.granularity !== 'yearMonthDay' || a.day === b.day;
}

/**
 * 開始・終了を **今と同じ値に置き直す**編集か（バグ狩り 2026-11-08-5 の 1-2）。もう継続中の錨で
 * ［継続中にする］を押す、開始の欄をそのまま［反映］する、が当たる。何も変わらない手を取り消しの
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
      return endRunAt(series, intent.featureId, anchorId, intent.at, calendar);
    case ANCHOR_INTERVAL_OP.Delete:
    default:
      // 以前の三項の連鎖と同じく、知らない操作は錨を消す側へ落とす（型の上では起きない）。
      return deleteAnchor(series, anchorId, calendar);
  }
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

/** 移動元のほかに、移動先ちょうどにある自分の錨（B411）。 */
export function anchorStartReplacement(
  root: DomainRoot,
  intent: Extract<AnchorIntervalEditIntent, { op: typeof ANCHOR_INTERVAL_OP.ChangeStart }>,
): { readonly source: AnchorEntry; readonly destination: AnchorEntry } | null {
  const series = root.histories.find((h) => h.featureId === intent.featureId)?.series;
  const source = series?.entries.find((entry) => entry.anchor.id === intent.anchorId);
  const destination = series?.entries.find((entry) =>
    entry.anchor.id !== intent.anchorId && compareTime(entry.start, intent.newStart, calendar) === 0);
  return source === undefined || destination === undefined ? null : { source, destination };
}

/** 存続期間の編集を当てた根（記録はしない）。組み立てと確定の手続きが同じ 1 本を通る。 */
function editIntervalState(
  root: DomainRoot,
  intent: AnchorIntervalEditIntent,
):
  | {
      readonly ok: true;
      readonly finalState: DomainRoot;
      /** 書き換えた地物の一覧（確定のコマンドが言う）。編集した地物・所属を外した／戻した下位領域・土地の変わった上位領域と直轄領。 */
      readonly touched: readonly FeatureId[];
      readonly promoted: readonly FeatureId[];
      readonly cascaded: readonly CascadedEnd[];
      readonly restored: readonly RestoredChild[];
      readonly leafPeriods: readonly LeafPeriod[];
    }
  | { readonly ok: false; readonly reason: IntervalRejectReason } {
  if (intervalIntentChangesNothing(root, intent)) return { ok: false, reason: { code: 'noChange' } };
  if (intent.op === ANCHOR_INTERVAL_OP.EndHere) {
    const series = root.histories.find((h) => h.featureId === intent.featureId)?.series;
    if (series !== undefined) {
      const refusal = endHereSurvivalRefusal(
        series, intent.featureId, intent.at, calendar, () => liveExistenceIndex(root, calendar), root.histories, intent.anchorId,
      );
      if (refusal === 'endHereNoSurvivingPeriod') return { ok: false, reason: { code: refusal } };
    }
  }
  let approvedReplacementSource: AnchorId | undefined;
  if (intent.op === ANCHOR_INTERVAL_OP.ChangeStart && intent.approvedReplacement !== undefined) {
    const replacement = anchorStartReplacement(root, intent);
    if (replacement === null || replacement.destination.anchor.id !== intent.approvedReplacement) {
      return { ok: false, reason: { code: 'anchorNotFound', id: intent.approvedReplacement } };
    }
    const { source, destination } = replacement;
    const record = (entry: AnchorEntry): readonly FeatureHistory[] => [{
      featureId: intent.featureId, series: { entries: [{ ...entry, start: destination.start }] },
    }];
    if (!sameRecords({ ...root, histories: record(destination) }, record(source))) {
      approvedReplacementSource = source.anchor.id;
    }
  }
  const edited = editFeatureInterval(
    root.histories,
    intent.featureId,
    (series) => runIntervalOp(series, intent, intent.anchorId),
    calendar,
    // 延ばした期間を末端地物にするときの頂点・輪の採番で、吸着の書き置きが指す頂点 id も避ける（記録には無い id。
    // 同じ id を別の頂点に振ると、書き置きがその頂点を指してしまう。B213。B74 の審査）。
    { avoidIds: collectRawIds(root), ...(approvedReplacementSource === undefined ? {} : { approvedReplacementSource }) },
  );
  if (!edited.ok) {
    return { ok: false, reason: edited.reason ?? { code: 'anchorNotFound', id: intent.anchorId } };
  }
  // **編集の結果の記録が、編集の前と同じなら断る**（教訓 5.24。何も変わらない手を取り消しの 1 手として積まない）。
  // 集約地物の、下位領域の一覧だけが 1 つ前と違う歴史の錨（所属変更が一覧を変えるために作った歴史の錨）を消すと、
  // 1 つ前の歴史の錨が延びるが、その年からの一覧を実際の所属に揃える（B255）ので、同じ年に同じ中身の歴史の錨が
  // またでき、記録は消す前と同じになる。押す前の空打ちも確定もこの 1 本を通るので、予告と確定が同じ答えを出す。
  if (sameRecords(root, edited.histories)) {
    if (intent.op === ANCHOR_INTERVAL_OP.ChangeStart) {
      return { ok: false, reason: { code: 'startLeavesRecordsUnchanged' } };
    }
    return {
      ok: false,
      reason: { code: intent.op === ANCHOR_INTERVAL_OP.Delete ? 'deleteChangesNothing' : 'noChange' },
    };
  }
  return {
    ok: true,
    finalState: { ...root, histories: edited.histories },
    touched: [intent.featureId, ...edited.promoted, ...edited.restored.map((r) => r.featureId), ...edited.landRewritten],
    promoted: edited.promoted,
    cascaded: edited.cascaded,
    restored: edited.restored,
    leafPeriods: edited.leafPeriods,
  };
}

/**
 * 存続期間の編集の前後の記録が同じか（{@link editIntervalState} の「何も変わらない」の関門）。編集が触らなかった歴史は
 * 同じ参照のまま返るので、参照の違う歴史だけを中身で比べる（実データでも、触った数本だけを比べる）。次の 2 つの違いは
 * 「変わった」と数えない（どちらも画面に出ない。画面に出るのは年と中身）。
 * - **歴史の錨の id**: 消した歴史の錨と同じ年に揃え直しでできる歴史の錨は、中身が同じでも id が違うことがある（消した
 *   歴史の錨が、利用者が作って後から一覧だけ変わったものだったとき）。
 * - **下位領域の一覧の並び**: 一覧は下位領域の側の所属の写しで、揃え直しは 1 つ前の歴史の錨の並びに足りない下位領域を
 *   後ろへ足して作る。所属変更が書いた並び（移ってきた下位領域が先頭）とは順が違うことがある。
 */
function sameRecords(root: DomainRoot, after: readonly FeatureHistory[]): boolean {
  const before = root.histories;
  if (before.length !== after.length) return false;
  /** 比べるための形: 歴史の錨の id は `ids` の同じ位置のもの、集約地物の下位領域の一覧は並べ直したもの。 */
  const comparable = (history: FeatureHistory, ids: FeatureHistory): FeatureHistory => ({
    featureId: history.featureId,
    series: {
      entries: history.series.entries.map((entry, k) => ({
        ...entry,
        anchor: createAnchor(
          ids.series.entries[k]!.anchor.id,
          createAnchorSnapshot(
            entry.anchor.snapshot.features.map((f) =>
              f.kind === FEATURE_KIND.Aggregate ? withAggregateChildIds(f, [...f.childIds].sort()) : f,
            ),
            entry.anchor.snapshot.vertices,
          ),
        ),
      })),
    },
  });
  const was: FeatureHistory[] = [];
  const now: FeatureHistory[] = [];
  for (let i = 0; i < after.length; i += 1) {
    const a = before[i]!;
    const b = after[i]!;
    if (a === b) continue;
    if (a.featureId !== b.featureId || a.series.entries.length !== b.series.entries.length) return false;
    was.push(comparable(a, a));
    now.push(comparable(b, a));
  }
  if (was.length === 0) return true;
  const shell = (histories: readonly FeatureHistory[]): DomainRoot => ({ ...root, histories });
  return projectsEqual(shell(was), shell(now));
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
): Command<DomainRoot> {
  const before = new Set<DomainId>(root.histories.map((h) => h.featureId));
  const after = new Set<DomainId>(finalState.histories.map((h) => h.featureId));
  const created = touched.filter((id) => !before.has(id));
  // 子の錨を消したとき、連鎖で消える上位領域は編集の touched に載らないことがある（B269）。
  // 見ている年から消えるだけの地物とは区別し、歴史そのものがなくなった地物を通知する。
  const deleted = [...before].filter((id) => !after.has(id));
  const survived = touched.filter((id) => before.has(id) && after.has(id));
  const forward: CommandResult = createCommandResult({ survived, created, deleted });
  return createStateSwapCommand(INTERVAL_COMMIT_KIND, UI_COMMAND_LABEL.Interval, root, finalState, forward);
}

/**
 * FR-100 — the auto-recolor ANCHOR TIME for a 存続期間編集 commit: the time at which
 * the commit's structural change takes effect on the map (コマンドの anchorTime; NOT
 * store.currentTime — an interval edit's effective time can differ from the view
 * time). The recolor funnel evaluates adjacency at ONE instant, so we pick the
 * boundary the op moved:
 *   - ChangeStart → the NEW start (the feature newly appears / stops appearing there);
 *   - SetEnd(newEnd≠null) → the new end (the feature stops being effective from it);
 *   - SetEnd(null=継続中) / Delete → the target anchor's OWN start, resolved from the
 *     PRE-edit root (the earliest instant the op's effect is observable);
 *   - unresolvable anchor → `fallback` (the caller's current time — the honest
 *     best-effort default; the op itself is rejected upstream in that case anyway).
 * Pure; owned here beside {@link createAnchorIntervalCommandForRoot} so the command
 * and its recolor time share one source (教訓 5.29 / 5.30).
 */
export function anchorIntervalRecolorTime(
  root: DomainRoot,
  intent: AnchorIntervalEditIntent,
  fallback: TimePoint,
): TimePoint {
  if (intent.op === ANCHOR_INTERVAL_OP.ChangeStart) return intent.newStart;
  if (intent.op === ANCHOR_INTERVAL_OP.SetEnd && intent.newEnd !== null) return intent.newEnd;
  if (intent.op === ANCHOR_INTERVAL_OP.EndHere) return intent.at;
  const entry = root.histories
    .find((h) => h.featureId === intent.featureId)
    ?.series.entries.find((e) => e.anchor.id === intent.anchorId);
  return entry?.start ?? fallback;
}

/** 末端地物の錨の終了を延ばすときだけ、名前を引く時点を延ばした区間の始まりにする（B392）。 */
export function anchorIntervalUndoLabelTime(
  root: DomainRoot,
  intent: AnchorIntervalEditIntent,
): TimePoint | undefined {
  if (intent.op !== ANCHOR_INTERVAL_OP.SetEnd || intent.newEnd === null) return undefined;
  const entry = root.histories.find((h) => h.featureId === intent.featureId)
    ?.series.entries.find((e) => e.anchor.id === intent.anchorId);
  if (entry === undefined || entry.end === null ||
      compareTime(entry.end, intent.newEnd, calendar) >= 0) return undefined;
  return entry.anchor.snapshot.features.some((f) => f.id === intent.featureId && f.kind === FEATURE_KIND.Leaf)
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
  readonly intent: AnchorIntervalEditIntent;
  /** 組み立てた時の根と、その結果。板の適用のときに根が変わっていれば組み立て直す。 */
  readonly base: DomainRoot;
  readonly finalState: DomainRoot;
  /** 確定で生き残りとして言う地物（対象と、最上位になった子・上位領域の下へ戻った子）。 */
  readonly touched: readonly FeatureId[];
}

/** 存続期間の編集を確定の手続きに掛けた結果。組み立てが断ったら U09 の理由をそのまま返す。 */
export type IntervalProcessStart =
  | { readonly ok: false; readonly reason: IntervalRejectReason }
  | {
      readonly ok: true;
      /** 確定した・板で止まった・断った（断りの `message` はそのまま状態行へ出せる文）。 */
      readonly result: ProcessResult<DomainRoot>;
      /** 止まったときに、板の適用の口（{@link LiveIntervalBinding.applyResolutionsFor}）へ渡す提案。 */
      readonly proposal: EditProposal<IntervalSnapshot>;
      readonly cascaded: readonly CascadedEnd[];
      /** 終わりを外す・後ろへ延ばした期間で元の所属へ戻した下位領域（5 回目の 1-1）。 */
      readonly restored: readonly RestoredChild[];
      /**
       * 編集した集約地物の、延ばした期間のうち下位領域の居ない区間を末端地物にしたもの（B74。古い順）。画面の一番下の
       * 行が言う。
       */
      readonly leafPeriods: readonly LeafPeriod[];
    };

export interface LiveIntervalBinding {
  readonly start: (intent: AnchorIntervalEditIntent) => IntervalProcessStart;
  readonly applyResolutionsFor: (
    proposal: EditProposal<IntervalSnapshot>,
  ) => (resolutions: readonly Resolution[]) => ProcessResult<DomainRoot>;
}

/**
 * 存続期間の編集が地図に効き始める最初の年（確定の手続きはこの年から後ろの切れ目を見る）。編集の前の根で、
 * 開始・終わりのうち早いほうを取る。終わりを外して伸ばすなら元の終わり（そこから居るようになる）、開始を前へ
 * 動かすなら新しい開始、錨を消すならその錨の開始（そこから前の錨が続く）、終わらせるならその年。
 */
function intervalEffectTime(root: DomainRoot, intent: AnchorIntervalEditIntent): TimePoint {
  if (intent.op === ANCHOR_INTERVAL_OP.EndHere) return intent.at;
  const entries = root.histories.find((h) => h.featureId === intent.featureId)?.series.entries ?? [];
  const i = entries.findIndex((e) => e.anchor.id === intent.anchorId);
  const entry = entries[i];
  // 錨が見つからなければ組み立てが断っている。念のため配色の年と同じ年にする。
  if (entry === undefined) return anchorIntervalRecolorTime(root, intent, timePointYear(0));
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

/** 存続期間の編集が作った、共有頂点の座標の食い違い（確定で断る理由）。 */
const INTERVAL_VERTEX_DIVERGENCE = 'interval-vertex-divergence';
interface IntervalVertexDivergence {
  readonly kind: typeof INTERVAL_VERTEX_DIVERGENCE;
  readonly vertexId: VertexId;
  /** 利用者が存続期間を変えた地物の名前。 */
  readonly featureName: string;
  /**
   * 食い違う頂点を引いている地物が、存続期間を変えた地物の子孫なら、その名前（集約地物を延ばして、その
   * 下位領域の頂点が食い違う形。B131 の審査 5）。子孫でなければ `null`（同じ上位領域の直轄領などは
   * 「下位領域」と呼ばず、相手として言う。B419）。
   */
  readonly partName: string | null;
  /** 同じ頂点を別の座標で持っている側の地物の名前。 */
  readonly otherName: string;
  readonly at: TimePoint;
}

function isIntervalVertexDivergence(v: unknown): v is IntervalVertexDivergence {
  return typeof v === 'object' && v !== null && (v as { kind?: unknown }).kind === INTERVAL_VERTEX_DIVERGENCE;
}

type AnchorSnapshotOf = Anchor['snapshot'];

/** `id` の頂点を引いている地物（引いている地物が無ければ先頭の地物）。 */
function citingFeature(snapshot: AnchorSnapshotOf, id: VertexId): Feature | undefined {
  return snapshot.features.find((f) => referencedVertexIds(f).includes(id)) ?? snapshot.features[0];
}

/** `at` の断面で `feature` が `ancestorId` の子孫か（親をたどる。輪があっても止まる）。 */
function isDescendantAt(
  result: DomainRoot,
  at: TimePoint,
  feature: Feature,
  ancestorId: FeatureId,
): boolean {
  const seen = new Set<FeatureId>([feature.id]);
  let parentId = feature.parentId;
  while (parentId !== undefined && !seen.has(parentId)) {
    if (parentId === ancestorId) return true;
    seen.add(parentId);
    parentId = featureByIdAt(result, at, parentId)?.parentId;
  }
  return false;
}

/** `at` に効いている `histories` の錨のうち、持ち主がその年に存在する（`existingOwners`）どれか 2 つが、`id` の頂点を別の座標で持っているか。 */
function divergesAt(
  histories: readonly FeatureHistory[],
  at: TimePoint,
  id: VertexId,
  existingOwners: ReadonlySet<FeatureId>,
): boolean {
  let first: Vertex | undefined;
  for (const history of histories) {
    if (!existingOwners.has(history.featureId)) continue;
    const r = resolveAt(history.series, at, calendar);
    if (r.kind !== 'present') continue;
    const body = getVertex(r.entry.anchor.snapshot.vertices, id);
    if (body === undefined) continue;
    if (first === undefined) first = body;
    else if (!quantizedEqual(first.coordinate, body.coordinate)) return true;
  }
  return false;
}

/**
 * 書き換えた系列（結果の側で確定済みと別のオブジェクト）と持ち主が `alsoSeed` にある系列と、それらのどこかの錨と
 * 頂点 id を共有する系列。結果の側と確定済みの側をそれぞれ返す。頂点の表は錨ごとに 1 度だけ見る。
 */
function historiesSharingVertices(
  committed: DomainRoot,
  result: DomainRoot,
  alsoSeed: ReadonlyMap<FeatureId, unknown>,
): { readonly result: readonly FeatureHistory[]; readonly committed: readonly FeatureHistory[] } {
  const priorById = new Map(committed.histories.map((h) => [h.featureId, h]));
  const rewritten = result.histories.filter((h) => priorById.get(h.featureId) !== h || alsoSeed.has(h.featureId));
  const rewrittenIds = new Set(rewritten.map((h) => h.featureId));
  const ids = new Set<VertexId>();
  const collect = (history: FeatureHistory | undefined): void => {
    for (const entry of history?.series.entries ?? []) {
      for (const id of entry.anchor.snapshot.vertices.byId.keys()) ids.add(id);
    }
  };
  for (const history of rewritten) {
    collect(history);
    collect(priorById.get(history.featureId));
  }
  const seen = new Map<AnchorSnapshotOf, boolean>();
  const snapshotShares = (snapshot: AnchorSnapshotOf): boolean => {
    const known = seen.get(snapshot);
    if (known !== undefined) return known;
    const store = snapshot.vertices.byId;
    let hit = false;
    if (store.size <= ids.size) {
      for (const id of store.keys()) {
        if (ids.has(id)) {
          hit = true;
          break;
        }
      }
    } else {
      for (const id of ids) {
        if (store.has(id)) {
          hit = true;
          break;
        }
      }
    }
    seen.set(snapshot, hit);
    return hit;
  };
  const keep = (history: FeatureHistory): boolean =>
    rewrittenIds.has(history.featureId) || history.series.entries.some((e) => snapshotShares(e.anchor.snapshot));
  return { result: result.histories.filter(keep), committed: committed.histories.filter(keep) };
}

/**
 * 確定済みの根では存在せず、結果の根では存在する区間を持つ、直轄領の記録の持ち主と、その区間（古い順）。直轄領の
 * 存在は上位領域の記録で決まるので、直轄領の錨が書き換わらなくても、編集で頂点が年の断面に出入りする（B410）。
 * 直轄領の印を外した記録も、前に直轄領だった持ち主として数える。直轄領の記録が無ければ、存在の索引を作らない。
 */
function domainExistenceGained(committed: DomainRoot, result: DomainRoot): ReadonlyMap<FeatureId, readonly TimeInterval[]> {
  const owners = new Set<FeatureId>();
  for (const root of [committed, result]) {
    for (const h of root.histories) {
      if (h.series.entries.some((e) => e.anchor.snapshot.features.some((f) => isDirectDomainLeaf(f)))) owners.add(h.featureId);
    }
  }
  if (owners.size === 0) return new Map();
  const changes = existenceDiff(liveExistenceIndex(committed, calendar), liveExistenceIndex(result, calendar), owners);
  return new Map(changes.filter((c) => c.gained.length > 0).map((c) => [c.featureId, c.gained]));
}

/**
 * 結果の根で、`from` 以後の切れ目に **確定済みには無かった** 共有頂点の座標の食い違いを探す。読み込みの検査
 * （`detectVertexDivergence`）と同じく、その年に存在する地物の、その年に効いている錨どうしで同じ id の体を量子化して比べる。
 * 調べるのは、その年に効いている錨が確定済みと違う系列と、その年に存在し始める直轄領の頂点だけ（ほかの組は確定済みの
 * まま）。直轄領が `from` より前から存在し始めるなら、その年から調べる。
 *
 * 2 つの錨の組で座標の違う頂点の id は、年に依らないので 1 度だけ求めて覚える（切れ目の多くは遠くの地物の
 * 改名で、錨の組はほとんど変わらない）。確定済みにも同じ食い違いがあるかは年で変わるので、年ごとに見る
 * （B131 の審査 3。組ごと覚えて飛ばすと、前からの食い違いが終わった後の年の新しい食い違いを見落とす）。
 * 最初の 1 件で止める。`subjectId` は利用者が存続期間を変えた地物（文はこの地物の名前で言う）。
 *
 * 見るのは、書き換えた系列と、その系列の錨と頂点 id を 1 つでも共有する系列だけ（B131 の GPT の審査 2）。
 * 食い違いは同じ id の体どうしでしか起きないので、ほかの系列は結果に響かない。年もこの系列たちの境目だけを
 * 見る（ほかの系列の境目では、この系列たちの効いている錨は変わらない）。全部の系列を全部の境目で引くと、
 * 関係の無い錨の数に対して二乗で増える。
 */
function vertexDivergencesIntroduced(
  committed: DomainRoot,
  result: DomainRoot,
  from: TimePoint,
  subjectId: FeatureId,
): readonly IntervalVertexDivergence[] {
  const priorById = new Map(committed.histories.map((h) => [h.featureId, h]));
  // 編集で存在し始める直轄領は、錨が書き換わらなくても比べの相手にし、存在し始める年から調べる（B410）。
  const gained = domainExistenceGained(committed, result);
  const relevant = historiesSharingVertices(committed, result, gained);
  if (relevant.result.length === 0) return [];
  let start = from;
  for (const intervals of gained.values()) {
    for (const iv of intervals) if (compareTime(iv.start, start, calendar) < 0) start = iv.start;
  }
  const gainsAt = (ownerId: FeatureId, at: TimePoint): boolean =>
    gained.get(ownerId)?.some((iv) => isWithin(at, iv.start, iv.end, calendar)) ?? false;
  // 直轄領の錨が変わらなくても、上位領域が集約地物になる年から頂点が断面に出る（B410）。
  const domainParents = new Set<FeatureId>();
  const scopedHistories = [...relevant.result, ...relevant.committed];
  for (const h of scopedHistories) for (const e of h.series.entries) {
    for (const feature of e.anchor.snapshot.features) {
      if (isDirectDomainLeaf(feature) && feature.parentId !== undefined) domainParents.add(feature.parentId);
    }
  }
  const extraBoundaries = domainParents.size === 0 ? [] : [...result.histories, ...committed.histories].filter(
    (h) => h.series.entries.some((e) => e.anchor.snapshot.features.some(
      (f) => f.kind === FEATURE_KIND.Aggregate && domainParents.has(f.id),
    )),
  );
  // 編集の効く年 `from` は、前へずらしても必ず見る（境目でなくても、その年から効く錨が変わる）。
  const times = [start, from, ...distinctAnchorTimes([...scopedHistories, ...extraBoundaries], calendar)]
    .filter((t) => compareTime(t, start, calendar) >= 0)
    .sort((a, b) => compareTime(a, b, calendar))
    .filter((t, i, all) => i === 0 || compareTime(all[i - 1]!, t, calendar) !== 0);
  const differing = new Map<AnchorSnapshotOf, Map<AnchorSnapshotOf, readonly VertexId[]>>();
  const differingIds = (mine: AnchorSnapshotOf, other: AnchorSnapshotOf): readonly VertexId[] => {
    let byOther = differing.get(mine);
    if (byOther === undefined) differing.set(mine, (byOther = new Map()));
    const known = byOther.get(other);
    if (known !== undefined) return known;
    const [small, large] = mine.vertices.byId.size <= other.vertices.byId.size ? [mine, other] : [other, mine];
    const ids: VertexId[] = [];
    for (const v of small.vertices.byId.values()) {
      const w = getVertex(large.vertices, v.id);
      if (w !== undefined && !quantizedEqual(v.coordinate, w.coordinate)) ids.push(v.id);
    }
    byOther.set(other, ids);
    return ids;
  };
  for (const at of times) {
    type OwnedSnapshot = { readonly ownerId: FeatureId; readonly snapshot: AnchorSnapshotOf };
    const present: OwnedSnapshot[] = [];
    const changed: OwnedSnapshot[] = [];
    const existingOwnersOf = (root: DomainRoot): ReadonlySet<FeatureId> =>
      new Set(existingSliceAt(root.histories, at, calendar).entries.map((entry) => entry.ownerId));
    let existingResultOwners: ReadonlySet<FeatureId> | undefined;
    let existingCommittedOwners: ReadonlySet<FeatureId> | undefined;
    for (const history of relevant.result) {
      const now = resolveAt(history.series, at, calendar);
      if (now.kind !== 'present') continue;
      const prior = priorById.get(history.featureId);
      const before = prior === undefined ? undefined : resolveAt(prior.series, at, calendar);
      const current = { ownerId: history.featureId, snapshot: now.entry.anchor.snapshot };
      present.push(current);
      if (before?.kind !== 'present' || before.entry.anchor !== now.entry.anchor || gainsAt(history.featureId, at)) {
        changed.push(current);
      }
    }
    for (const current of changed) {
      for (const peer of present) {
        const mine = current.snapshot;
        const other = peer.snapshot;
        if (other === mine) continue;
        const ids = differingIds(mine, other);
        if (ids.length === 0) continue;
        // その年に存在する持ち主どうしだけを比べる（開くときの検査と同じ範囲。`existence.ts` の決まり 5）。存在の断面は、
        // 頂点の違う組が見つかった年にだけ作る（普通の編集や記録上の食い違いが無い年には作らない）。
        existingResultOwners ??= existingOwnersOf(result);
        if (!existingResultOwners.has(current.ownerId) || !existingResultOwners.has(peer.ownerId)) continue;
        existingCommittedOwners ??= existingOwnersOf(committed);
        for (const id of ids) {
          if (divergesAt(relevant.committed, at, id, existingCommittedOwners)) continue;
          const part = citingFeature(mine, id);
          const peerFeature = citingFeature(other, id);
          const subject = featureByIdAt(result, at, subjectId);
          const subjectName = subject?.attributes.name ?? part?.attributes.name ?? '';
          // 「下位領域」と呼ぶのは、頂点を引いている地物が編集した地物の子孫で、相手が編集した
          // 地物自身でないときだけ（B419）。相手が編集した地物自身の組（例: 同じ上位領域の直轄領と
          // 食い違う形）では、頂点を引いている地物を相手として言い、編集した地物自身を相手にしない。
          const partIsDescendant =
            part !== undefined && part.id !== subjectId && isDescendantAt(result, at, part, subjectId);
          const swapPair =
            peerFeature?.id === subjectId && part !== undefined && part.id !== subjectId;
          return [
            {
              kind: INTERVAL_VERTEX_DIVERGENCE,
              vertexId: id,
              featureName: subjectName,
              partName: partIsDescendant && !swapPair ? part.attributes.name : null,
              otherName: (swapPair ? part : peerFeature)?.attributes.name ?? '',
              at,
            },
          ];
        }
      }
    }
  }
  return [];
}

/**
 * 存続期間の編集の断りを、状態行に出す文にする。座標の食い違いならどの地物のどの年かを言い、それ以外は
 * ほかの確定と同じ文（`editRejectionMessage`）。
 */
export function intervalRejectionText(
  rejected: RejectedResult,
  op?: AnchorIntervalEditIntent['op'],
): string {
  const detail = rejected.detail;
  const divergence = Array.isArray(detail) ? detail.find(isIntervalVertexDivergence) : undefined;
  if (divergence === undefined) return editRejectionMessage(rejected);
  const year = formatTimePoint(divergence.at);
  // 錨を消すのを断るときは、存在する年を変えたときの文（「○年にも存在するようにすると」）と言い分ける
  // （バグ狩り 2026-11-08 の 2 回目 1-4）。
  if (op === ANCHOR_INTERVAL_OP.Delete) {
    return divergence.partName === null
      ? CONSISTENCY_BINDING_TEXT.anchorDeleteVertexDivergence(divergence.featureName, divergence.otherName, year)
      : CONSISTENCY_BINDING_TEXT.anchorDeleteVertexDivergenceOfPart(
          divergence.featureName,
          divergence.partName,
          divergence.otherName,
          year,
        );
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
  op: AnchorIntervalEditIntent['op'],
): ProcessResult<DomainRoot> {
  return result.status === PROCESS_STATUS.Rejected
    ? { ...result, message: intervalRejectionText(result, op) }
    : result;
}

/**
 * 存続期間の編集の確定の手続き（B131）。素性欄の存続期間の欄・「この年に終わったことにする」・時刻レールの
 * 右クリック（終わらせる・錨を消す）が、記録する前に全部これを通る。組み立ては
 * {@link createAnchorIntervalCommandForRoot} と同じ 1 本（`editIntervalState`）。
 *
 * 時間の関門は暦の正しさだけ（{@link checkTimeOver}）: 伸ばした年には、確定済みの根ではその地物がまだ
 * 存在しないので、存在することを求める関門は通らない。
 */
export function createLiveIntervalBinding(access: DomainRootAccess): LiveIntervalBinding {
  const portsFor = (proposal: EditProposal<IntervalSnapshot>): ConsistencyPorts<DomainRoot, IntervalSnapshot> => ({
    applyProposal: (current, p) => {
      if (current === p.snapshot.base) return p.snapshot.finalState;
      const again = editIntervalState(current, p.snapshot.intent);
      // 投げれば手続きの内部の断りになる（`runGuarded`）。板は本物のモーダルなので、普通は起きない。
      if (!again.ok) throw new Error(`interval edit rejected on re-apply: ${again.reason.code}`);
      return again.finalState;
    },
    checkTime: checkTimeOver,
    checkConstraints: (resultState) =>
      vertexDivergencesIntroduced(access.getRoot(), resultState, proposal.anchorTime, proposal.featureId),
    detectSpatial: () => [],
    applyResolution: () => undefined,
    makeCommand: (baseline, finalState, touched) =>
      intervalSwapCommand(baseline, finalState, [...proposal.snapshot.touched, ...touched]),
  });
  const spatialCache = createTerminalShapeCache();
  const detector = introducedOverlapsDetector(createTerminalShapeCache());
  /**
   * 削りを、その編集で新しく効くようになった区間だけに効かせる（B131 の審査 1）。削りは「その年にちょうど始まる
   * 錨があればその錨を書き換える」ので、開始を前へ動かした錨を削ると、区間の終わりで止めなければ編集の前から
   * あった後の年の形まで削れる。区間は編集の前後の根で系列ごとに求める（板の何回目の適用でも同じ）。削る年は、
   * ほかの編集と同じく重なりを見つけた切れ目の年で、重なりの終わる年が先に来ればそこで止める（B153。
   * `applyResolutionAt`）。区間が終わらない（伸ばした先が最後まで続く）なら、重なりの終わりだけで止める。
   */
  const stopFor = (proposal: EditProposal<IntervalSnapshot>): StopOf => {
    const before = new Map(proposal.snapshot.base.histories.map((h) => [h.featureId, h]));
    const after = new Map(proposal.snapshot.finalState.histories.map((h) => [h.featureId, h]));
    const memo = new Map<FeatureId, readonly TimeInterval[]>();
    const spansOf = (historyId: FeatureId): readonly TimeInterval[] => {
      const known = memo.get(historyId);
      if (known !== undefined) return known;
      const now = after.get(historyId);
      const was = before.get(historyId);
      const spans = now === undefined || now === was ? [] : newlyEffectiveSpans(was, now);
      memo.set(historyId, spans);
      return spans;
    };
    return (historyId, time) =>
      spansOf(historyId).find(
        (sp) => compareTime(sp.start, time, calendar) <= 0 && (sp.end === null || compareTime(time, sp.end, calendar) < 0),
      )?.end ?? null;
  };
  return {
    start: (intent) => {
      const root = access.getRoot();
      const edited = editIntervalState(root, intent);
      if (!edited.ok) return edited;
      const proposal = createEditProposal<IntervalSnapshot>(intent.featureId, intervalEffectTime(root, intent), {
        intent,
        base: root,
        finalState: edited.finalState,
        touched: edited.touched,
      });
      const result = runGuarded(
        root,
        proposal,
        bindPortsToProposal(access, portsFor(proposal), proposal, spatialCache, detector, stopFor(proposal)),
      );
      return {
        ok: true,
        result: withIntervalText(result, intent.op),
        proposal,
        cascaded: edited.cascaded,
        restored: edited.restored,
        leafPeriods: edited.leafPeriods,
      };
    },
    applyResolutionsFor: (proposal) => {
      const apply = createAccumulatingApply(
        access,
        {
          ...portsFor(proposal),
          // B322: 元の記録からそのまま運んだ形だけは、期間を動かした直後と比べる。
          // 期間の編集で作った形には、従来どおり編集の前から傷が増えていないかも問う。
          checkBeforeCommit: (finalState, trialState) =>
            ringShapeViolationsIntroduced(access.getRoot(), finalState, trialState).map((violation) => ({
              ...violation, operation: EDIT_OPERATION.ResolveInterval,
            })),
        },
        proposal,
        spatialCache,
        detector,
        stopFor(proposal),
      );
      const { intent, base } = proposal.snapshot;
      return (resolutions): ProcessResult<DomainRoot> => {
        // 置き換えの承認は、確認した記録にだけ効く。重なりの板からも、別の根に組み直して進めない。
        if (intent.op === ANCHOR_INTERVAL_OP.ChangeStart && intent.approvedReplacement !== undefined &&
            access.getRoot() !== base) {
          return {
            status: PROCESS_STATUS.Rejected,
            kind: REJECTION_KIND.ConstraintViolation,
            message: PROPERTY_STRINGS.draftDiscardChangedContext,
          };
        }
        return withIntervalText(apply(resolutions), intent.op);
      };
    },
  };
}
