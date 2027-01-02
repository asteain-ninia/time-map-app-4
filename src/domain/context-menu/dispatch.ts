// 選んだ項目を、開始する操作の値に変換する純粋関数。無効な項目はここでも拒否する。

import { assertNever } from '../assert-never';
import type { FeatureId, VertexId } from '../ids';

import {
  FLOW_KIND,
  type DispatchIntent,
} from './contracts';
import { MENU_ITEM_KIND, type ContextMenuItem, type MenuItemKind } from './items';
import {
  MENU_TARGET_KIND,
  type ContextMenuModel,
  type MenuTarget,
} from './compose';

export const DISPATCH_BLOCKED_KIND = {
  /** 項目が無効。 */
  ItemDisabled: 'itemDisabled',
  /** 項目がメニューに無い（古いメニュー）。 */
  ItemNotInModel: 'itemNotInModel',
  /** 対象の地物が定まらない。 */
  NoFeatureTarget: 'noFeatureTarget',
  /** 共有頂点が無い。 */
  NoSharedVertices: 'noSharedVertices',
} as const;

export type DispatchBlockedKind =
  (typeof DISPATCH_BLOCKED_KIND)[keyof typeof DISPATCH_BLOCKED_KIND];

export type DispatchBlocked = { readonly blocked: DispatchBlockedKind };

export type DispatchResult = DispatchIntent | DispatchBlocked;

function blocked(kind: DispatchBlockedKind): DispatchBlocked {
  return { blocked: kind };
}

export function isBlocked(result: DispatchResult): result is DispatchBlocked {
  return 'blocked' in result;
}

// 項目の対象となる地物。アクティブ地物か、頂点の選択のただ 1 つの所有者。定まらなければ null。

function featureTargetOf(target: MenuTarget): FeatureId | null {
  switch (target.kind) {
    case MENU_TARGET_KIND.Feature:
      return target.featureId;
    case MENU_TARGET_KIND.VertexOnly:
      if (target.ownerFeatureId !== null && target.ownerFeatureKind !== null) {
        return target.ownerFeatureId;
      }
      return null;
    case MENU_TARGET_KIND.None:
      return null;
    default:
      return assertNever(target);
  }
}

/** 頂点の削除の対象。頂点を選んでいないか、所有者が定まらなければ null。 */
function deleteVertexTargetOf(
  target: MenuTarget,
): { readonly ownerFeatureId: FeatureId; readonly vertexIds: ReadonlySet<VertexId> } | null {
  switch (target.kind) {
    case MENU_TARGET_KIND.Feature:
      return target.vertexIds.size > 0
        ? { ownerFeatureId: target.featureId, vertexIds: target.vertexIds }
        : null;
    case MENU_TARGET_KIND.VertexOnly:
      return target.ownerFeatureId !== null && target.vertexIds.size > 0
        ? { ownerFeatureId: target.ownerFeatureId, vertexIds: target.vertexIds }
        : null;
    case MENU_TARGET_KIND.None:
      return null;
    default:
      return assertNever(target);
  }
}

/** 共有解除の対象。共有されている頂点だけを渡す。共有頂点が無ければ null。 */
function unshareTargetOf(
  target: MenuTarget,
): { readonly vertexIds: ReadonlySet<VertexId>; readonly ownerFeatureId: FeatureId | null } | null {
  let sharedVertexIds: ReadonlySet<VertexId> | null = null;
  let owner: FeatureId | null = null;
  switch (target.kind) {
    case MENU_TARGET_KIND.Feature:
      sharedVertexIds = target.sharedVertexIds;
      owner = target.featureId;
      break;
    case MENU_TARGET_KIND.VertexOnly:
      sharedVertexIds = target.sharedVertexIds;
      owner = target.ownerFeatureId;
      break;
    case MENU_TARGET_KIND.None:
      return null;
    default:
      return assertNever(target);
  }
  if (sharedVertexIds === null || sharedVertexIds.size === 0) return null;
  return { vertexIds: sharedVertexIds, ownerFeatureId: owner };
}

function findItem(
  model: ContextMenuModel,
  itemKind: MenuItemKind,
): ContextMenuItem | undefined {
  return model.items.find((it) => it.kind === itemKind);
}

/** 模型が印を持っていないときの空集合（同一性を保つ）。 */
const EMPTY_MARKED: ReadonlySet<FeatureId> = new Set();

/** 選んだ項目を、開始する操作に変換する。項目が無効か、メニューに無いか、対象が定まらなければ拒否する。 */
export function dispatchMenuItem(
  itemKind: MenuItemKind,
  model: ContextMenuModel,
): DispatchResult {
  const item = findItem(model, itemKind);
  if (item === undefined) {
    return blocked(DISPATCH_BLOCKED_KIND.ItemNotInModel);
  }
  if (!item.enabled) {
    return blocked(DISPATCH_BLOCKED_KIND.ItemDisabled);
  }

  const featureId = featureTargetOf(model.target);

  switch (itemKind) {
    case MENU_ITEM_KIND.Delete: {
      if (featureId === null) return blocked(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
      return { kind: FLOW_KIND.Delete, featureId };
    }
    case MENU_ITEM_KIND.DeleteVertex: {
      const dv = deleteVertexTargetOf(model.target);
      if (dv === null) return blocked(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
      return { kind: FLOW_KIND.DeleteVertex, ownerFeatureId: dv.ownerFeatureId, vertexIds: dv.vertexIds };
    }
    case MENU_ITEM_KIND.EditProperties: {
      if (featureId === null) return blocked(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
      return { kind: FLOW_KIND.EditProperties, featureId };
    }
    case MENU_ITEM_KIND.CreateAnchorHere: {
      // 年は渡さない。いま見ている年と、歴史の錨の有無は、呼び出し側が実行するときに決める。
      if (featureId === null) return blocked(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
      return { kind: FLOW_KIND.CreateAnchorHere, featureId };
    }
    case MENU_ITEM_KIND.Split: {
      if (featureId === null) return blocked(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
      return { kind: FLOW_KIND.Split, featureId };
    }
    case MENU_ITEM_KIND.ChangeAffiliation: {
      if (featureId === null) return blocked(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
      return { kind: FLOW_KIND.ChangeAffiliation, featureId };
    }
    case MENU_ITEM_KIND.Merge: {
      if (featureId === null) return blocked(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
      return { kind: FLOW_KIND.Merge, seedFeatureId: featureId };
    }
    case MENU_ITEM_KIND.Unshare: {
      const us = unshareTargetOf(model.target);
      if (us === null) return blocked(DISPATCH_BLOCKED_KIND.NoSharedVertices);
      return {
        kind: FLOW_KIND.Unshare,
        vertexIds: us.vertexIds,
        ownerFeatureId: us.ownerFeatureId,
      };
    }
    case MENU_ITEM_KIND.HideFeature: {
      if (featureId === null) return blocked(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
      return { kind: FLOW_KIND.HideFeature, featureId };
    }
    case MENU_ITEM_KIND.EmphasizeFeature:
    case MENU_ITEM_KIND.UnemphasizeFeature: {
      if (featureId === null) return blocked(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
      return {
        kind: FLOW_KIND.SetFeatureEmphasis,
        featureId,
        emphasized: itemKind === MENU_ITEM_KIND.EmphasizeFeature,
      };
    }
    case MENU_ITEM_KIND.MarkTarget:
    case MENU_ITEM_KIND.UnmarkTarget: {
      if (featureId === null) return blocked(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
      return {
        kind: FLOW_KIND.SetFeatureMark,
        featureId,
        marked: itemKind === MENU_ITEM_KIND.MarkTarget,
      };
    }
    case MENU_ITEM_KIND.MarkSubtree: {
      if (featureId === null) return blocked(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
      return { kind: FLOW_KIND.MarkSubtree, featureId };
    }
    case MENU_ITEM_KIND.ReparentMarked: {
      const marked = model.markedFeatureIds ?? EMPTY_MARKED;
      if (marked.size === 0) return blocked(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
      return { kind: FLOW_KIND.ReparentMarked, featureIds: marked };
    }
    case MENU_ITEM_KIND.BulkKindLabel: {
      const marked = model.markedFeatureIds ?? EMPTY_MARKED;
      if (marked.size === 0) return blocked(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
      return { kind: FLOW_KIND.BulkKindLabel, featureIds: marked };
    }
    case MENU_ITEM_KIND.EndHere: {
      if (featureId === null) return blocked(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
      return { kind: FLOW_KIND.EndHere, featureId };
    }
    default:
      return assertNever(itemKind);
  }
}

