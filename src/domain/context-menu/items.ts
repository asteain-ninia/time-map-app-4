// U36 context menu — item-kind identifiers, Japanese labels, disabled reasons
// (FR-96 / FR-115, 教訓 5.19).
//
// Every menu item is identified by a CONSTANT item kind, never a display string
// (教訓 5.19): composition, rendering, dispatch and tests all key on the same
// `MENU_ITEM_KIND.*` value, so the offered-set never drifts from the dispatch
// routing. Each kind maps to ONE flow ({@link FLOW_KIND}) so an item cannot be
// shown for delete but dispatched to merge by accident.
//
// LAYER: pure `domain`. Labels are the Japanese user-facing strings (FR-115);
// the UI shell renders them verbatim and does not synthesize its own copy
// (single source of truth for labels).

import { FLOW_KIND, type FlowKind } from './contracts';
import { CONTEXT_MENU_ITEM_MESSAGES } from './item-messages';
import { MSG_MERGE_NOT_AREA } from '../merge/messages';

export const MENU_ITEM_KIND = {
  /** 共通: 削除 (地物全体) → U31. Offered only when NO vertex is selected. */
  Delete: 'delete',
  /** 頂点削除 (選択頂点) → FR-88 vertex-delete. Offered when a vertex selection exists. */
  DeleteVertex: 'deleteVertex',
  /** 共通: プロパティ編集 → open property editor. */
  EditProperties: 'editProperties',
  /**
   * 共通: この年に歴史の錨を作成 → `edit.createAnchorHere`（FR-57 / 設計書 §D.3・§I.3）。
   * 現在表示している年に、姿を変えずに歴史の錨を 1 つ追加する。素性欄の保存ボタンは値が同じなら
   * 何もしないので、右クリックメニューにもこの専用の項目を置く（実装計画 増分 2 の中身 3）。
   */
  CreateAnchorHere: 'createAnchorHere',
  /** 共有頂点: 共有解除 → U11. */
  Unshare: 'unshare',
  /** 面情報(末端): 分割 → U26. */
  Split: 'split',
  /** 面情報: 所属変更 → U28. */
  ChangeAffiliation: 'changeAffiliation',
  /** 面情報: 結合 → U30. */
  Merge: 'merge',
  /**
   * 表示制御: この地物を非表示 → U41 (FR-113 個別非表示). A DISPLAY-only op — it hides
   * the target from the map/hit/search母集合 without touching the domain, so it is
   * offered even in 表示専用モード (View), unlike the edit items above.
   */
  HideFeature: 'hideFeature',
  /**
   * 表示制御: この地物を強調 → U41 (FR-113 Phase 2). DISPLAY-only like 個別非表示 — it adds
   * the target to the session 強調集合 (others dim), so it is offered even in 表示専用モード.
   * MUTUALLY EXCLUSIVE with {@link MENU_ITEM_KIND.UnemphasizeFeature}: the composer offers
   * whichever matches the target's CURRENT emphasis, so the shown label always names what
   * will happen (出す=起きる, 教訓 5.6).
   */
  EmphasizeFeature: 'emphasizeFeature',
  /** 表示制御: 強調を解除 → U41 (FR-113 Phase 2). The 強調中 counterpart of the above. */
  UnemphasizeFeature: 'unemphasizeFeature',
  /**
   * 対象に加える（`markedFeatures`, 増分 7 / 設計書 §D.5・§I.3）。
   * {@link MENU_ITEM_KIND.UnmarkTarget} と排他で、いまの印の有無で出す側が決まる。
   */
  MarkTarget: 'markTarget',
  /** 対象から外す。上の印つきの相方。 */
  UnmarkTarget: 'unmarkTarget',
  /** 集約地物: その全下位領域を対象にする（FR-48 後半 / 増分 7 の中身 3）。 */
  MarkSubtree: 'markSubtree',
  /** 印が 1 件以上あるとき: 選んだ n 件の所属をまとめて変える（増分 7 の中身 2b）。 */
  ReparentMarked: 'reparentMarked',
  /** 印が 1 件以上あるとき: 選んだ n 件へ種別ラベルを一括設定（増分 7 の中身 8）。 */
  BulkKindLabel: 'bulkKindLabel',
  /** この年で終了する（設計書 §A.3 の削除の入口 A / 増分 7 の中身 5）。 */
  EndHere: 'endHere',
} as const;

export type MenuItemKind = (typeof MENU_ITEM_KIND)[keyof typeof MENU_ITEM_KIND];

/**
 * The flow each item kind dispatches to (教訓 5.19). Every kind resolves to EXACTLY one
 * flow, so an item shown for delete can never dispatch to merge. The mapping is not
 * injective: 強調 / 強調解除 are two items over ONE flow (SetFeatureEmphasis) whose
 * `emphasized` payload discriminates them — see {@link FLOW_KIND.SetFeatureEmphasis}.
 */
export const ITEM_FLOW: Readonly<Record<MenuItemKind, FlowKind>> = {
  [MENU_ITEM_KIND.Delete]: FLOW_KIND.Delete,
  [MENU_ITEM_KIND.DeleteVertex]: FLOW_KIND.DeleteVertex,
  [MENU_ITEM_KIND.EditProperties]: FLOW_KIND.EditProperties,
  [MENU_ITEM_KIND.CreateAnchorHere]: FLOW_KIND.CreateAnchorHere,
  [MENU_ITEM_KIND.Unshare]: FLOW_KIND.Unshare,
  [MENU_ITEM_KIND.Split]: FLOW_KIND.Split,
  [MENU_ITEM_KIND.ChangeAffiliation]: FLOW_KIND.ChangeAffiliation,
  [MENU_ITEM_KIND.Merge]: FLOW_KIND.Merge,
  [MENU_ITEM_KIND.HideFeature]: FLOW_KIND.HideFeature,
  [MENU_ITEM_KIND.EmphasizeFeature]: FLOW_KIND.SetFeatureEmphasis,
  [MENU_ITEM_KIND.UnemphasizeFeature]: FLOW_KIND.SetFeatureEmphasis,
  [MENU_ITEM_KIND.MarkTarget]: FLOW_KIND.SetFeatureMark,
  [MENU_ITEM_KIND.UnmarkTarget]: FLOW_KIND.SetFeatureMark,
  [MENU_ITEM_KIND.MarkSubtree]: FLOW_KIND.MarkSubtree,
  [MENU_ITEM_KIND.ReparentMarked]: FLOW_KIND.ReparentMarked,
  [MENU_ITEM_KIND.BulkKindLabel]: FLOW_KIND.BulkKindLabel,
  [MENU_ITEM_KIND.EndHere]: FLOW_KIND.EndHere,
};

/** Japanese user-facing label per item kind (FR-115). */
export const MENU_ITEM_LABEL: Readonly<Record<MenuItemKind, string>> = {
  // 素性欄のボタン（「この地物をすべての年から削除」）と **同じ表現にする**（用語の統一）。右
  // クリックの「削除」だけが何をどこまで消すのかを示していなかった。
  [MENU_ITEM_KIND.Delete]: CONTEXT_MENU_ITEM_MESSAGES.delete,
  [MENU_ITEM_KIND.DeleteVertex]: CONTEXT_MENU_ITEM_MESSAGES.deleteVertex,
  [MENU_ITEM_KIND.EditProperties]: CONTEXT_MENU_ITEM_MESSAGES.editProperties,
  [MENU_ITEM_KIND.CreateAnchorHere]: CONTEXT_MENU_ITEM_MESSAGES.createAnchorHere,
  [MENU_ITEM_KIND.Unshare]: CONTEXT_MENU_ITEM_MESSAGES.unshare,
  [MENU_ITEM_KIND.Split]: CONTEXT_MENU_ITEM_MESSAGES.split,
  // 用語集 §H.1 の第一表記は「所属を変える」。画面の文言はそちらへ揃える
  // （「所属変更」は説明文の中の名詞としてだけ使う）。
  [MENU_ITEM_KIND.ChangeAffiliation]: CONTEXT_MENU_ITEM_MESSAGES.changeAffiliation,
  [MENU_ITEM_KIND.Merge]: CONTEXT_MENU_ITEM_MESSAGES.merge,
  [MENU_ITEM_KIND.HideFeature]: CONTEXT_MENU_ITEM_MESSAGES.hideFeature,
  [MENU_ITEM_KIND.EmphasizeFeature]: CONTEXT_MENU_ITEM_MESSAGES.emphasizeFeature,
  [MENU_ITEM_KIND.UnemphasizeFeature]: CONTEXT_MENU_ITEM_MESSAGES.unemphasizeFeature,
  [MENU_ITEM_KIND.MarkTarget]: CONTEXT_MENU_ITEM_MESSAGES.markTarget,
  [MENU_ITEM_KIND.UnmarkTarget]: CONTEXT_MENU_ITEM_MESSAGES.unmarkTarget,
  [MENU_ITEM_KIND.MarkSubtree]: CONTEXT_MENU_ITEM_MESSAGES.markSubtree,
  [MENU_ITEM_KIND.ReparentMarked]: CONTEXT_MENU_ITEM_MESSAGES.reparentMarked,
  [MENU_ITEM_KIND.BulkKindLabel]: CONTEXT_MENU_ITEM_MESSAGES.bulkKindLabel,
  [MENU_ITEM_KIND.EndHere]: CONTEXT_MENU_ITEM_MESSAGES.endHere,
};

// --- Disabled reasons (出るが無効=グレーアウト, spec §2.1 / §4.4) ------------
//
// An item can be SHOWN-BUT-DISABLED with a reason (FR-115 Japanese), distinct
// from being OMITTED. The composer uses these for the "面情報だが今は不可" cases
// the spec fixes in acceptance (e.g. merge needs ≥2 targets, FR-52).

export const DISABLE_REASON = {
  /** 結合は2つ以上の対象が必要 (FR-52). 印が 2 件に足りないときの理由。 */
  MergeNeedsMoreTargets: 'mergeNeedsMoreTargets',
  /** 2 件以上の印はあるが、押した地物がその中に無い（B479）。 */
  MergeTargetNotMarked: 'mergeTargetNotMarked',
  /** 結合対象の印に点情報または線情報が含まれる。 */
  MergeNotArea: 'mergeNotArea',
  /** 所属を一括変更する地物が、点情報と線情報だけ。 */
  ReparentNotArea: 'reparentNotArea',
  /**
   * FR-113 Phase 2: the target is ALREADY emphasized by the 種別/深度 axis, so toggling its
   * per-feature 強調 membership would change nothing on screen (出す≠起きる). The item is
   * shown DISABLED with this reason instead of being offered as a no-op — the panel's
   * 「強調をすべて解除」is the escape, and the reason says so (教訓 5.6).
   */
  EmphasisFromOtherAxis: 'emphasisFromOtherAxis',
  /** 既に個別非表示のため、同じ設定を重ねても変わらない (B708)。 */
  FeatureAlreadyHidden: 'featureAlreadyHidden',
  /**
   * いま表示している年には既に錨がある（FR-57 / 設計書 §D.3）。もう 1 つ追加しても増えないため、
   * 「この年に歴史の錨を作成」は表示したまま無効にして理由を示す（非表示にすると「なぜ出ないのか」
   * が分からず、有効のまま表示すると「押しても何も起きない」になる — 出す=起きる, 教訓 5.6）。
   */
  AnchorAlreadyAtThisYear: 'anchorAlreadyAtThisYear',
  EndHereNoSurvivingPeriod: 'endHereNoSurvivingPeriod',
  EndHereAtRunStart: 'endHereAtRunStart',
} as const;

export type DisableReason =
  (typeof DISABLE_REASON)[keyof typeof DISABLE_REASON];

/** Japanese message per disable reason (FR-115). */
export const DISABLE_REASON_MESSAGE: Readonly<Record<DisableReason, string>> = {
  [DISABLE_REASON.MergeNeedsMoreTargets]:
    CONTEXT_MENU_ITEM_MESSAGES.disabledMergeNeedsMoreTargets,
  [DISABLE_REASON.MergeTargetNotMarked]: CONTEXT_MENU_ITEM_MESSAGES.disabledMergeTargetNotMarked,
  [DISABLE_REASON.MergeNotArea]: MSG_MERGE_NOT_AREA,
  [DISABLE_REASON.ReparentNotArea]: CONTEXT_MENU_ITEM_MESSAGES.disabledReparentNotArea,
  [DISABLE_REASON.FeatureAlreadyHidden]: CONTEXT_MENU_ITEM_MESSAGES.disabledFeatureAlreadyHidden,
  [DISABLE_REASON.EmphasisFromOtherAxis]:
    CONTEXT_MENU_ITEM_MESSAGES.disabledEmphasisFromOtherAxis,
  [DISABLE_REASON.EndHereNoSurvivingPeriod]: CONTEXT_MENU_ITEM_MESSAGES.disabledEndHereNoSurvivingPeriod,
  [DISABLE_REASON.EndHereAtRunStart]: CONTEXT_MENU_ITEM_MESSAGES.disabledEndHereAtRunStart,
  [DISABLE_REASON.AnchorAlreadyAtThisYear]:
    CONTEXT_MENU_ITEM_MESSAGES.disabledAnchorAlreadyAtThisYear,
};

/**
 * One composed menu item (ContextMenuItem, spec §4.8). An immutable value with
 * the constant kind, its Japanese label, enabled/disabled state + reason, and
 * the flow it dispatches to. The `enabled: false` branch carries a reason so
 * the UI can show it grayed-out with a tooltip (FR-115); the `enabled: true`
 * branch carries none.
 */
export type ContextMenuItem =
  | {
      readonly kind: MenuItemKind;
      readonly label: string;
      readonly flow: FlowKind;
      readonly enabled: true;
    }
  | {
      readonly kind: MenuItemKind;
      readonly label: string;
      readonly flow: FlowKind;
      readonly enabled: false;
      readonly disableReason: DisableReason;
    };

/** Build an enabled item from its kind (label + flow looked up by kind). */
export function enabledItem(kind: MenuItemKind): ContextMenuItem {
  return {
    kind,
    label: MENU_ITEM_LABEL[kind],
    flow: ITEM_FLOW[kind],
    enabled: true,
  };
}

/** 年の途中の時点を見ているときの項目の名前。時点を言わない項目は、いつもの名前のまま。 */
export function itemOnMonthDay(item: ContextMenuItem, at: string): ContextMenuItem {
  switch (item.kind) {
    case MENU_ITEM_KIND.CreateAnchorHere:
      return { ...item, label: CONTEXT_MENU_ITEM_MESSAGES.createAnchorOn(at) };
    case MENU_ITEM_KIND.EndHere:
      return { ...item, label: CONTEXT_MENU_ITEM_MESSAGES.endOn(at) };
    default:
      return item;
  }
}

/** Build a shown-but-disabled item from its kind + reason. */
export function disabledItem(
  kind: MenuItemKind,
  disableReason: DisableReason,
): ContextMenuItem {
  return {
    kind,
    label: MENU_ITEM_LABEL[kind],
    flow: ITEM_FLOW[kind],
    enabled: false,
    disableReason,
  };
}
