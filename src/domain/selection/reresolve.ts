// U22 selection — re-resolution after structure changes & time changes.
//
// 教訓 5.11: after merge / split / move / delete, the selection is NOT blanket-
// cleared. The command's CommandResult reports survived / created / deleted IDs,
// and the selection is re-resolved from it: deleted IDs drop out; the "next
// element to operate on" stays selected. 教訓 5.5: when the current time changes,
// the selection is re-validated against the new time. **The selected FEATURE is kept**
// even when it does not exist at the new time (B26, 2026-11-03 の所有者の裁定: 年を
// 動かしても選択を保ち、存在しないことは画面が言う). Selected VERTICES that do not
// exist at the new time are dropped (they cannot be drawn or grabbed).
//
// Pure functions over SelectionState (NFR 5.8). They are the canonical
// re-resolution logic; the thin store calls into these so the rule lives in one
// place (単一の真実源, 教訓 5.29).

import type { CommandResult } from '../command/result';
import type { DomainId, FeatureId, VertexId } from '../ids';

import type { VertexOwnerLookup } from './contracts';
import {
  discardTransient,
  withActiveFeature,
  withVertexSet,
  withoutVertexSet,
  type SelectionState,
} from './state';

// --- Structure-change re-resolution (教訓 5.11) -----------------------------

/**
 * Re-resolve a NEXT-target preference after a structure change. A merge keeps
 * the merged result selected; a split keeps a chosen piece selected; etc. The
 * caller (the command's owning unit) supplies which created/survived element is
 * the "next to operate on", because only it knows the operation's intent
 * (教訓 5.11: re-resolve from the result, not a fixed clear).
 */
export interface NextTargetPreference {
  /** Prefer this feature as the active feature after the change, if it exists. */
  readonly featureId?: FeatureId;
  /** Prefer these vertices (with their owner) as the vertex set, if they exist. */
  readonly vertexSelection?: {
    readonly ownerFeatureId: FeatureId;
    readonly vertexIds: ReadonlySet<VertexId>;
  };
  /**
   * この編集で付け替わった頂点の旧番号→新番号（頂点の移動・吸着）。選んでいる
   * 頂点が旧番号なら新しい番号へ付け替えて選択を保つ。付け替え先が同じ番号に
   * 重なる場合は 1 つにまとまる。
   */
  readonly vertexRenames?: ReadonlyMap<VertexId, VertexId>;
  /** 取り消し専用。新番号から元番号の全候補を保ち、戻した地物の引用で絞る。 */
  readonly undoVertexRenameCandidates?: ReadonlyMap<VertexId, readonly VertexId[]>;
}

function survivesResult(id: DomainId, result: CommandResult): boolean {
  // 次の選択先に昇格するのは、結果が存続または作成を明示した対象だけ。
  // 報告のない既存要素もあり得るため、今の選択からは deleted だけを外す（Step 1）。
  // touched には削除や複合操作の途中だけ存在した要素も入るので使わない。
  return result.survived.has(id) || result.created.has(id);
}

/**
 * Re-resolve selection after a structure-changing command (教訓 5.11).
 *
 * Step 1: drop any selected element the command DELETED.
 * Step 2: if a `preference` is given and its targets are reported as
 *         created or survived, promote them so the "next element to operate on" stays
 *         selected (e.g. the merged feature, a kept split half).
 *
 * The transient interaction is always discarded (a structure change ends any
 * in-flight gesture, 教訓 5.2).
 */
export function reresolveAfterStructureChange(
  state: SelectionState,
  result: CommandResult,
  preference: NextTargetPreference = {},
): SelectionState {
  // Step 1: prune deleted IDs from the current selection.
  let next = state;

  if (next.activeFeature !== null && result.deleted.has(next.activeFeature)) {
    next = withActiveFeature(next, null);
  }

  if (next.vertexOwner !== null) {
    if (result.deleted.has(next.vertexOwner)) {
      next = withoutVertexSet(next);
    } else {
      const kept = new Set<VertexId>();
      for (const vid of next.vertexIds) {
        // 付け替わった頂点は新しい番号で選んだままにする（消えた番号として
        // 外さない）。付け替え先が消えている場合は外す。
        const renamed = preference.vertexRenames?.get(vid) ?? vid;
        if (!result.deleted.has(renamed)) kept.add(renamed);
      }
      next = withVertexSet(next, next.vertexOwner, kept);
    }
  }

  // Step 2: promote the caller's next-target preference if it survived.
  if (
    preference.featureId !== undefined &&
    survivesResult(preference.featureId, result)
  ) {
    next = withActiveFeature(next, preference.featureId);
  }

  if (preference.vertexSelection !== undefined) {
    const pref = preference.vertexSelection;
    if (survivesResult(pref.ownerFeatureId, result)) {
      const kept = new Set<VertexId>();
      for (const vid of pref.vertexIds) {
        if (survivesResult(vid, result)) kept.add(vid);
      }
      if (kept.size > 0) {
        next = withVertexSet(next, pref.ownerFeatureId, kept);
      }
    }
  }

  // Always discard transient — a structure change ends any in-flight gesture.
  return discardTransient(next);
}

// --- Time-change re-validation (教訓 5.5) -----------------------------------

/**
 * Predicates the time re-validation needs: does a feature / vertex exist at a
 * time? Injected (単一の真实源) — the selection unit never resolves time itself
 * (spec 依存). A caller backs this with the U09 anchor-series existence logic.
 */
export interface ExistenceAtTime<T> {
  featureExistsAt(featureId: FeatureId, time: T): boolean;
  vertexExistsAt(ownerFeatureId: FeatureId, vertexId: VertexId, time: T): boolean;
  /**
   * その地物がどこかの年に存在するか（B26。{@link revalidateAfterEdit} だけが読む）。画面は
   * {@link featureExistsAt} と同じ読み取りで答える（歴史の錨が残っていても、どの年にも存在しない地物は偽）。答えない
   * 実装（省略）は「存在する」とみなす ―― 消えたかどうか分からないものを外さない。
   */
  featureExistsInAnyYear?(featureId: FeatureId): boolean;
  /** 全ての境で1対1の対応を証明できたときだけ返す。undefined は従来の両端の見直しに任せる。 */
  confirmedCornerForTimeMove?(
    ownerFeatureId: FeatureId, vertexId: VertexId, fromTime: T, toTime: T,
  ): VertexId | undefined;
  /**
   * 年の移動で、選んでいる頂点が移動先の年に同じ番号で居ないとき、同じ角の
   * 別の番号へ選び直すための対応。頂点を動かすと新しい番号になるので、動かした
   * 年をまたいで年を替えると、同じ角でも番号が違い、そのままでは選択が外れる。
   * 対応は書き置き（旧番号→新番号の記録）で引き、輪の並びの位置では引かない
   * ―― 削除と追加で並びが変わると、同じ位置には別の頂点が居る。対応が無ければ
   * `undefined`（選択は外れる）。年の移動（{@link revalidateForTimeMove}）だけが読む。
   */
  sameCornerVertexId?(
    ownerFeatureId: FeatureId,
    vertexId: VertexId,
    fromTime: T,
    toTime: T,
  ): VertexId | undefined;
}

/**
 * Re-validate the selection against a NEW current time when the **time moves**
 * (教訓 5.5 / B26). Runs on EVERY time-change path (no per-path gate, 教訓 5.6): the
 * store funnels every time move through this one function.
 *
 * - The active feature is **kept** even when it does not exist at `time`（2026-11-03 の
 *   所有者の裁定）. The property panel says it does not exist at that year, and going
 *   back to a year it exists continues with it selected — no re-selection needed.
 * - Selected vertices that do not exist at `time` (or whose owner does not) are
 *   dropped, exactly as {@link revalidateForTime}.
 * - The transient is discarded (a time jump ends any in-flight gesture).
 *
 * Idempotent: returns the SAME reference when nothing changes.
 */
export function revalidateForTimeMove<T>(
  state: SelectionState,
  time: T,
  existence: ExistenceAtTime<T>,
  fromTime?: T,
): SelectionState {
  return pruneVerticesAndTransientForTime(state, time, existence, fromTime);
}

/**
 * **編集・取り消し・やり直しのあと**の見直し（B26。2026-11-03 の所有者の裁定と GPT の審査）。
 *
 * - 選んでいる地物は、**どの年にも存在しなくなったときだけ**外す（`featureExistsInAnyYear`）。
 *   見ている年に存在しないだけなら保つ ―― その年だけ消す削除や、もとから見ている年に存在しない
 *   選択を、関係のない編集の取り消しで外さない。記録ごと消した地物は、その前の段（`CommandResult`
 *   の `deleted`）でも外れる。
 * - 頂点の選択は、見ている年に存在しないものを外す（描けず掴めない。年の移動と同じ）。
 * - 一時状態は捨てる。
 *
 * 旧版（第10波 #5 / 第11波 Fix C）は見ている年に存在しない地物を外していた（{@link revalidateForTime}）。
 */
export function revalidateAfterEdit<T>(
  state: SelectionState,
  time: T,
  existence: ExistenceAtTime<T>,
): SelectionState {
  let next = state;
  if (
    next.activeFeature !== null &&
    existence.featureExistsInAnyYear?.(next.activeFeature) === false
  ) {
    next = withActiveFeature(next, null);
  }
  return pruneVerticesAndTransientForTime(next, time, existence);
}

/**
 * Strict variant: drop any selected feature/vertex that does not exist at `time`. No
 * longer used by the store (a time move keeps the feature — {@link revalidateForTimeMove};
 * an edit drops it only when it is gone from every year — {@link revalidateAfterEdit});
 * kept for the property tests that probe existence at a time. The transient is discarded.
 */
export function revalidateForTime<T>(
  state: SelectionState,
  time: T,
  existence: ExistenceAtTime<T>,
): SelectionState {
  let next = state;

  if (
    next.activeFeature !== null &&
    !existence.featureExistsAt(next.activeFeature, time)
  ) {
    next = withActiveFeature(next, null);
  }

  return pruneVerticesAndTransientForTime(next, time, existence);
}

/** 頂点の選択と一時状態の時刻の見直し（上の 2 つが共有する 1 本）。 */
function pruneVerticesAndTransientForTime<T>(
  state: SelectionState,
  time: T,
  existence: ExistenceAtTime<T>,
  fromTime?: T,
): SelectionState {
  let next = state;

  if (next.vertexOwner !== null) {
    const owner = next.vertexOwner;
    if (!existence.featureExistsAt(owner, time)) {
      next = withoutVertexSet(next);
    } else {
      const kept = new Set<VertexId>();
      const endpoint = (vid: VertexId): VertexId | undefined => {
        // 移動先の年にも同じ番号が居れば、それを保つ。輪の位置では選び直さない。
        if (existence.vertexExistsAt(owner, vid, time)) return vid;
        const renamed = fromTime === undefined
          ? undefined
          : existence.sameCornerVertexId?.(owner, vid, fromTime, time);
        return renamed !== undefined && existence.vertexExistsAt(owner, renamed, time) ? renamed : undefined;
      };
      let proved: Set<VertexId> | undefined;
      let collision = false;
      for (const vid of next.vertexIds) {
        const confirmed = fromTime === undefined
          ? undefined
          : existence.confirmedCornerForTimeMove?.(owner, vid, fromTime, time);
        if (confirmed !== undefined && existence.vertexExistsAt(owner, confirmed, time)) {
          if (kept.has(confirmed)) collision = true;
          proved ??= new Set();
          proved.add(confirmed);
          kept.add(confirmed);
        } else {
          const target = endpoint(vid);
          if (target !== undefined) {
            if (proved?.has(target)) collision = true;
            kept.add(target);
          }
        }
      }
      // 一対一で証明した対応と、証明できず両端で求めた対応を混ぜると、別の角が
      // 同じ番号に潰れることがある。全体として一対一を確かめられないので、元の
      // 選択集合を丸ごと両端の規則へ戻す（先に読んだ順によらない）。
      if (collision) {
        kept.clear();
        for (const vid of next.vertexIds) {
          const target = endpoint(vid);
          if (target !== undefined) kept.add(target);
        }
      }
      // Rebuild ONLY when a vertex was actually dropped or renamed. An equal-size
      // set of the same ids means nothing changed — return `next` UNCHANGED (same
      // reference) rather than allocating an identical set. This makes
      // revalidateForTime IDEMPOTENT on a fully-present selection, so a
      // reference-equality check by a caller (第10波 #5: applyCommandResult only
      // re-sets the selection when revalidation changed it) is exact and the common
      // no-op path fires no redundant store notification / redraw.
      const unchanged =
        kept.size === next.vertexIds.size && [...kept].every((vid) => next.vertexIds.has(vid));
      if (!unchanged) {
        next = withVertexSet(next, owner, kept);
      }
    }
  }

  return discardTransient(next);
}

// --- Display re-validation (選択 heal の対称性: time / root / control ↔ 選択) --

/**
 * Re-validate the vertex selection against the CURRENT display resolution — the
 * symmetric sibling of {@link revalidateForTime} on the display axis (選択 heal の
 * 対称性完成, 教訓 5.5 / 5.6 / 5.11). Any change to a display-resolution input
 * (domain root, current time, or displayControl depth/focus) can make selected
 * vertices vanish from the display's owner lookup (display-resolution-cache
 * `vertexOwners` — ONLY the frame's grabbable features own vertices): the owning
 * leaf rolls up into an aggregate (Omit), or the hierarchy itself changes at a new
 * time / after an edit / undo. The property panel would then classify the
 * still-selected vertices as CONTEXT_KIND.Unknown「選択頂点の所有地物を特定でき
 * ません」. We re-resolve the selection instead of leaving it dangling.
 *
 * PER-VERTEX re-resolution through the injected {@link VertexOwnerLookup} — the SAME
 * contract the panel's context classification and the hit-test owner map use (単一
 * 真実源, 教訓 5.29); the composition root backs it with resolveDisplayFor's
 * `owners`. Per-vertex (NOT a whole-owner verdict check) because a SHARED vertex can
 * survive through a DIFFERENT owner: with 隣接 features A / B sharing vertex v
 * (first-wins owner A), a display change that omits A while B stays Real keeps v
 * drawn and selectable via B — so v is KEPT and the selection's owner is REWRITTEN
 * to the surviving resolved owner (never a blanket clear, 教訓 5.11):
 *
 *   1. Every selected vertex is resolved through the lookup; unresolvable vertices
 *      (owned by nothing drawn this frame) are pruned.
 *   2. Survivors are grouped by their resolved owner. FR-81 (one owner per vertex
 *      set) picks ONE group deterministically: the CURRENT owner's group when it
 *      still owns any survivor, else the group of the FIRST surviving vertex in
 *      selection iteration order (the same first-wins spirit as the owner map).
 *   3. `vertexOwner` is rewritten to the kept group's owner (it may differ from the
 *      pre-heal owner — the shared-vertex case above).
 *
 * ACTIVE-FEATURE EXCEPTION: the ACTIVE feature's edit handles (and thus its
 * vertices) are drawn even when it is aggregation-omitted (draw ⊇ hit,
 * active-feature-handles.ts), so a vertex selection OWNED BY the active feature is
 * never pruned by a display change. The active feature itself is left untouched: a
 * display change never alters feature EXISTENCE (that is the time regime's job).
 *
 * The transient is PRESERVED (unlike the time / structure paths): display control is
 * a non-interfering axis (FR-42 非干渉) — a display re-validation must not abort an
 * in-progress gesture. Idempotent: when every vertex still resolves to the current
 * owner the SAME reference is returned (no redundant notification / redraw), and the
 * lookup is never consulted for an empty / active-owned selection.
 */
export function revalidateForDisplay(
  state: SelectionState,
  ownerLookup: VertexOwnerLookup,
): SelectionState {
  // No vertex selection ⇒ nothing to heal (the injected lookup is NOT consulted, so
  // the common empty/active-only case costs nothing).
  if (state.vertexOwner === null) return state;
  // The active feature keeps its handles (its vertices stay grabbable) even when
  // omitted, so a vertex selection owned by it survives a display change.
  if (state.vertexOwner === state.activeFeature) return state;

  // Step 1+2: resolve every vertex, group survivors by their CURRENT display owner.
  // Map iteration preserves insertion order, so the first-resolved group is the
  // deterministic fallback pick below.
  const byOwner = new Map<FeatureId, Set<VertexId>>();
  for (const vid of state.vertexIds) {
    const owner = ownerLookup.ownerOf(vid);
    if (owner === null) continue; // owned by nothing drawn this frame → prune
    const group = byOwner.get(owner);
    if (group === undefined) byOwner.set(owner, new Set([vid]));
    else group.add(vid);
  }

  // Nothing survives → drop the dangling set; activeFeature + transient stay intact.
  if (byOwner.size === 0) return withoutVertexSet(state);

  // Step 2 (deterministic single-owner pick, FR-81) + Step 3 (owner rewrite).
  const previous = state.vertexOwner;
  const keptOwner = byOwner.has(previous)
    ? previous
    : (byOwner.keys().next().value as FeatureId);
  const kept = byOwner.get(keptOwner) as Set<VertexId>;

  // Idempotent no-op: same owner and no vertex pruned → same reference.
  if (keptOwner === previous && kept.size === state.vertexIds.size) return state;
  return withVertexSet(state, keptOwner, kept);
}
