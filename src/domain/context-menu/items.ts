// 右クリックメニューの項目の種類・名前・無効の理由。種類ごとに、始める操作は 1 つに決まる。

import { CONTEXT_MENU_ITEM_MESSAGES } from './item-messages';
import { MSG_MERGE_NOT_AREA } from '../merge/messages';

export const MENU_ITEM_KIND = {
  /** 地物全体の削除。頂点を選んでいないときだけ出す。 */
  Delete: 'delete',
  /** 選んだ頂点の削除。 */
  DeleteVertex: 'deleteVertex',
  EditProperties: 'editProperties',
  /** いま見ている年に、形を変えずに歴史の錨を作る。 */
  CreateAnchorHere: 'createAnchorHere',
  Unshare: 'unshare',
  Split: 'split',
  ChangeAffiliation: 'changeAffiliation',
  Merge: 'merge',
  /** 地物の非表示。編集できないときも出す。 */
  HideFeature: 'hideFeature',
  /** 地物の強調。{@link MENU_ITEM_KIND.UnemphasizeFeature} と、どちらか片方だけを出す。 */
  EmphasizeFeature: 'emphasizeFeature',
  UnemphasizeFeature: 'unemphasizeFeature',
  /** 印を付ける。{@link MENU_ITEM_KIND.UnmarkTarget} と、どちらか片方だけを出す。 */
  MarkTarget: 'markTarget',
  /** 対象から外す。上の印つきの相方。 */
  UnmarkTarget: 'unmarkTarget',
  /** 集約地物の下位の末端地物すべてに印を付ける。 */
  MarkSubtree: 'markSubtree',
  /** 印が 1 件以上あるとき: 選んだ n 件の所属をまとめて変える。 */
  ReparentMarked: 'reparentMarked',
  /** 印が 1 件以上あるとき: 選んだ n 件へ種別ラベルを一括設定。 */
  BulkKindLabel: 'bulkKindLabel',
  EndHere: 'endHere',
} as const;

export type MenuItemKind = (typeof MENU_ITEM_KIND)[keyof typeof MENU_ITEM_KIND];

export const MENU_ITEM_LABEL: Readonly<Record<MenuItemKind, string>> = {
  [MENU_ITEM_KIND.Delete]: CONTEXT_MENU_ITEM_MESSAGES.delete,
  [MENU_ITEM_KIND.DeleteVertex]: CONTEXT_MENU_ITEM_MESSAGES.deleteVertex,
  [MENU_ITEM_KIND.EditProperties]: CONTEXT_MENU_ITEM_MESSAGES.editProperties,
  [MENU_ITEM_KIND.CreateAnchorHere]: CONTEXT_MENU_ITEM_MESSAGES.createAnchorHere,
  [MENU_ITEM_KIND.Unshare]: CONTEXT_MENU_ITEM_MESSAGES.unshare,
  [MENU_ITEM_KIND.Split]: CONTEXT_MENU_ITEM_MESSAGES.split,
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

// 項目を出したまま無効にする理由。

export const DISABLE_REASON = {
  /** 結合する地物が 2 つに満たない。 */
  MergeNeedsMoreTargets: 'mergeNeedsMoreTargets',
  /** 2 件以上の印はあるが、押した地物がその中に無い。 */
  MergeTargetNotMarked: 'mergeTargetNotMarked',
  /** 結合対象の印に点情報または線情報が含まれる。 */
  MergeNotArea: 'mergeNotArea',
  /** 所属を一括変更する地物が、点情報と線情報だけ。 */
  ReparentNotArea: 'reparentNotArea',
  /** 種別か深さの軸で強調されている地物は、地物ごとの強調を変えても見た目が変わらない。 */
  EmphasisFromOtherAxis: 'emphasisFromOtherAxis',
  /** 既に個別非表示のため、同じ設定を重ねても変わらない。 */
  FeatureAlreadyHidden: 'featureAlreadyHidden',
  /** いま見ている年に、もう歴史の錨がある。 */
  AnchorAlreadyAtThisYear: 'anchorAlreadyAtThisYear',
  EndHereNoSurvivingPeriod: 'endHereNoSurvivingPeriod',
  EndHereAtRunStart: 'endHereAtRunStart',
} as const;

export type DisableReason =
  (typeof DISABLE_REASON)[keyof typeof DISABLE_REASON];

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

/** メニューの項目 1 つ。無効なら理由を持つ。 */
export type ContextMenuItem =
  | {
      readonly kind: MenuItemKind;
      readonly label: string;
      readonly enabled: true;
    }
  | {
      readonly kind: MenuItemKind;
      readonly label: string;
      readonly enabled: false;
      readonly disableReason: DisableReason;
    };

export function enabledItem(kind: MenuItemKind): ContextMenuItem {
  return {
    kind,
    label: MENU_ITEM_LABEL[kind],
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

export function disabledItem(
  kind: MenuItemKind,
  disableReason: DisableReason,
): ContextMenuItem {
  return {
    kind,
    label: MENU_ITEM_LABEL[kind],
    enabled: false,
    disableReason,
  };
}
