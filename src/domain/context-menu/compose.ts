// U36 context menu — the PURE composition function (FR-96, 教訓 5.10 / 5.13 /
// 5.19 / 5.25 / 5.27).
//
// `composeContextMenu(input) → ContextMenuModel | NO_MENU` is the single source
// of truth for "which items, in which state, for the current selection" (spec
// §4.1). It is副作用なしの純粋関数 so Vitest runs it alone (技術方針 2.5). The
// shell calls it on right-click and renders the resulting model; the SAME
// composition feeds any future shortcut-availability hints (spec §4.1 単一の真
// 実源, drift防止).
//
// 出し分け規約 (FR-96):
//   共通 (点/線/面いずれでも): 削除・プロパティ編集・この年に歴史の錨を作成
//   共有頂点を1つ以上含む    : 共有解除
//   末端地物                 : 分割・所属変更・結合
//   集約地物                 : 所属変更・結合
//
// CRITICAL discipline:
//   - 教訓 5.13: a SINGLE permission flag (`canEdit`) gates the WHOLE function —
//     view-only returns NO_MENU, generating zero edit items. No per-item check.
//   - 教訓 5.10: the RAW selection (active 0/1, vertex set 空/単一/複数/所有者
//     不明) is evaluated to the raw values; each state maps one-to-one to an
//     offered set. 空選択 → NO_MENU.
//   - 教訓 5.25: 分割 is leaf-ONLY. An aggregate never gets分割 "for symmetry".
//   - 教訓 5.27: 結合(U30) and 所属変更(U28) are separate items / separate flows.
//   - 教訓 5.18: emptiness (vertex set size, owners) is decided by length, not a
//     falsy short-circuit.
//
// LAYER: pure `domain`. No React / Electron import.

import { assertNever } from '../assert-never';
import { CONTEXT_KIND, type VertexContext } from '../selection/context';
import type { FeatureId, VertexId } from '../ids';

import {
  FEATURE_KIND,
  MENU_TOOL_KIND,
  type AxisEmphasisLookup,
  type FeatureKind,
  type FeatureKindLookup,
  type MenuToolKind,
  type SharedVertexLookup,
} from './contracts';
import {
  DISABLE_REASON,
  MENU_ITEM_KIND,
  type ContextMenuItem,
  disabledItem,
  enabledItem,
  itemOnMonthDay,
} from './items';

// --- Screen position (a local plain {x,y}; no render/ui import) --------------
//
// The menu's display position is screen pixels. We keep a minimal local type so
// the domain layer stays free of any render/ui import (技術方針 2.13 内向き依存).
export interface MenuPosition {
  readonly x: number;
  readonly y: number;
}

// --- Composition input -------------------------------------------------------
//
// The whole input the composer needs (spec §4.1). RAW selection values (教訓
// 5.10) plus the analyzed vertex context (U22 truth), the right-click position,
// the optionally-hit element, the tool kind, the permission flag, and the two
// injected lookups (kind / shared) that are the single sources for feature kind
// and shared判定 (教訓 5.29).

export interface ComposeInput {
  /** Active feature (FR-79): exactly 0 or 1. */
  readonly activeFeature: FeatureId | null;
  /** RAW vertex-selection set (FR-80). Evaluated to its raw size (教訓 5.10). */
  readonly vertexIds: ReadonlySet<VertexId>;
  /** U22's analyzed vertex context (FR-81) — single/multi/unknown/empty. */
  readonly vertexContext: VertexContext;
  /** The vertex the right-click hit, if any (the unshare first候補, §4.3). */
  readonly hitVertexId: VertexId | null;
  /** Where the menu should open (screen pixels). */
  readonly position: MenuPosition;
  /** Current tool kind (FR-96 input). */
  readonly toolKind: MenuToolKind;
  /** The ONE permission gate (教訓 5.13). false ⇒ NO_MENU. */
  readonly canEdit: boolean;
  /** Single source for the target feature's kind (教訓 5.19). */
  readonly featureKindLookup: FeatureKindLookup;
  /** Single source for "is this vertex shared" (FR-33, 教訓 5.29). */
  readonly sharedLookup: SharedVertexLookup;
  /**
   * The session's PER-FEATURE 強調集合 (FR-113 Phase 2 — the store's
   * `filter.emphasizedIds`, handed in verbatim: this is a VALUE, not a re-derivation).
   * It decides WHICH of the mutually-exclusive 強調 / 強調解除 items is offered — the exact
   * channel the item writes, so the LABEL always names the membership it will flip.
   *
   * It does NOT decide whether that item is ENABLED: the PAINTED emphasis is the union of
   * this set with the 種別/深度 axes, so a target already emphasized by an axis would not
   * change appearance either way. {@link ComposeInput.axisEmphasisLookup} is the second
   * axis of that 3-state出し分け (see it for the full rule).
   */
  readonly emphasizedFeatureIds: ReadonlySet<FeatureId>;
  /**
   * "Is this feature emphasized by a channel OTHER than {@link emphasizedFeatureIds}?"
   * (FR-113 Phase 2 — the 種別/深度 強調軸, derived by the caller from the SAME resolution
   * the map paints, 教訓 5.29).
   *
   * WHY: the 強調/強調解除 item writes the PER-FEATURE channel only, while what the user
   * SEES is the union. With 面 種別強調 ON, adding an area to (or removing it from) the
   * per-feature set dims/undims nothing — the label would promise an effect that never
   * happens (出す≠起きる, 教訓 5.6). So the pair is offered in THREE states, not two:
   *   - not axis-emphasized, not in the set → 「この地物を強調」 ENABLED;
   *   - not axis-emphasized, in the set     → 「強調を解除」 ENABLED;
   *   - axis-emphasized (either membership) → the same label, SHOWN-BUT-DISABLED with
   *     {@link DISABLE_REASON.EmphasisFromOtherAxis} pointing at the panel's
   *     「強調をすべて解除」— the ONE action that does clear the 種別/深度 axis.
   */
  readonly axisEmphasisLookup: AxisEmphasisLookup;
  /** B708: 個別非表示の上書きが既にあるか。出した項目が何も変えない状態を理由つきで断る。 */
  readonly isIndividuallyHidden?: ((featureId: FeatureId) => boolean) | undefined;
  /**
   * いま見ている年に、対象の地物の錨が既にあるか（FR-57 / 設計書 §D.3）。「この年に歴史の錨を作成」
   * の有効・無効だけを決める、任意の入力である。
   *
   * なぜ任意（省略可）なのか。この関数は純粋で、錨の系列（履歴）を知らない。錨があるかどうかは
   * ドメインの記録でしか出せず、それを compose に持ち込むと単一の真実源が
   * 2 つに割れる（教訓 5.30）。そこで判定そのものは呼び出し側が行い、結果の真偽値だけを渡す形に
   * した。渡さない呼び出し側（右クリック以外の組み立て）を壊さないため、既定は「有効で出す」。
   *
   * - 省略（undefined）: 有効で出す。押したときに App 側のコマンドの `canRun` が偽なら何も
   *   起きない（判定は 1 か所のまま — 教訓 5.13。ここに 2 つ目の関門を作らない）。
   * - `false`: 有効で出す（この年にはまだ錨が無い＝押せば 1 本増える）。
   * - `true` のときだけ、{@link DISABLE_REASON.AnchorAlreadyAtThisYear} を付けて
   *   出したまま無効にする（「押しても無反応」を避ける、出す=起きる, 教訓 5.6）。
   */
  readonly hasAnchorAtCurrentTime?: boolean | undefined;
  /** いま見ている時点が年の途中なら、その言い方（「1200年7月1日」）。年ちょうどなら渡さない。 */
  readonly monthDay?: string | undefined;
  readonly endHereRefusal?: typeof DISABLE_REASON.EndHereAtRunStart | typeof DISABLE_REASON.EndHereNoSurvivingPeriod | null | undefined;
  /**
   * いま印を付けてある地物（`markedFeatures`, 増分 7 / 設計書 §D.5）。任意 ―― 渡さない
   * 呼び出し側では印の項目そのものを出さない（既定は空集合）。
   *
   * これが決めるのは 4 つ。①「対象に加える」と「対象から外す」のどちらを出すか
   * （強調のペアと同じ形で、**ラベルが必ず起きることを言う**）。②「選んだものの所属を
   * まとめて変える」を出すか（1 件以上のときだけ。0 件で出すと押しても何も起きない）。
   * ③「種別ラベルを一括設定」を出すか（同上）。④「結合」を押せるか（押した地物を含む
   * 2 件以上のときだけ。B479）。
   */
  readonly markedFeatureIds?: ReadonlySet<FeatureId> | undefined;
}

// --- Resolved menu target (UI 文脈優先, 教訓 5.3 / 5.4) ----------------------
//
// The操作対象 is "what is selected now" — active feature first, else a SINGLE
// owner vertex context (§4.2). A multi/unknown owner cannot name one feature, so
// feature-wide items (分割/所属変更/結合) are omitted there (受け入れ基準 8).

export const MENU_TARGET_KIND = {
  /** Active feature is the target (FR-79 priority). */
  Feature: 'feature',
  /** No active feature; only a vertex selection (possible shared頂点 only). */
  VertexOnly: 'vertexOnly',
  /** Nothing actionable selected → no menu. */
  None: 'none',
} as const;

/**
 * The resolved target. `Feature` carries the feature id + kind (feature-wide
 * items可); `VertexOnly` carries the owner (if single) WITH its resolved kind so
 * the SAME feature-wide items the composer offered can also dispatch (出す=発火
 * できる, 受け入れ基準 6/8, 教訓 5.6); `None` carries nothing.
 *
 * BOTH actionable variants carry `sharedVertexIds` — the共有頂点部分集合 of the
 * selection (NOT the whole set). The composer computes it once from the injected
 * lookup; the dispatch hands EXACTLY this subset to U11 so non-shared vertices
 * are never sent as unshare targets (contracts.ts payload semantics「≥1 shared」,
 * 教訓 5.29 単一の真実源).
 */
export type MenuTarget =
  | {
      readonly kind: typeof MENU_TARGET_KIND.Feature;
      readonly featureId: FeatureId;
      readonly featureKind: FeatureKind;
      readonly vertexIds: ReadonlySet<VertexId>;
      /** The shared subset of `vertexIds` (the unshare対象, §4.3). */
      readonly sharedVertexIds: ReadonlySet<VertexId>;
    }
  | {
      readonly kind: typeof MENU_TARGET_KIND.VertexOnly;
      /** Single owner of the vertex set, or null (multi/unknown). */
      readonly ownerFeatureId: FeatureId | null;
      /**
       * The single owner's resolved kind, or null when there is no single owner
       * (multi/unknown) OR the owner's kind cannot be resolved. Carried so the
       * dispatch can fire the feature-wide items the composer offered without the
       * shell re-resolving the kind (受け入れ基準 6/8, 教訓 5.19).
       */
      readonly ownerFeatureKind: FeatureKind | null;
      readonly vertexIds: ReadonlySet<VertexId>;
      /** The shared subset of `vertexIds` (the unshare対象, §4.3). */
      readonly sharedVertexIds: ReadonlySet<VertexId>;
    }
  | { readonly kind: typeof MENU_TARGET_KIND.None };

/**
 * 対象が 1 つに定まるときの地物 id。定まらなければ null。
 *
 * 左クリックと右クリックで「この年に錳を作る」の可否を **同じ地物に対して**
 * 判定するための取り出し口である（増分 2 の手直し A5 / GPT#9）。組み立て側は
 * 錳の系列を知らないので（純粋）、呼び出し側がこの id でドメインを引き、結果を
 * {@link ComposeInput.hasAnchorAtCurrentTime} として戻す。{@link dispatchMenuItem} が
 * 鍵にするのと **まったく同じ判定**（Feature なら自分、VertexOnly なら単一の
 * 所有者）なので、出し分けと発火がずれない（出す=起きる, 教訓 5.6）。
 */
export function menuTargetFeatureId(target: MenuTarget): FeatureId | null {
  switch (target.kind) {
    case MENU_TARGET_KIND.Feature:
      return target.featureId;
    case MENU_TARGET_KIND.VertexOnly:
      return target.ownerFeatureKind === null ? null : target.ownerFeatureId;
    case MENU_TARGET_KIND.None:
      return null;
  }
}

/**
 * Resolve the menu target from the RAW selection (教訓 5.3 / 5.4 / 5.10). Active
 * feature wins; else a non-empty vertex set yields VertexOnly (with the single
 * owner if the context resolves to one); else None. The data source is never
 * scanned for a default (教訓 5.4).
 */
export function resolveMenuTarget(input: ComposeInput): MenuTarget {
  // The共有頂点部分集合 is computed ONCE here from the injected lookup (教訓 5.29
  // 単一の真実源) and carried on the target so dispatch hands U11 exactly the
  // shared vertices — never the whole selection (contracts payload「≥1 shared」).
  const shared = sharedVerticesIn(input.vertexIds, input.sharedLookup);

  // Active feature first (UI 文脈優先, 教訓 5.3).
  if (input.activeFeature !== null) {
    const fk = input.featureKindLookup.kindOf(input.activeFeature);
    // Unresolvable active feature → no actionable target (no default fallback).
    if (fk === null) {
      return { kind: MENU_TARGET_KIND.None };
    }
    return {
      kind: MENU_TARGET_KIND.Feature,
      featureId: input.activeFeature,
      featureKind: fk,
      vertexIds: new Set(input.vertexIds),
      sharedVertexIds: shared,
    };
  }

  // No active feature: a non-empty vertex set is the only other actionable case
  // (教訓 5.18: decide on the set's size, not a falsy short-circuit).
  if (input.vertexIds.size === 0) {
    return { kind: MENU_TARGET_KIND.None };
  }

  // A single-owner vertex context can name a feature → that feature's kind lets
  // feature-wide items be offered AND dispatched (§4.2, 受け入れ基準 6/8). Resolve
  // the kind HERE (the single source, 教訓 5.19) and carry it so the dispatch
  // does not depend on the shell re-resolving it. Multi/Unknown name no single
  // feature → both owner id and kind are null (feature-wide items omitted).
  const ctx = input.vertexContext;
  const ownerFeatureId = ctx.kind === CONTEXT_KIND.Single ? ctx.ownerFeatureId : null;
  const ownerFeatureKind =
    ownerFeatureId === null ? null : input.featureKindLookup.kindOf(ownerFeatureId);
  return {
    kind: MENU_TARGET_KIND.VertexOnly,
    ownerFeatureId,
    ownerFeatureKind,
    vertexIds: new Set(input.vertexIds),
    sharedVertexIds: shared,
  };
}

// --- The composed model ------------------------------------------------------

export const NO_MENU = { kind: 'noMenu' } as const;

/** 印が渡されなかったときの空集合（同一性を保つ）。 */
const EMPTY_MARKED: ReadonlySet<FeatureId> = new Set();
export type NoMenu = typeof NO_MENU;

/**
 * The composed menu (ContextMenuModel, spec §4.8): the resolved target, the
 * ordered item list, and the screen position. Immutable value. The empty-
 * selection / view-only cases are the SEPARATE {@link NO_MENU} value rather than
 * a model with zero items, so "no menu at all" and "menu with disabled items"
 * are distinct states (教訓 5.18).
 */
export interface ContextMenuModel {
  readonly kind: 'menu';
  readonly target: MenuTarget;
  readonly items: readonly ContextMenuItem[];
  readonly position: MenuPosition;
  /** {@link ComposeInput.monthDay}。押せない理由の文が使う。 */
  readonly monthDay?: string;
  /**
   * 組み立てた時点で印が付いていた地物（増分 7）。**模型が自分で運ぶ**ので、
   * 「選んだ n 件をまとめて…」の項目は、出したときと同じ集合に対して発火する
   * （メニューを開いてから印が変わっても、押した項目が約束した相手からずれない
   * ＝教訓 5.6「出したものが起きる」）。
   *
   * **任意**にしてある ―― 印を持たない呼び出し側（薄い検査台や、印の項目を出さない
   * 組み立て）が模型を手で組めるようにするためで、{@link composeContextMenu} は必ず
   * 埋める。読む側は空集合に倒す。
   */
  readonly markedFeatureIds?: ReadonlySet<FeatureId> | undefined;
}

// --- Shared-vertex detection over the RAW set (FR-33, 教訓 5.10 / 5.29) ------

/** The shared vertices within the selection set (the unshare对象, §4.3). */
function sharedVerticesIn(
  vertexIds: ReadonlySet<VertexId>,
  lookup: SharedVertexLookup,
): Set<VertexId> {
  const shared = new Set<VertexId>();
  for (const vid of vertexIds) {
    if (lookup.isShared(vid)) shared.add(vid);
  }
  return shared;
}

// --- Item-set builders (出し分け規約, FR-96) ---------------------------------

/**
 * 結合 (U30, FR-52)。結合機能は 2 件以上の印をそのまま対象にするため、押した地物を含む 2 件以上の
 * 印があるときだけ操作できる（B479）。押した地物が印に入っていないときに操作できるようにすると、
 * 押した地物を含まない結合が始まってしまう。
 */
function mergeItemFor(
  featureId: FeatureId, marked: ReadonlySet<FeatureId>, lookup: FeatureKindLookup,
): ContextMenuItem {
  if (marked.size < 2) return disabledItem(MENU_ITEM_KIND.Merge, DISABLE_REASON.MergeNeedsMoreTargets);
  if (!marked.has(featureId)) return disabledItem(MENU_ITEM_KIND.Merge, DISABLE_REASON.MergeTargetNotMarked);
  for (const id of marked) {
    const kind = lookup.kindOf(id);
    if (kind === FEATURE_KIND.Point || kind === FEATURE_KIND.Line) {
      return disabledItem(MENU_ITEM_KIND.Merge, DISABLE_REASON.MergeNotArea);
    }
  }
  return enabledItem(MENU_ITEM_KIND.Merge);
}

/** 選択した地物の所属を一括変更する項目。点情報・線情報は上位領域を持たないので、面情報が 1 つも無ければ押せない。 */
function reparentMarkedItem(marked: ReadonlySet<FeatureId>, lookup: FeatureKindLookup): ContextMenuItem {
  const noArea = [...marked].every((id) => {
    const kind = lookup.kindOf(id);
    return kind === FEATURE_KIND.Point || kind === FEATURE_KIND.Line;
  });
  return noArea
    ? disabledItem(MENU_ITEM_KIND.ReparentMarked, DISABLE_REASON.ReparentNotArea)
    : enabledItem(MENU_ITEM_KIND.ReparentMarked);
}

/** 面情報の項目: 分割（末端地物だけ。FR-44）・所属変更・結合。点情報・線情報には何も出さない（FR-96）。 */
function areaFeatureItems(
  featureId: FeatureId,
  kind: FeatureKind,
  marked: ReadonlySet<FeatureId>,
  lookup: FeatureKindLookup,
): ContextMenuItem[] {
  if (kind !== FEATURE_KIND.Leaf && kind !== FEATURE_KIND.Aggregate) return [];
  return [
    ...(kind === FEATURE_KIND.Leaf ? [enabledItem(MENU_ITEM_KIND.Split)] : []),
    // 所属変更 (U28) — distinct concept/flow from結合 (教訓 5.27).
    enabledItem(MENU_ITEM_KIND.ChangeAffiliation),
    mergeItemFor(featureId, marked, lookup),
  ];
}

/**
 * The削除 item, granularity chosen to MATCH what the live delete funnel
 * (COMMAND_ID.EditDelete → runEditDelete) will actually do given the selection (教訓
 * 5.6, 出す=起きる):
 *   - a vertex selection is present → 頂点を削除 (FR-88 頂点削除, reshapes the feature);
 *   - no vertex selection → 削除 (地物全体, FR-85 全錨削除).
 * This is the Delete×VertexOnly / vertex-hit 乖離解消: 削除 never shows「地物削除」when the
 * user has vertices selected (would be data loss), and 頂点を削除 never shows when the
 * whole feature is the target.
 */
function deleteItemFor(hasVertexSelection: boolean): ContextMenuItem {
  return hasVertexSelection
    ? enabledItem(MENU_ITEM_KIND.DeleteVertex)
    : enabledItem(MENU_ITEM_KIND.Delete);
}

/**
 * 「この年に歴史の錨を作成」の項目（FR-57 / 設計書 §D.3・§I.3）。対象の地物が 1 つに定まるとき、
 * つまりプロパティ編集を出すのと同じ条件で、その直後に置く。
 *
 * 出す・出さないの判定に「その年に錨があるか」は使わない。この関数は純粋で、錨の系列を知らない
 * からである（判定はドメインの履歴を引かないと出せず、ここに持ち込むと真実源が 2 つに割れる —
 * 教訓 5.30）。呼び出し側が {@link ComposeInput.hasAnchorAtCurrentTime} を渡してくれたときだけ、
 * 既に錨がある年では「出したまま無効」にして理由を見せる（黙って消さず、押しても無反応にもしない
 * — 出す=起きる, 教訓 5.6）。渡されなければ有効のまま出し、押したときの可否は App 側のコマンドの
 * `canRun` 1 か所が決める（2 つ目の関門を書かない — 教訓 5.13）。
 *
 * 読むだけ（canEdit=false）ではメニューごと出ないので、ここに権限の判定は書かない（教訓 5.13）。
 */
function createAnchorHereItem(hasAnchorAtCurrentTime: boolean | undefined): ContextMenuItem {
  return hasAnchorAtCurrentTime === true
    ? disabledItem(MENU_ITEM_KIND.CreateAnchorHere, DISABLE_REASON.AnchorAlreadyAtThisYear)
    : enabledItem(MENU_ITEM_KIND.CreateAnchorHere);
}

/**
 * The feature a 表示制御 item (個別非表示 / 強調 / 強調解除) can target: a Feature target's
 * own id, or a single-owner VertexOnly target's resolved owner. Returns null for a
 * multi/unknown owner or a None target — the SAME condition {@link dispatchMenuItem}'s
 * `featureTargetOf` resolves, so 出す=発火できる (教訓 5.6). These ops are display-only,
 * so they do NOT depend on the owner KIND (unlike 分割/所属変更); but keeping the
 * condition aligned with featureTargetOf (owner id AND kind) keeps compose/dispatch in
 * lock-step and avoids offering an item the dispatch would block.
 */
function displayControlFeatureId(target: MenuTarget): FeatureId | null {
  switch (target.kind) {
    case MENU_TARGET_KIND.Feature:
      return target.featureId;
    case MENU_TARGET_KIND.VertexOnly:
      return target.ownerFeatureId !== null && target.ownerFeatureKind !== null
        ? target.ownerFeatureId
        : null;
    case MENU_TARGET_KIND.None:
      return null;
    default:
      return assertNever(target);
  }
}

/**
 * Compose the context menu (FR-96 / FR-113). Returns {@link NO_MENU} when nothing
 * actionable is selected (教訓 5.10 / 5.18); otherwise a model with the offered items
 * in a stable order.
 *
 * EDIT items (削除・プロパティ編集・面情報・共有解除) require editing permission — in
 * 表示専用モード (canEdit=false) they are ALL suppressed (教訓 5.13 一括無効化). The
 * DISPLAY-only 表示制御 items (FR-113 個別非表示 + Phase 2 強調/強調解除) are session display
 * ops, not edits, so they are offered even in View mode for any resolvable single-feature
 * target — the items that survive the view-only gate (ユーザー裁定: View モードでも可).
 *
 * Order: common (削除・プロパティ編集・この年に歴史の錨を作成) → 面情報 (分割・所属変更・結合, leaf only)
 * → 共有解除 (when shared vertices present) → 表示制御 (個別非表示 → 強調/強調解除, last). The tool kind
 * is part of the input (FR-96): the knife tool, already in a split session, omits the
 * redundant 分割 item (受け入れ基準 4: 項目集合がツール種類で変わる).
 */
export function composeContextMenu(input: ComposeInput): ContextMenuModel | NoMenu {
  const target = resolveMenuTarget(input);
  if (target.kind === MENU_TARGET_KIND.None) {
    return NO_MENU; // 空選択: メニューを構成しない (受け入れ基準 1).
  }

  const items: ContextMenuItem[] = [];
  const marked = input.markedFeatureIds ?? EMPTY_MARKED;

  // 編集項目: 教訓 5.13 — 表示専用モード (canEdit=false) では一括無効化 (0 件). Only the
  // display-only 個別非表示 below survives view-only.
  if (input.canEdit) {
    switch (target.kind) {
      case MENU_TARGET_KIND.Feature: {
        // 「この年で終了する」（設計書 §A.3 の削除の入口 A）。**削除より上**に置く。利用者が「消す」と言う操作の
        // 実体はたいてい終了であり、既定の入口はこちらである（注記と実装が逆になっていた＝Fable #10）。下位領域も
        // 自分の歴史の錨を持つ（開くときに揃える。B58）ため、どの地物にも表示し、存続期間の初めなどは無効にする。
        // 押したときの可否は App 側の 1 か所で判定する。
        items.push(input.endHereRefusal != null
          ? disabledItem(MENU_ITEM_KIND.EndHere, input.endHereRefusal)
          : enabledItem(MENU_ITEM_KIND.EndHere));
        // 共通項目 (点/線/面いずれでも): 削除 vs 頂点を削除 by whether vertices are selected.
        items.push(deleteItemFor(target.vertexIds.size > 0));
        items.push(enabledItem(MENU_ITEM_KIND.EditProperties));
        // FR-57 / 設計書 §D.3: プロパティ編集の直後に「この年に歴史の錨を作成」。
        items.push(createAnchorHereItem(input.hasAnchorAtCurrentTime));
        items.push(
          ...filterByTool(areaFeatureItems(target.featureId, target.featureKind, marked, input.featureKindLookup), input.toolKind),
        );
        // 共有解除: a Feature target ALWAYS names a resolvable owner (the active feature),
        // so unshare is owner-qualified — offered whenever a shared頂点 is in the selection.
        if (target.sharedVertexIds.size > 0) {
          items.push(enabledItem(MENU_ITEM_KIND.Unshare));
        }
        break;
      }
      case MENU_TARGET_KIND.VertexOnly: {
        // A VertexOnly target only acts when a SINGLE owner resolves (受け入れ基準 8):
        //   - owner unknown/multi → NO feature-wide items AND NO 共有解除. 共有解除 is
        //     OWNER-QUALIFIED (右クリック「共有解除」= この所有者の参照を剥がす): without a
        //     confirmed owner the reresolve cannot remap the selection (owner-null dangling
        //     guard), so it is not offered at all.
        //   - single owner → 頂点を削除 (a VertexOnly always has a vertex selection) +
        //     プロパティ編集 + (leaf面情報) + 共有解除(if shared). The owner kind was resolved
        //     once on the target (教訓 5.19); the dispatch reads the SAME owner/kind so every
        //     offered item fires (出す=発火できる, 受け入れ基準 6/8, 教訓 5.6).
        if (target.ownerFeatureId !== null && target.ownerFeatureKind !== null) {
          items.push(enabledItem(MENU_ITEM_KIND.DeleteVertex));
          items.push(enabledItem(MENU_ITEM_KIND.EditProperties));
          // FR-57 / 設計書 §D.3: プロパティ編集の直後に「この年に歴史の錨を作成」。対象が 1 つに
          // 定まっているここでは、プロパティ編集と同じ相手（単一の所有地物）に錨を足せる。
          items.push(createAnchorHereItem(input.hasAnchorAtCurrentTime));
          items.push(
            ...filterByTool(
              areaFeatureItems(target.ownerFeatureId, target.ownerFeatureKind, marked, input.featureKindLookup),
              input.toolKind,
            ),
          );
          if (target.sharedVertexIds.size > 0) {
            items.push(enabledItem(MENU_ITEM_KIND.Unshare));
          }
        }
        break;
      }
      default:
        // None was returned before the switch; the residual union is never here.
        return assertNever(target);
    }
  }

  // 表示制御項目 (FR-113) — display-only, offered REGARDLESS of canEdit for any resolvable
  // single-feature target. Placed LAST so the edit item order is unchanged. 個別非表示 first,
  // then the 強調 pair: exactly ONE of 「この地物を強調」/「強調を解除」 is offered, its LABEL
  // chosen by the target's CURRENT membership in the per-feature 強調集合 (the channel the
  // item writes) and its ENABLED state by whether the 種別/深度軸 already emphasizes it —
  // an axis-emphasized target would not change appearance either way, so the item is shown
  // DISABLED with the reason instead of firing a no-op (出す=起きる, 教訓 5.6).
  const displayTargetId = displayControlFeatureId(target);

  // 対象の印（増分 7 / 設計書 §D.5・§I.3）。**閲覧のみのときは表示しない**――印は「まとめて直す
  // 相手」を集める操作なので、編集できない状態では集めても使い道がない（表示制御の個別非表示・
  // 強調とはここが違う）。
  if (input.canEdit && displayTargetId !== null) {
    items.push(
      enabledItem(
        marked.has(displayTargetId) ? MENU_ITEM_KIND.UnmarkTarget : MENU_ITEM_KIND.MarkTarget,
      ),
    );
    // 集約地物だけに出す（FR-48 後半の入口）。末端には下位領域が無いので意味が無い。
    if (
      target.kind === MENU_TARGET_KIND.Feature &&
      target.featureKind === FEATURE_KIND.Aggregate
    ) {
      items.push(enabledItem(MENU_ITEM_KIND.MarkSubtree));
    }
    // 印が 1 件以上あるときだけ、まとめて直す項目を表示する（0 件で表示すると押しても何も起きない＝
    // 出す=起きる, 教訓 5.6）。
    if (marked.size > 0) {
      items.push(reparentMarkedItem(marked, input.featureKindLookup));
      items.push(enabledItem(MENU_ITEM_KIND.BulkKindLabel));
    }
  }

  if (displayTargetId !== null) {
    items.push(input.isIndividuallyHidden?.(displayTargetId) === true
      ? disabledItem(MENU_ITEM_KIND.HideFeature, DISABLE_REASON.FeatureAlreadyHidden)
      : enabledItem(MENU_ITEM_KIND.HideFeature));
    const emphasisItemKind = input.emphasizedFeatureIds.has(displayTargetId)
      ? MENU_ITEM_KIND.UnemphasizeFeature
      : MENU_ITEM_KIND.EmphasizeFeature;
    items.push(
      input.axisEmphasisLookup.isEmphasizedByOtherAxis(displayTargetId)
        ? disabledItem(emphasisItemKind, DISABLE_REASON.EmphasisFromOtherAxis)
        : enabledItem(emphasisItemKind),
    );
  }

  // メニュー項目 0 件 (例: view-only + owner 不確定, または vertex-only + multi-owner +
  // 共有頂点なし) は出さない (教訓 5.18: 件数で判定). 何も操作できない右クリックではメニュー
  // を開かない.
  if (items.length === 0) {
    return NO_MENU;
  }

  const { monthDay } = input;
  return {
    kind: 'menu',
    target,
    items: monthDay === undefined ? items : items.map((item) => itemOnMonthDay(item, monthDay)),
    ...(monthDay === undefined ? {} : { monthDay }),
    position: input.position,
    markedFeatureIds: marked,
  };
}

/**
 * Tool-kind出し分け (FR-96 受け入れ基準 4). When the knife tool is already
 * active the user is mid-split, so the redundant 分割 launch item is dropped —
 * the offered set changes with the tool kind. Other tools keep the full set.
 */
function filterByTool(
  areaItems: readonly ContextMenuItem[],
  toolKind: MenuToolKind,
): ContextMenuItem[] {
  if (toolKind === MENU_TOOL_KIND.Knife) {
    return areaItems.filter((it) => it.kind !== MENU_ITEM_KIND.Split);
  }
  return [...areaItems];
}
